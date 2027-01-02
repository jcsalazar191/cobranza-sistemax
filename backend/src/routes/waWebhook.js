import { Router } from 'express';
import pg from 'pg';
import { getEvolutionCreds, enviarTexto } from '../evolution.js';
import { guardarMensaje } from '../leadsStore.js';
import { setQr } from '../qrStore.js';
import { memoriaAlDia } from '../memoria.js';
import { procesarMedia } from '../media.js';
import { mensajePrimerContacto } from '../commercialOffer.js';
import { sugerirRespuesta } from '../sysfarma.js';
import { interesNegocio } from '../autoResponsePolicy.js';
import { query } from '../db.js';
import { crearAutorrespondedorSeguro } from '../autoResponseSafety.js';
import { minimizarEventos, recibirEventos, procesarEntrada } from '../waInbox.js';

export const waWebhookRouter = Router();
const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export { interesNegocio } from '../autoResponsePolicy.js';

async function procesarMediaMensaje({ waId, leadId }) {
  const { rows } = await query('SELECT categoria FROM leads WHERE id = $1', [leadId]);
  // Multimedia, memoria y respuestas automáticas pertenecen únicamente al
  // flujo confirmado de prospectos. Un contacto importado sin clasificar no
  // debe activar efectos laterales por el solo hecho de escribir.
  if (!rows[0] || rows[0].categoria !== 'posible') return;
  const r = await procesarMedia(waId, { leer: rows[0].categoria === 'posible' });
  await query(`UPDATE lead_mensajes SET media_archivo = $1, media_mime = $2,
    media_nombre = $3, media_texto = $4, tipo = $5 WHERE wa_id = $6`,
  [r.archivo, r.mimetype, r.fileName || null, r.texto || null, r.tipo, waId]);
  await actualizarMemoriaPosible(leadId);
}

async function actualizarMemoriaPosible(leadId) {
  const { rows } = await query('SELECT categoria FROM leads WHERE id = $1', [leadId]);
  if (rows[0]?.categoria === 'posible') await memoriaAlDia(leadId);
}

// Locks must not occupy the application pool: memory/message persistence also
// needs it while a response is in flight. Limit AI concurrency independently.
const autoResponsePool = new pg.Pool({
  connectionString: process.env.DATABASE_URL, max: 3,
  connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000, allowExitOnIdle: true,
});
autoResponsePool.on('error', () => console.error('[wa-webhook] conexion_autorespuesta_fallida'));
const responderSeguro = crearAutorrespondedorSeguro({
  pool: autoResponsePool, esperar, enviarTexto, guardarMensaje, memoriaAlDia, sugerirRespuesta, mensajePrimerContacto,
});

export async function autoResponderPrimerContacto(trigger) {
  return responderSeguro(trigger, true);
}

export async function autoResponderPalabraClave(trigger, permitirSinClasificar = false) {
  return responderSeguro(trigger, false, permitirSinClasificar);
}

export function programarEfectos(resultado) {
  if (!resultado?.nuevo || resultado.reintento || !resultado.evento || resultado.evento.historial) return;
  const { leadId, categoria, primerContacto, telefono, evento: e } = resultado;
  // A LID-only contact can be stored and considered for agenda, but automatic
  // customer replies and media retrieval require a resolved phone number.
  if (!telefono) return;
  const fallo = () => console.error('[wa-webhook] efecto_fallido');
  if (e.media) {
    if (categoria === 'posible') void procesarMediaMensaje({ waId: e.waId, leadId }).catch(fallo);
  } else if (e.direccion === 'in' && categoria === 'sin_clasificar' && interesNegocio(e.cuerpo)) {
    // New chats are initially unclassified. A relevant first question can get
    // an answer without changing the owner's classification decision.
    void autoResponderPalabraClave({ leadId, telefono, waId: e.waId, fechaEvento: e.fechaEvento,
      fechaRecepcion: resultado.fechaRecepcion ?? e.fechaRecepcion }, true).catch(fallo);
  } else if (categoria === 'posible' && e.direccion === 'in' && interesNegocio(e.cuerpo)) {
    const responder = primerContacto ? autoResponderPrimerContacto : autoResponderPalabraClave;
    void responder({ leadId, telefono, waId: e.waId, fechaEvento: e.fechaEvento,
      fechaRecepcion: resultado.fechaRecepcion ?? e.fechaRecepcion }).catch(fallo);
  } else if (categoria === 'posible') void actualizarMemoriaPosible(leadId).catch(fallo);
}

waWebhookRouter.post('/:token', async (req, res) => {
  try {
    const creds = await getEvolutionCreds();
    if (!creds.webhookToken || req.params.token !== creds.webhookToken) return res.status(401).json({ ok: false });
    const body = req.body || {};
    const evento = String(body.event || body.eventName || '').toLowerCase().replace(/_/g, '.');
    // QR is ephemeral session state; never persist that credential in the inbox.
    if (evento === 'qrcode.updated') {
      const data = body.data;
      const b64 = data?.qrcode?.base64 || data?.base64 || (typeof data?.qrcode === 'string' ? data.qrcode : null);
      if (b64) setQr(b64);
      return res.json({ ok: true });
    }
    const ids = await recibirEventos(minimizarEventos(body));
    // Intake success requires the durable COMMIT above; application can retry.
    for (const id of ids) {
      try { programarEfectos(await procesarEntrada(id)); }
      catch { console.error('[wa-inbox] procesamiento_pendiente'); }
    }
    return res.json({ ok: true });
  } catch {
    console.error('[wa-webhook] recepcion_fallida');
    return res.status(503).json({ ok: false, error: 'recepcion_no_confirmada' });
  }
});
