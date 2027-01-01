import { pool, query } from './db.js';
import { listarMensajes } from './evolution.js';
import { guardarAtribucion } from './attribution.js';
import { aliasLID, jidToPhone } from './jid.js';
import { contenidoMensaje } from './messageContent.js';
import { esChatExcluido, politicaPrivacidadConfigurada } from './waPrivacy.js';

const ignoradoPrivado = () => ({ ok: true, nuevo: false, primerContacto: false, mensajesTraidos: 0, ignored: 'privacidad' });

async function identidadExcluida(telefono, lid) {
  if (esChatExcluido(telefono, lid)) return true;
  if (!politicaPrivacidadConfigurada()) return false;
  const { rows } = await query('SELECT telefono, lid FROM leads WHERE telefono = $1 OR lid = $2', [telefono, lid]);
  return esChatExcluido(telefono, lid, ...rows.flatMap((row) => [row.telefono, row.lid]));
}

// Saca el texto (o un marcador) de un mensaje de Evolution, igual que se
// muestra en el buzon en vivo -- pero aca es para el backfill de historial.
export function textoDeMensaje(m) {
  const msg = m?.message || {};
  const tipo = m?.messageType;
  const llamada = msg.callLogMessage || msg.callMessage;
  if (tipo === 'call' || llamada) {
    const segundos = Number(llamada?.durationSecs ?? llamada?.duration ?? 0);
    const duracion = Number.isFinite(segundos) && segundos > 0
      ? (segundos >= 60 ? `${Math.round(segundos / 60)} min` : `${segundos} s`)
      : '';
    const sentido = m?.key?.fromMe ? 'saliente' : 'entrante';
    return `Llamada ${sentido}${duracion ? ` · ${duracion}` : ''}`;
  }
  return contenidoMensaje(m).cuerpo;
}

// Crea/actualiza un lead SIN mensaje (para importar contactos/chats de la
// sincronizacion de WhatsApp). Idempotente por telefono.
// Only new writes use receipt time; historical rows are not rewritten.
export function validarFechaEvento(valor = new Date()) {
  const fecha = new Date(valor);
  if (valor === null || !Number.isFinite(fecha.getTime()) || fecha.getUTCFullYear() < 2000
      || fecha.getTime() > Date.now() + 86400000) throw new Error('fecha_evento_invalida');
  return fecha;
}

function validarIdentidad(telefono, lid) {
  if (telefono && (!jidToPhone(telefono) || jidToPhone(telefono) !== telefono)) throw new Error('telefono_invalido');
  if (lid && aliasLID(lid) !== lid) throw new Error('lid_invalido');
  if (!telefono && !lid) throw new Error('identidad_pendiente');
}

async function vincularAlias(client, telefono, lid) {
  if (!lid) return;
  // A unique lid conflict or a changed phone is a pending identity problem,
  // never an excuse to overwrite an established identity.
  const { rows } = await client.query(
    `UPDATE leads SET lid = $2 WHERE telefono = $1 AND (lid IS NULL OR lid = $2) RETURNING id`,
    [telefono, lid],
  );
  if (!rows.length) throw new Error('identidad_conflictiva');
}

