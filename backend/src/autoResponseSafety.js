import { esChatExcluido } from './waPrivacy.js';
import { interesNegocio } from './autoResponsePolicy.js';

// Separate namespace from inbox (291229) and history sync (291230).
const LOCK_NAMESPACE = 291231;
export const AUTO_RESPONSE_TTL_MS = 5 * 60 * 1000;

function timestamp(value) {
  if (!(value instanceof Date) && (typeof value !== 'string' || !value.trim())) return NaN;
  return new Date(value).getTime();
}

export function triggerVigente(trigger, now = Date.now()) {
  if (!trigger) return false;
  const event = timestamp(trigger.fechaEvento);
  const receipt = timestamp(trigger.fechaRecepcion);
  return Boolean(trigger.waId) && Number.isFinite(event) && Number.isFinite(receipt)
    && event <= now && receipt <= now
    && now - event <= AUTO_RESPONSE_TTL_MS && now - receipt <= AUTO_RESPONSE_TTL_MS;
}

// Dependencies are explicit so the actual workflow can be tested without a
// provider, a database, timers or any real outbound messages.
export function crearAutorrespondedorSeguro({ pool, esperar, enviarTexto, guardarMensaje,
  memoriaAlDia, sugerirRespuesta, mensajePrimerContacto, now = Date.now, random = Math.random }) {
  let activos = 0;
  return async function responder(trigger, primerContacto = false, permitirSinClasificar = false) {
    if (!trigger?.waId || !Number.isSafeInteger(Number(trigger.leadId)) || Number(trigger.leadId) <= 0) return;
    if (esChatExcluido(trigger.telefono)) return;
    // fechaRecepcion may not be returned by the inbox: the persisted trigger is
    // authoritative. Never substitute the current time for a missing timestamp.
    const base = { ...trigger, fechaRecepcion: trigger.fechaRecepcion ?? trigger.fechaEvento };
    if (!triggerVigente(base, now())) return;
    // Wait outside the pool, including when several different leads arrive.
    while (activos >= 3) {
      await esperar(250);
      if (!triggerVigente(base, now())) return;
    }
    activos++;
    let client;
    let locked = false;
    let discard = false;
    try {
      // Release unsuccessful connections while waiting: contenders must not
      // exhaust the pool needed by message intake or the lock holder's work.
      while (triggerVigente(base, now())) {
        client = await pool.connect();
        try {
          const result = await client.query('SELECT pg_try_advisory_lock(291231, $1::int) AS locked', [trigger.leadId]);
          locked = result.rows[0]?.locked === true;
        } catch (error) { client.release(true); client = null; throw error; }
        if (locked) break;
        client.release(); client = null;
        await esperar(250);
      }
      if (!locked) return;
      const validar = async () => {
        const { rows } = await client.query(`SELECT l.*,
            (SELECT valor FROM config WHERE clave = $3) AS habilitado,
            t.fecha AS trigger_fecha, t.fecha_recepcion AS trigger_recepcion, t.cuerpo AS trigger_cuerpo,
            EXISTS (SELECT 1 FROM lead_mensajes m WHERE m.lead_id = l.id
              AND ((m.id > t.id AND m.direccion IN ('in', 'out'))
                OR (m.direccion = 'in' AND m.fecha > t.fecha)
                OR (m.direccion = 'out' AND m.fecha >= t.fecha)
                OR ($4::boolean AND m.direccion = 'out'))) AS superado
          FROM leads l JOIN lead_mensajes t ON t.lead_id = l.id
          WHERE l.id = $1 AND t.wa_id = $2 AND t.direccion = 'in'`,
        [trigger.leadId, trigger.waId, primerContacto ? 'auto_primer_contacto' : 'auto_responder_claves', primerContacto]);
        const lead = rows[0];
        if (lead && esChatExcluido(lead.telefono, lead.lid)) return null;
        const categoriaPermitida = lead?.categoria === 'posible'
          || (permitirSinClasificar && lead?.categoria === 'sin_clasificar' && interesNegocio(lead.trigger_cuerpo));
        if (!lead || lead.telefono !== trigger.telefono
            || lead.habilitado === 'false' || lead.superado
            || (lead.bot_pausado_hasta && timestamp(lead.bot_pausado_hasta) > now())
            || timestamp(lead.trigger_fecha) !== timestamp(trigger.fechaEvento)
            || !triggerVigente({ waId: trigger.waId, fechaEvento: lead.trigger_fecha,
              fechaRecepcion: lead.trigger_recepcion }, now())
            || (trigger.fechaRecepcion != null && !triggerVigente(trigger, now()))
            || !categoriaPermitida) return null;
        return lead;
      };
      if (!await validar()) return;
      await esperar(3000 + random() * 5000);
      const lead = await validar();
      if (!lead) return;
      let cuerpo;
      if (primerContacto) cuerpo = mensajePrimerContacto();
      else {
        const memoria = permitirSinClasificar ? null : await memoriaAlDia(trigger.leadId).catch(() => null);
        const { rows: mensajes } = await client.query(
          'SELECT direccion, cuerpo, fecha FROM lead_mensajes WHERE lead_id = $1 ORDER BY fecha DESC, id DESC LIMIT 32',
          [trigger.leadId]);
        if (!await validar()) return;
        cuerpo = await sugerirRespuesta({ lead, mensajes: mensajes.reverse(), memoria });
      }
      // Recheck flags, category, TTL, human replies and newer incoming messages
      // after AI finishes, immediately before contacting the provider.
      if (!cuerpo || !String(cuerpo).trim() || !await validar()) return;
      const resp = await enviarTexto(trigger.telefono, cuerpo);
      await guardarMensaje({ telefono: trigger.telefono, cuerpo, direccion: 'out',
        waId: resp?.key?.id ? String(resp.key.id) : null, automatico: true });
    } finally {
      if (locked) {
        try { await client.query(`SELECT pg_advisory_unlock(${LOCK_NAMESPACE}, $1::int)`, [trigger.leadId]); }
        catch { discard = true; }
      }
      try { client?.release(discard); }
      finally { activos--; }
    }
  };
}
