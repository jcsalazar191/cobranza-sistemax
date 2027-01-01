import { createHash } from 'node:crypto';
import { pool, query } from './db.js';
import { aliasLID, normalizarJid, resolverTelefono } from './jid.js';
import { guardarLead, guardarMensaje, validarFechaEvento, textoDeMensaje } from './leadsStore.js';
import { contenidoMensaje } from './messageContent.js';
import { esChatExcluido, politicaPrivacidadConfigurada } from './waPrivacy.js';
import { registrarEntradaAgenda, registrarOrdenAgenda } from './agenda.js';

const texto = (v, max = 65536) => typeof v === 'string' ? v.slice(0, max) : null;
const lista = (v) => Array.isArray(v) ? v : (v ? [v] : []);

export function fechaDeEvento(valor, ahora = new Date()) {
  if (valor === undefined || valor === null) return validarFechaEvento(ahora).toISOString();
  const n = typeof valor === 'object' && valor !== null ? Number(valor.low) : Number(valor);
  return validarFechaEvento(Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : valor).toISOString();
}

// Whitelist only: no token, QR, media URL, mediaKey, base64 or provider envelope.
export function minimizarEventos(body = {}) {
  const evento = String(body.event || body.eventName || 'messages.upsert').toLowerCase().replace(/_/g, '.');
  const scope = texto(body.instance, 150) || 'default';
  const ahora = new Date().toISOString();
  const base = (e, tipo, historial = false) => ({
    scope, tipo, historial,
    jid: normalizarJid(e?.key?.remoteJid || e?.remoteJid || e?.jid || e?.id || e?.from || e?.chatId || e?.peerJid),
    jidAlt: normalizarJid(e?.key?.remoteJidAlt || e?.remoteJidAlt || e?.senderPn || e?.fromAlt),
    nombre: texto(e?.pushName || e?.name || e?.notify || e?.verifiedName, 200),
    fechaEvento: fechaDeEvento(e?.messageTimestamp ?? e?.timestamp, ahora),
  });
  const mensaje = (e, historial = false) => {
    const contenido = contenidoMensaje(e);
    return { ...base(e, 'mensaje', historial), waId: texto(e?.key?.id, 250),
      direccion: e?.key?.fromMe === true ? 'out' : 'in', cuerpo: contenido.cuerpo,
      media: contenido.media, tipoMensaje: contenido.tipo, mediaNombre: contenido.mediaNombre };
  };
  if (evento === 'messages.upsert' || evento === 'messages.set') {
    return lista(body.data).map((e) => mensaje(e, evento === 'messages.set' || e?.type === 'append'));
  }
  if (['messaging.history.set', 'messaging-history.set'].includes(evento)) {
    return [...lista(body.data?.chats), ...lista(body.data?.contacts)].map((e) => base(e, 'contacto', true))
      .concat(lista(body.data?.messages).map((e) => mensaje(e, true)));
  }
  if (['contacts.upsert', 'contacts.update', 'contacts.set', 'chats.upsert', 'chats.update', 'chats.set'].includes(evento)) {
    return lista(body.data).map((e) => base(e, 'contacto', true));
  }
  if (evento === 'call') return lista(body.data).map((e) => ({ ...base(e, 'llamada'), jid: normalizarJid(e?.from || e?.chatId || e?.peerJid) }));
  return [{ scope, tipo: 'ignorado', evento: evento.slice(0, 100) }];
}

export function claveEvento(e) {
  // Event time/history/envelope are NOT part of the message identity.
  // Contacts without a provider timestamp must dedup across repeated deliveries too.
  const identidad = e.tipo === 'mensaje' && e.waId
    ? [e.scope, 'mensaje', e.jid, e.waId, e.direccion]
    : { ...e, fechaEvento: undefined };
  return createHash('sha256').update(JSON.stringify(identidad)).digest('hex');
}