export async function guardarLead({ telefono, nombre = null, foto = null, lid = null }) {
  if (await identidadExcluida(telefono, lid)) return ignoradoPrivado();
  validarIdentidad(telefono, lid);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (!telefono) {
      await client.query(
        `INSERT INTO leads (telefono, nombre, foto_url, estado, lid) VALUES (NULL, $1, $2, 'nuevo', $3)
         ON CONFLICT (lid) DO UPDATE SET nombre = COALESCE(leads.nombre, EXCLUDED.nombre),
           foto_url = COALESCE(leads.foto_url, EXCLUDED.foto_url)`,
        [nombre, foto, lid],
      );
    } else {
      await client.query(
        `INSERT INTO leads (telefono, nombre, foto_url, estado, lid) VALUES ($1, $2, $3, 'nuevo', $4)
         ON CONFLICT (telefono) DO UPDATE SET nombre = COALESCE(leads.nombre, EXCLUDED.nombre),
           foto_url = COALESCE(leads.foto_url, EXCLUDED.foto_url)`,
        [telefono, nombre, foto, lid],
      );
      await vincularAlias(client, telefono, lid);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

export async function guardarMensaje({
  telefono, cuerpo, direccion, waId = null, pushName = null, tipo = null,
  mediaNombre = null, automatico = false, fechaEvento = new Date(), lid = null, fechaRecepcion = new Date(),
}) {
  if (await identidadExcluida(telefono, lid)) return ignoradoPrivado();
  validarIdentidad(telefono, lid);
  const fecha = validarFechaEvento(fechaEvento);
  const recibida = validarFechaEvento(fechaRecepcion);
  if (!['in', 'out'].includes(direccion)) throw new Error('direccion_invalida');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let rows;
    if (telefono) {
      // If this LID was previously stored without a visible number, attach the
      // newly resolved number to that same lead before attempting a new insert.
      if (lid) {
        const porLid = await client.query('SELECT id,telefono FROM leads WHERE lid=$1 FOR UPDATE', [lid]);
        if (porLid.rows[0]) {
          if (porLid.rows[0].telefono && porLid.rows[0].telefono !== telefono) throw new Error('identidad_conflictiva');
          const actualizado = await client.query(`UPDATE leads SET telefono=$2,
              nombre=COALESCE(nombre,$3) WHERE id=$1 RETURNING id,categoria,mensajes_in`,
            [porLid.rows[0].id, telefono, pushName]);
          rows = actualizado.rows;
        }
      }
      if (!rows) {
        const insertado = await client.query(
          `INSERT INTO leads (telefono, nombre, estado, categoria, lid)
           VALUES ($1, $2, 'nuevo', 'posible', $3)
           ON CONFLICT (telefono) DO UPDATE SET nombre = COALESCE(leads.nombre, EXCLUDED.nombre)
           RETURNING id, categoria, mensajes_in`, [telefono, pushName, lid]);
        rows = insertado.rows;
      }
      await vincularAlias(client, telefono, lid);
    } else {
      const insertado = await client.query(
        `INSERT INTO leads (telefono, nombre, estado, categoria, lid)
         VALUES (NULL, $1, 'nuevo', 'posible', $2)
         ON CONFLICT (lid) DO UPDATE SET nombre = COALESCE(leads.nombre, EXCLUDED.nombre)
         RETURNING id, categoria, mensajes_in`, [pushName, lid]);
      rows = insertado.rows;
    }
    const lead = rows[0]; // UPSERT locks this lead: concurrent counters are serialized.
    const leadId = lead.id;
    if (lead.categoria === 'conocido') {
      await client.query('COMMIT');
      return { leadId, nuevo: false, primerContacto: false, categoria: lead.categoria, ignored: 'conocido' };
    }
    const ins = await client.query(
      `INSERT INTO lead_mensajes
         (lead_id, direccion, cuerpo, wa_message_id, wa_id, tipo, media_nombre, automatico, fecha, fecha_recepcion)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (wa_message_id) DO NOTHING RETURNING id`,
      [leadId, direccion, cuerpo, waId, tipo, mediaNombre, automatico, fecha, recibida],
    );
    const nuevo = ins.rows.length > 0;
    // The provider echo can beat persistence by the automatic sender. Preserve
    // its provenance so the agenda never treats an AI reply as the owner's decision.
    if (!nuevo && automatico && direccion === 'out' && waId) {
      await client.query("UPDATE lead_mensajes SET automatico=true WHERE wa_message_id=$1 AND direccion='out'", [waId]);
    }
    const primerContacto = nuevo && direccion === 'in' && Number(lead.mensajes_in || 0) === 0;
    if (nuevo) {
      await client.query(
        `UPDATE leads SET
           mensajes_in = mensajes_in + CASE WHEN $3 = 'in' THEN 1 ELSE 0 END,
           primer_contacto = CASE WHEN $3 = 'in' THEN LEAST(primer_contacto, $4::timestamptz) ELSE primer_contacto END,
           ultimo_mensaje = CASE WHEN ultimo_contacto IS NULL OR $4::timestamptz >= ultimo_contacto THEN $2 ELSE ultimo_mensaje END,
           ultimo_contacto = GREATEST(ultimo_contacto, $4::timestamptz),
           ultimo_seguimiento = CASE WHEN $3 = 'out' THEN GREATEST(ultimo_seguimiento, $4::timestamptz) ELSE ultimo_seguimiento END,
           estado = CASE WHEN $3 = 'out' AND estado = 'nuevo' THEN 'contactado' ELSE estado END
         WHERE id = $1`,
        [leadId, cuerpo, direccion, fecha],
      );
      if (direccion === 'in') await guardarAtribucion(client, {
        leadId, mensajeId: ins.rows[0].id, cuerpo, fecha,
      });
    }
    await client.query('COMMIT');
    return { leadId, nuevo, primerContacto, categoria: lead.categoria };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

// Marca la categoria de un lead "por clasificar" (posible|conocido). Al
// confirmar "posible" trae su historial real de Evolution (recien ahi -- para
// no guardar conversaciones de nadie sin confirmar primero que es prospecto).
export async function marcarCategoria(leadId, categoria) {
  if (esChatExcluido()) return ignoradoPrivado();
  const { rows } = await query('SELECT telefono, lid, categoria AS actual FROM leads WHERE id = $1', [leadId]);
  const lead = rows[0];
  if (!lead) throw Object.assign(new Error('Lead no encontrado.'), { status: 404 });
  if (esChatExcluido(lead.telefono, lead.lid)) return ignoradoPrivado();

  await query('UPDATE leads SET categoria = $1 WHERE id = $2', [categoria, leadId]);

  if (categoria !== 'posible') return { ok:true,mensajesTraidos:0 };
  return sincronizarHistorial(leadId);
}

export async function sincronizarHistorial(leadId) {
  if (esChatExcluido()) return ignoradoPrivado();
  const lockClient = await pool.connect();
  let locked = false;
  let mensajesTraidos = 0;
  try {
    const result = await lockClient.query('SELECT pg_try_advisory_lock(291230,$1::int) AS locked',[leadId]);
    locked = result.rows[0]?.locked === true;
    if (!locked) throw Object.assign(new Error('Hay una sincronizacion en curso.'),{status:409});
    const {rows} = await query('SELECT telefono,lid,categoria,historial_sync_cursores FROM leads WHERE id=$1',[leadId]);
    if (!rows.length) throw Object.assign(new Error('Contacto no encontrado.'),{status:404});
    const lead=rows[0];
    if (esChatExcluido(lead.telefono, lead.lid)) return ignoradoPrivado();
    if (lead.categoria!=='posible') throw Object.assign(new Error('Confirma primero que es un posible cliente.'),{status:409});
    const cursors=lead.historial_sync_cursores||{};
    let incompleto=false, omitidos=0;
    await query("UPDATE leads SET historial_sync_estado='en_curso',historial_sync_error=NULL WHERE id=$1",[leadId]);
    try {
      for (const jid of [...new Set([lead.lid,`${lead.telefono}@s.whatsapp.net`].filter(Boolean))]) {
        if (esChatExcluido(lead.telefono, lead.lid, jid)) return ignoradoPrivado();
        if(cursors[jid]?.completo)continue;
        const page=await listarMensajes(jid,{desdePagina:cursors[jid]?.pagina||1,limite:1000,maxPaginas:10,detalle:true});
        for (const m of page.mensajes) {
          if (esChatExcluido(lead.telefono, lead.lid)) return ignoradoPrivado();
          if (esChatExcluido(m?.key?.remoteJid, m?.key?.remoteJidAlt)) continue;
          if(!m?.key?.id){omitidos++;continue;}
          const raw=m.messageTimestamp;
          const n=typeof raw==='object'&&raw!==null?Number(raw.low):Number(raw);
          if(raw==null||!Number.isFinite(n)){omitidos++;continue;}
          const fecha=validarFechaEvento(n<1e12?n*1000:n);
          const c=contenidoMensaje(m);
          const saved=await guardarMensaje({telefono:lead.telefono,lid:lead.lid||null,cuerpo:c.cuerpo,
            direccion:m.key.fromMe?'out':'in',waId:String(m.key.id),tipo:c.tipo,mediaNombre:c.mediaNombre,fechaEvento:fecha});
          if(saved.nuevo)mensajesTraidos++;
        }
        cursors[jid]={pagina:page.siguientePagina,completo:page.completo};
        incompleto ||= !page.completo;
        await query('UPDATE leads SET historial_sync_cursores=$2 WHERE id=$1',[leadId,JSON.stringify(cursors)]);
      }
      const estado=incompleto?'parcial':omitidos?'con_omisiones':'completo';
      await query('UPDATE leads SET historial_sync_estado=$2,historial_sync_actualizado=now(),historial_sync_error=$3 WHERE id=$1',[leadId,estado,omitidos?'registros_sin_id_o_fecha':null]);
      return {ok:true,mensajesTraidos,historial_sync_estado:estado,omitidos};
    }catch(e){
      if (e.code === 'WA_PRIVACY_POLICY_INVALID') throw e;
      await query("UPDATE leads SET historial_sync_estado='error',historial_sync_error='recuperacion_fallida',historial_sync_actualizado=now() WHERE id=$1",[leadId]);
      return {ok:true,mensajesTraidos,historial_sync_estado:'error',advertencia:'La categoria se guardo; el historial quedo pendiente. Puede reintentar.'};
    }
  } finally {
    if(locked)await lockClient.query('SELECT pg_advisory_unlock(291230,$1::int)',[leadId]).catch(()=>{});
    lockClient.release();
  }
}
