import { randomBytes } from 'node:crypto';
import { pool, query } from './db.js';
import { enviarTexto, normalizarTelefono } from './evolution.js';
import { esChatExcluido } from './waPrivacy.js';
import { textoAgenda, esConfirmacionAgenda, esInteresAgenda, extraerHorario, parsearComandoAgenda } from './agendaPolicy.js';

const TTL = 15 * 60_000;
const permitida = l => l && ['posible', 'sin_clasificar'].includes(l.categoria);
const conHorario = s => /\b(hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|hora|cuando|dia|fecha|tarde|semana|mes|agend\w*|quedamos|confirmad\w*)\b|\d{1,2}[:/]\d{2}|\ba las? \d/.test(textoAgenda(s));
const esCambio = s => {
  const t = textoAgenda(s);
  return !/\b(no|sin)\s+(?:hay que\s+)?(?:cancel\w*|anul\w*|reprogram\w*)/.test(t)
    && /\b(cancel\w*|anul\w*|reprogram\w*|pospon\w*|posterg\w*|cambiar\s+(?:la\s+)?(?:hora|fecha)|no puedo|ya no pod\w*)\b/.test(t);
};
const fechaTexto = f => new Date(f).toLocaleString('es-PE', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Lima',
});
const contactoTexto = a => a.nombre || (a.telefono ? `+${a.telefono}` : a.lid || 'contacto sin nombre');