export async function recibirEventos(eventos) {
  const permitidos = [];
  for (const evento of eventos) {
    if (esChatExcluido(evento.jid, evento.jidAlt)) continue;
    if (politicaPrivacidadConfigurada() && evento.tipo !== 'ignorado') {
      // Check resolved aliases before the durable inbox receives any payload.
      // Other resolution failures retain the existing durable retry behavior.
      try { await resolverTelefono(evento.jid, evento.jidAlt); }
      catch (error) { if (error.message === 'chat_excluido') continue; }
    }
    if (!esChatExcluido(evento.jid, evento.jidAlt)) permitidos.push(evento);
  }
  if (!permitidos.length) return [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ids = [];
    for (const evento of permitidos) {
      if (esChatExcluido(evento.jid, evento.jidAlt)) continue;
      const { rows } = await client.query(
        `INSERT INTO wa_inbox (dedup_key, payload) VALUES ($1, $2::jsonb)
         ON CONFLICT (dedup_key) DO UPDATE SET dedup_key = EXCLUDED.dedup_key RETURNING id`,
        [claveEvento(evento), JSON.stringify(evento)],
      );
      ids.push(rows[0].id);
    }
    await client.query('COMMIT');
    return ids;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

async function aplicarEvento(e, fechaRecepcion) {
  if (esChatExcluido(e.jid, e.jidAlt)) return null;
  if (e.tipo === 'ignorado') return null;
  if (/@(?:g\.us|broadcast)$/.test(e.jid) || e.jid === 'status@broadcast') return null;
  let telefono;
  try { telefono = await resolverTelefono(e.jid, e.jidAlt); }
  catch (error) { if (error.message === 'chat_excluido') return null; throw error; }
  if (esChatExcluido(e.jid, e.jidAlt, telefono)) return null;
  const lid = aliasLID(e.jid, e.jidAlt);
  if (!telefono && !lid) throw new Error('identidad_pendiente');
  if (e.tipo === 'contacto') {
    await guardarLead({ telefono, nombre: e.nombre, lid });
    return null;
  }
  if (e.tipo === 'llamada') {
    await query(`UPDATE leads SET ultimo_mensaje = CASE WHEN ultimo_contacto IS NULL OR $2::timestamptz >= ultimo_contacto
      THEN 'Llamada' ELSE ultimo_mensaje END, ultimo_contacto = GREATEST(ultimo_contacto, $2::timestamptz)
      WHERE telefono = $1 AND categoria <> 'conocido'`, [telefono, e.fechaEvento]);
    return null;
  }
  if (!e.waId) throw new Error('mensaje_sin_id');
  if (!e.cuerpo) return null;
  // Trusted owner commands work even when their reminder contact is "conocido".
  // Store only the parsed command, never its chat history.
  if (await registrarOrdenAgenda({ ...e, telefono, lid })) return null;
  const resultado = await guardarMensaje({
    telefono, lid, cuerpo: e.cuerpo, direccion: e.direccion, waId: e.waId,
    pushName: e.direccion === 'out' ? null : e.nombre, tipo: e.tipoMensaje,
    mediaNombre: e.mediaNombre, fechaEvento: e.fechaEvento, fechaRecepcion,
  });
  const aplicado = { ...resultado, evento: e, telefono, fechaRecepcion };
  // Enqueue before acknowledging inbox completion, also after a dedup/crash.
  await registrarEntradaAgenda(aplicado);
  return aplicado;
}

// A PostgreSQL session lock survives transaction boundaries and is released on
// connection loss. Crash after message commit is safe: guardarMensaje dedups.
// Side effects may only be scheduled by the ORIGINAL live HTTP processing path.
export async function procesarEntrada(id) {
  const client = await pool.connect();
  let locked = false;
  let destruido = false;
  try {
    const lock = await client.query('SELECT pg_try_advisory_lock(291229, $1::int) AS locked', [id]);
    locked = lock.rows[0]?.locked === true;
    if (!locked) return null;
    const { rows } = await client.query("SELECT payload, intentos, recibido_en FROM wa_inbox WHERE id = $1 AND estado = 'pendiente'", [id]);
    if (!rows.length) return null;
    const reintento = rows[0].intentos > 0;
    await client.query('UPDATE wa_inbox SET intentos = intentos + 1 WHERE id = $1', [id]);
    try {
      const resultado = await aplicarEvento(rows[0].payload, rows[0].recibido_en);
      await client.query(`UPDATE wa_inbox SET estado = 'procesado', procesado_en = now(),
        ultimo_error = NULL, payload = '{}'::jsonb WHERE id = $1`, [id]);
      return resultado ? { ...resultado, reintento } : null;
    } catch (e) {
      // Never store exception text: providers/PG may include message bodies or credentials.
      const codigo = ['identidad_pendiente', 'identidad_conflictiva', 'mensaje_sin_id'].includes(e.message)
        ? e.message : 'procesamiento_fallido';
      await client.query(`UPDATE wa_inbox SET ultimo_error = $2,
        proximo_intento = now() + LEAST(3600, 5 * power(2, LEAST(intentos, 9))) * interval '1 second'
        WHERE id = $1`, [id, codigo]);
      return null;
    }
  } finally {
    if (locked) {
      try { await client.query('SELECT pg_advisory_unlock(291229, $1::int)', [id]); }
      catch { client.release(true); destruido = true; }
    }
    if (!destruido) client.release();
  }
}

let detenerWorker = null;
export function iniciarReintentosWebhook({ intervaloMs = 15000, lote = 25 } = {}) {
  if (detenerWorker) return detenerWorker;
  let ocupado = false;
  const tick = async () => {
    if (ocupado) return;
    ocupado = true;
    try {
      const { rows } = await query(`SELECT id FROM wa_inbox WHERE estado = 'pendiente'
        AND proximo_intento <= now() ORDER BY proximo_intento, id LIMIT $1`, [lote]);
      for (const row of rows) await procesarEntrada(row.id);
    } catch { console.error('[wa-inbox] reintento_fallido'); }
    finally { ocupado = false; }
  };
  const timer = setInterval(tick, intervaloMs);
  timer.unref?.();
  void tick();
  detenerWorker = () => { clearInterval(timer); detenerWorker = null; };
  return detenerWorker;
}