// Explicit dependencies keep the real durable workflow testable without sending WhatsApps.
export function crearAgenda({ pool, query, enviarTexto, normalizarTelefono, esChatExcluido,
  now = Date.now, codigo = () => randomBytes(4).toString('hex').toUpperCase() }) {
  const vigente = f => Number.isFinite(new Date(f).getTime())
    && now() - new Date(f).getTime() >= 0 && now() - new Date(f).getTime() <= TTL;
  async function configuracion(ejecutar = query) {
    const { rows } = await ejecutar("SELECT clave, valor FROM config WHERE clave IN ('auto_agenda_whatsapp','numero_recordatorios')");
    const cfg = Object.fromEntries(rows.map(r => [r.clave, r.valor]));
    return { activa: cfg.auto_agenda_whatsapp === 'true', numero: normalizarTelefono(cfg.numero_recordatorios || '') };
  }
  async function registrarOrdenAgenda(e) {
    if (!e?.waId || e.historial || !vigente(e.fechaEvento) || esChatExcluido(e.telefono, e.lid)) return false;
    const orden = parsearComandoAgenda(e.cuerpo);
    if (!orden) return false;
    const cfg = await configuracion();
    // Authenticate the reminder CHAT, never a code quoted by an unrelated customer.
    // Both directions support the owner's own WhatsApp/self chat.
    if (!cfg.activa || !cfg.numero || normalizarTelefono(e.telefono) !== cfg.numero) return false;
    await query(`INSERT INTO agenda_ordenes (wa_id,codigo,accion,horario,fecha_evento)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [e.waId, orden.codigo, orden.accion, orden.horario || null, e.fechaEvento]);
    return true;
  }
  async function registrarEntradaAgenda(resultado) {
    const e = resultado?.evento;
    if (!e || !resultado.leadId || e.historial || e.media || resultado.ignored
      || !permitida(resultado) || !vigente(e.fechaEvento) || !vigente(resultado.fechaRecepcion)
      || esChatExcluido(resultado.telefono, e.jid, e.jidAlt)) return;
    // Also called after a crash/dedup: the durable row is keyed by the ORIGINAL message.
    await query(`INSERT INTO agenda_entradas (mensaje_id,lead_id)
      SELECT m.id,m.lead_id FROM lead_mensajes m JOIN leads l ON l.id=m.lead_id
      WHERE m.wa_id=$1 AND m.lead_id=$2 AND NOT m.automatico
        AND l.categoria IN ('posible','sin_clasificar')
        AND (SELECT valor FROM config WHERE clave='auto_agenda_whatsapp')='true'
      ON CONFLICT DO NOTHING`, [e.waId, resultado.leadId]);
  }
  async function aviso(db, id, clase) {
    await db.query('INSERT INTO agenda_avisos (solicitud_id,clase) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, clase]);
  }
  async function solicitud(db, lead, mensaje, horario, motivo, revision = false) {
    const { rows: previas } = await db.query(`SELECT * FROM agenda_solicitudes
      WHERE lead_id=$1 AND estado='pendiente' AND (vence_en>now() OR requiere_revision) ORDER BY id DESC FOR UPDATE`, [lead.id]);
    // A newer message updates one open question instead of spamming another.
    if (previas.length) {
      await db.query('UPDATE agenda_solicitudes SET motivo=$2,fecha_propuesta=$3,requiere_revision=requiere_revision OR $4 WHERE id=$1',
        [previas[0].id, motivo, horario.fechaISO, revision]);
      return previas[0];
    }
    const { rows } = await db.query(`INSERT INTO agenda_solicitudes
      (codigo,lead_id,mensaje_id,estado,motivo,fecha_propuesta,requiere_revision)
      VALUES ($1,$2,$3,'pendiente',$4,$5,$6) ON CONFLICT (mensaje_id) DO UPDATE SET mensaje_id=EXCLUDED.mensaje_id RETURNING *`,
    [codigo(), lead.id, mensaje.id, motivo, horario.fechaISO, revision]);
    await aviso(db, rows[0].id, 'consulta');
    return rows[0];
  }
  async function guardarCita(db, lead, mensaje, horario, ordenExplicita = false) {
    const { rows: citas } = await db.query('SELECT * FROM citas WHERE lead_id=$1 ORDER BY id DESC FOR UPDATE', [lead.id]);
    if (citas.filter(c => c.estado === 'pendiente').length > 1) return { conflicto: 'Hay varias citas pendientes para este contacto. Revisa en Citas cuÃ¡l deseas cambiar.' };
    const igual = citas.find(c => new Date(c.fecha_hora).getTime() === new Date(horario.fechaISO).getTime());
    // A cancellation/result is a human decision: do not silently reopen it.
    if (igual && igual.estado !== 'pendiente') return { conflicto: 'Esa cita ya tiene un resultado o fue cancelada. RevÃ­sala en Citas.' };
    const anterior = igual ? await db.query("SELECT id FROM agenda_solicitudes WHERE cita_id=$1 AND estado='agendada' LIMIT 1", [igual.id]) : { rows: [] };
    const pendiente = citas.find(c => c.estado === 'pendiente' && c.id !== igual?.id);
    if (pendiente && !ordenExplicita) return { conflicto: 'Ya existe otra cita pendiente. Confirma si deseas cambiarla.' };
    if (pendiente && !igual) {
      const propias = await db.query("SELECT id FROM agenda_solicitudes WHERE cita_id=$1 AND estado='agendada' LIMIT 1", [pendiente.id]);
      if (!propias.rows.length) return { conflicto: 'Hay una cita manual o anterior. RevÃ­sala en Citas antes de cambiarla.' };
    }
    // Serializes appointments for the SAME lead; a second person at that time needs clarification.
    await db.query('SELECT pg_advisory_xact_lock(291233, 1)');
    const { rows: ocupadas } = await db.query(`SELECT id FROM citas WHERE estado='pendiente'
      AND fecha_hora=$1 AND lead_id<>$2 LIMIT 1`, [horario.fechaISO, lead.id]);
    if (ocupadas.length) return { conflicto: 'Ese horario ya tiene otra cita. Indica otro horario.' };
    let cita = igual;
    if (!cita && pendiente) {
      const r = await db.query(`UPDATE citas SET fecha_hora=$2,texto='Demo / reuniÃ³n por WhatsApp',
        recordatorio_enviado_at=NULL WHERE id=$1 RETURNING *`, [pendiente.id, horario.fechaISO]);
      cita = r.rows[0];
    } else if (!cita) {
      const r = await db.query(`INSERT INTO citas (lead_id,fecha_hora,texto,origen)
        VALUES ($1,$2,'Demo / reuniÃ³n por WhatsApp','manual') RETURNING *`, [lead.id, horario.fechaISO]);
      cita = r.rows[0];
    }
    let { rows } = await db.query(`UPDATE agenda_solicitudes SET estado='agendada',cita_id=$2,
      fecha_propuesta=$3,motivo='Horario confirmado' WHERE lead_id=$1 AND estado='pendiente' RETURNING *`,
    [lead.id, cita.id, horario.fechaISO]);
    if (!rows.length) {
      if (anterior.rows.length) return { cita };
      const r = await db.query(`INSERT INTO agenda_solicitudes
        (codigo,lead_id,mensaje_id,estado,motivo,fecha_propuesta,cita_id)
        VALUES ($1,$2,$3,'agendada','Horario confirmado',$4,$5)
        ON CONFLICT (mensaje_id) DO UPDATE SET mensaje_id=EXCLUDED.mensaje_id RETURNING *`,
      [codigo(), lead.id, mensaje.id, horario.fechaISO, cita.id]);
      rows = r.rows;
    }
    await db.query("UPDATE agenda_avisos SET estado='omitido' WHERE solicitud_id=ANY($1::int[]) AND clase='consulta' AND estado='pendiente'", [rows.map(r => r.id)]);
    // Only the owner is notified. Never send a second confirmation to the customer.
    await aviso(db, rows[0].id, 'resultado');
    return { cita };
  }
  async function procesarMensaje(db, entrada) {
    const { rows } = await db.query(`SELECT m.*,l.telefono,l.lid,l.categoria,l.id AS contacto_id
      FROM lead_mensajes m JOIN leads l ON l.id=m.lead_id WHERE m.id=$1`, [entrada.mensaje_id]);
    const m = rows[0];
    if (!m || !permitida(m) || m.automatico || esChatExcluido(m.telefono, m.lid) || !vigente(m.fecha)) return;
    const cfg = await configuracion(sql => db.query(sql));
    if (!cfg.activa || cfg.numero === normalizarTelefono(m.telefono)) return;
    const { rows: contexto } = await db.query(`SELECT id,cuerpo,direccion,fecha FROM lead_mensajes
      WHERE lead_id=$1 AND NOT automatico AND fecha<=$2 AND fecha>=$2::timestamptz-interval '24 hours'
      ORDER BY fecha DESC,id DESC LIMIT 24`, [m.lead_id, m.fecha]);
    const lead = { id: m.lead_id, telefono: m.telefono, lid: m.lid, categoria: m.categoria };
    const confirmada = m.direccion === 'out' && esConfirmacionAgenda(m.cuerpo);
    const candidata = m.direccion === 'out' && /\b(quedamos|agendad[oa]|confirmad[oa])\b/.test(textoAgenda(m.cuerpo));
    const cambio = esCambio(m.cuerpo);
    const comercial = contexto.some(c => esInteresAgenda(c.cuerpo));
    if (!comercial && !(m.categoria === 'posible' && (candidata || cambio))) {
      if (!cambio) return;
      const propias = await db.query("SELECT id FROM citas WHERE lead_id=$1 AND estado='pendiente' LIMIT 1", [lead.id]);
      if (!propias.rows.length) return;
    }
    if (!candidata && !cambio && (m.direccion !== 'in' || !conHorario(m.cuerpo))) return;
    // A later link/greeting doesn't supersede a valid agreement. A newer
    // confirmation, cancellation or rebooking does, regardless of direction.
    const { rows: posteriores } = await db.query(`SELECT cuerpo,direccion FROM lead_mensajes WHERE lead_id=$1
      AND NOT automatico AND (fecha>$2 OR (fecha=$2 AND id>$3)) ORDER BY fecha DESC,id DESC LIMIT 24`, [m.lead_id, m.fecha, m.id]);
    if (posteriores.some(p => esCambio(p.cuerpo) || (p.direccion === 'out' && esConfirmacionAgenda(p.cuerpo)))) return;
    const horario = extraerHorario(m.cuerpo, m.fecha, now());
    if (cambio) {
      // Invalidate the former question/code; never let an old proposal revive
      // a cancelled agreement. The owner must explicitly resolve this change.
      const { rows: anteriores } = await db.query("UPDATE agenda_solicitudes SET estado='descartada' WHERE lead_id=$1 AND estado='pendiente' RETURNING id", [lead.id]);
      if (anteriores.length) await db.query("UPDATE agenda_avisos SET estado='omitido' WHERE solicitud_id=ANY($1::int[]) AND estado='pendiente'", [anteriores.map(s => s.id)]);
      const revision = await solicitud(db, lead, m, horario, 'Se pidiÃ³ cancelar o cambiar la cita. Confirma un nuevo horario con AGENDAR, cancÃ©lala con CANCELAR o conserva el acuerdo anterior con DESCARTAR. Se pausa su recordatorio mientras lo revisas.', true);
      const { rows: candidatas } = await db.query("SELECT id FROM citas WHERE lead_id=$1 AND estado='pendiente' FOR UPDATE", [lead.id]);
      // Bind the question to ONE existing appointment, never to the entire contact.
      await db.query('UPDATE agenda_solicitudes SET cita_id=$2 WHERE id=$1', [revision.id, candidatas.length === 1 ? candidatas[0].id : null]);
      return;
    }
    if (confirmada && horario.fechaISO) {
      const r = await guardarCita(db, lead, m, horario);
      if (!r.conflicto) return;
      await solicitud(db, lead, m, horario, r.conflicto);
    } else {
      await solicitud(db, lead, m, horario, candidata
        ? horario.motivo : 'El cliente propuso una cita; falta que confirmes tu disponibilidad. ' + (horario.motivo || ''));
    }
  }
  async function procesarOrden(db, orden) {
    const { rows } = await db.query(`SELECT s.*,l.telefono,l.lid,l.categoria FROM agenda_solicitudes s
      JOIN leads l ON l.id=s.lead_id WHERE s.codigo=$1 FOR UPDATE OF s,l`, [orden.codigo]);
    const s = rows[0];
    if (!s || !permitida(s) || esChatExcluido(s.telefono, s.lid) || s.estado !== 'pendiente'
      || (!s.requiere_revision && new Date(s.vence_en).getTime() <= now())) return;
    if (orden.accion === 'descartar') {
      await db.query("UPDATE agenda_solicitudes SET estado='descartada',motivo='Descartada por el responsable' WHERE id=$1", [s.id]);
      await db.query("UPDATE agenda_avisos SET estado='omitido' WHERE solicitud_id=$1 AND estado='pendiente'", [s.id]);
      return;
    }
    if (orden.accion === 'cancelar') {
      if (!s.cita_id) {
        const pendientes = await db.query("SELECT id FROM citas WHERE lead_id=$1 AND estado='pendiente' FOR UPDATE", [s.lead_id]);
        if (pendientes.rows.length) {
          await db.query("UPDATE agenda_solicitudes SET motivo='No hay una cita Ãºnica identificada para cancelar. Revisa en Citas cuÃ¡l corresponde.' WHERE id=$1", [s.id]);
          await db.query(`INSERT INTO agenda_avisos(solicitud_id,clase) VALUES($1,'consulta')
            ON CONFLICT(solicitud_id,clase) DO UPDATE SET estado='pendiente',creado_en=now()`, [s.id]);
          return;
        }
      } else {
        await db.query("UPDATE citas SET estado='cancelada',origen='manual' WHERE id=$1 AND lead_id=$2 AND estado='pendiente'", [s.cita_id, s.lead_id]);
      }
      await db.query("UPDATE agenda_solicitudes SET estado='descartada',motivo='Cita cancelada por el responsable' WHERE id=$1", [s.id]);
      await db.query("UPDATE agenda_avisos SET estado='omitido' WHERE solicitud_id=$1 AND estado='pendiente'", [s.id]);
      return;
    }
    const horario = extraerHorario(orden.horario, orden.fecha_evento, now());
    if (!horario.fechaISO) {
      await db.query('UPDATE agenda_solicitudes SET motivo=$2 WHERE id=$1', [s.id, horario.motivo]);
      await db.query(`INSERT INTO agenda_avisos(solicitud_id,clase) VALUES($1,'consulta')
        ON CONFLICT(solicitud_id,clase) DO UPDATE SET estado='pendiente',creado_en=now()`, [s.id]);
      return;
    }
    const r = await guardarCita(db, { id: s.lead_id }, { id: s.mensaje_id }, horario, true);
    if (r.conflicto) {
      await db.query('UPDATE agenda_solicitudes SET motivo=$2 WHERE id=$1', [s.id, r.conflicto]);
      await db.query(`INSERT INTO agenda_avisos(solicitud_id,clase) VALUES($1,'consulta')
        ON CONFLICT(solicitud_id,clase) DO UPDATE SET estado='pendiente',creado_en=now()`, [s.id]);
    }
  }
  async function transaccion(tipo, id) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const orden = tipo === 'orden';
      const tabla = orden ? 'agenda_ordenes' : 'agenda_entradas';
      const llave = orden ? 'wa_id' : 'mensaje_id';
      const { rows } = await db.query(`SELECT * FROM ${tabla} WHERE ${llave}=$1 AND estado='pendiente' FOR UPDATE SKIP LOCKED`, [id]);
      if (rows.length) {
        const r = rows[0];
        const cfg = await configuracion(sql => db.query(sql));
        if (cfg.activa && vigente(orden ? r.fecha_evento : r.creado_en)) {
          // Serialize inbox messages and owner commands for the same lead.
          const leadId = orden ? (await db.query('SELECT lead_id FROM agenda_solicitudes WHERE codigo=$1', [r.codigo])).rows[0]?.lead_id : r.lead_id;
          if (leadId) {
            await db.query('SELECT pg_advisory_xact_lock(291232,$1::int)', [leadId]);
            if (orden) await procesarOrden(db, r); else await procesarMensaje(db, r);
          }
        }
        await db.query(`UPDATE ${tabla} SET estado=$2 WHERE ${llave}=$1`, [id, vigente(orden ? r.fecha_evento : r.creado_en) ? 'procesado' : 'vencido']);
      }
      await db.query('COMMIT');
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
    finally { db.release(); }
  }
  async function enviarAvisos() {
    const cfg = await configuracion();
    if (!cfg.activa || !cfg.numero || esChatExcluido(cfg.numero)) return;
    const { rows } = await query(`SELECT a.*,s.estado AS solicitud_estado,s.codigo,s.motivo,s.fecha_propuesta,s.vence_en,
      s.requiere_revision,l.telefono,l.lid,l.categoria FROM agenda_avisos a JOIN agenda_solicitudes s ON s.id=a.solicitud_id
      JOIN leads l ON l.id=s.lead_id WHERE a.estado='pendiente' ORDER BY a.id LIMIT 20`);
    for (const a of rows) {
      if (!permitida(a) || esChatExcluido(a.telefono, a.lid) || !vigente(a.creado_en)
        || (a.clase === 'consulta' && (a.solicitud_estado !== 'pendiente' || (!a.requiere_revision && new Date(a.vence_en).getTime() <= now())))) {
        await query("UPDATE agenda_avisos SET estado='omitido' WHERE id=$1 AND estado='pendiente'", [a.id]);
        continue;
      }
      const contacto = contactoTexto(a);
      const texto = a.clase === 'resultado'
        ? `Agendado para ${fechaTexto(a.fecha_propuesta)} (hora de PerÃº).\nContacto: ${contacto}.\nGuardado en Citas. Recordatorio segÃºn la cita. No se enviÃ³ otra confirmaciÃ³n al cliente.`
        : `Agenda ${a.codigo} Â· Contacto ${contacto}\n${a.motivo}\n${a.fecha_propuesta ? `Propuesta: ${fechaTexto(a.fecha_propuesta)} (PerÃº).\n` : ''}Para guardarla responde en este chat:\nAGENDAR ${a.codigo} DD/MM/AAAA HH:MM\nUsa hora de 24 horas, por ejemplo 17:00 para 5 p. m.\n${a.requiere_revision ? `Para cancelar la cita: CANCELAR ${a.codigo}.\n` : ''}Para descartar esta propuesta: DESCARTAR ${a.codigo}.\nTodavÃ­a no hay una cita nueva guardada.`;
      // Reserve BEFORE the network call. A crash/timeout is uncertain, never blindly resend.
      const r = await query(`UPDATE agenda_avisos a SET estado='enviando' WHERE a.id=$1 AND a.estado='pendiente'
        AND EXISTS (SELECT 1 FROM agenda_solicitudes s WHERE s.id=a.solicitud_id
          AND ((a.clase='consulta' AND s.estado='pendiente' AND (s.vence_en>now() OR s.requiere_revision))
            OR (a.clase='resultado' AND s.estado='agendada')))
        RETURNING a.id`, [a.id]);
      if (!r.rows.length) continue;
      try {
        await enviarTexto(cfg.numero, texto);
        await query("UPDATE agenda_avisos SET estado='enviado' WHERE id=$1", [a.id]);
      } catch {
        await query("UPDATE agenda_avisos SET estado='incierto' WHERE id=$1", [a.id]);
        console.error('[agenda] aviso_sin_confirmacion');
      }
    }
  }
  let ocupado = false;
  async function revisarAgenda() {
    if (ocupado) return;
    ocupado = true;
    try {
      const cfg = await configuracion();
      if (!cfg.activa) return;
      await query("UPDATE agenda_solicitudes SET estado='vencida' WHERE estado='pendiente' AND NOT requiere_revision AND vence_en<=now()");
      const ordenes = await query("SELECT wa_id FROM agenda_ordenes WHERE estado='pendiente' ORDER BY creado_en LIMIT 25");
      for (const r of ordenes.rows) await transaccion('orden', r.wa_id);
      const entradas = await query("SELECT mensaje_id FROM agenda_entradas WHERE estado='pendiente' AND proximo_intento<=now() ORDER BY mensaje_id LIMIT 25");
      for (const r of entradas.rows) {
        try { await transaccion('entrada', r.mensaje_id); }
        catch {
          await query(`UPDATE agenda_entradas SET intentos=intentos+1,
            proximo_intento=now()+interval '1 minute' WHERE mensaje_id=$1`, [r.mensaje_id]);
          console.error('[agenda] entrada_pendiente');
        }
      }
      await enviarAvisos();
    } catch { console.error('[agenda] revision_pendiente'); }
    finally { ocupado = false; }
  }
  return { registrarOrdenAgenda, registrarEntradaAgenda, revisarAgenda, transaccion, enviarAvisos };
}

const agenda = crearAgenda({ pool, query, enviarTexto, normalizarTelefono, esChatExcluido });
export const { registrarOrdenAgenda, registrarEntradaAgenda } = agenda;
let timer;
export function iniciarAgendaWhatsApp() {
  if (timer) return;
  timer = setInterval(() => void agenda.revisarAgenda(), 15_000);
  timer.unref?.();
  void agenda.revisarAgenda();
}
