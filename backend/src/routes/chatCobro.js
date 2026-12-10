import { Router } from 'express';
import { query } from '../db.js';
import { enriquecerCliente } from '../logic.js';
import { getGeminiCreds, getNvidiaCreds } from './config.js';

export const chatCobroRouter = Router();

const MEDIOS = ['EFECTIVO', 'BCP', 'BN', 'YAPE'];
const PERIODOS = ['MENSUAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL'];
const ACCIONES = [
  'registrar_pago', 'eliminar_pago', 'crear_cliente', 'editar_cliente', 'eliminar_cliente',
  'baja_cliente', 'reactivar_cliente', 'consultar', 'ninguna',
];

// Gemini, cuando hay audio en la entrada, a veces corrompe los bytes de algunas
// tildes (p.ej. "í"). Por eso pedimos respuesta sin acentos y, por si acaso,
// limpiamos el caracter de reemplazo (U+FFFD) y el soft hyphen (U+00AD) que deja.
function limpiarTexto(s) {
  return String(s || '')
    .replace(/�/g, '')  // caracter de reemplazo de UTF-8 roto
    .replace(/­/g, '')  // soft hyphen que deja la corrupcion
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

// Fecha de hoy en hora local (el proceso corre con TZ=America/Lima).
function hoyLima() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    accion: { type: 'string', enum: ACCIONES },
    cliente_id: { type: 'integer' },
    monto: { type: 'number' },
    meses: { type: 'integer' },
    abono: { type: 'boolean' },
    fecha: { type: 'string' },
    medio: { type: 'string', enum: MEDIOS },
    nuevo_cliente: {
      type: 'object',
      properties: {
        nombre: { type: 'string' },
        whatsapp: { type: 'string' },
        monto: { type: 'number' },
        periodo: { type: 'string', enum: PERIODOS },
        dia_cobro: { type: 'integer' },
        pago_inicial: { type: 'number' },
      },
    },
    edit_nombre: { type: 'string' },
    edit_whatsapp: { type: 'string' },
    edit_monto: { type: 'number' },
    edit_periodo: { type: 'string', enum: PERIODOS },
    edit_dia_cobro: { type: 'integer' },
    transcript: { type: 'string' },
    respuesta: { type: 'string' },
    faltan: { type: 'array', items: { type: 'string' } },
  },
  required: ['accion', 'respuesta'],
};

// Llama a Gemini (multimodal: texto y/o audio). Devuelve el JSON parseado o lanza
// (err.status con el codigo HTTP).
async function pedirGemini({ system, parts, model, apiKey }) {
  const body = {
    system_instruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      thinkingConfig: { thinkingBudget: 0 },
      temperature: 0.2,
    },
  };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) {
    const e = new Error(`Gemini ${r.status}`);
    e.status = r.status;
    e.detalle = (await r.text().catch(() => '')).slice(0, 300);
    throw e;
  }
  const data = await r.json();
  const raw = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  return JSON.parse(raw);
}

// Gemini con reintentos: el free tier da 503 (saturado) o timeouts intermitentes,
// sobre todo con audio (que no tiene respaldo). Reintenta esos casos transitorios.
async function pedirGeminiRobusto(args) {
  const transitorio = (e) => e?.status === 503 || e?.status === 429
    || /aborted|timeout|fetch failed|network/i.test(e?.message || '');
  let ultimo;
  for (let intento = 0; intento < 3; intento += 1) {
    try {
      return await pedirGemini(args);
    } catch (e) {
      ultimo = e;
      if (!transitorio(e) || intento === 2) throw e;
      await new Promise((r) => { setTimeout(r, 600); });
    }
  }
  throw ultimo;
}

// Respaldo: NVIDIA NIM (OpenAI-compatible). Solo TEXTO (no transcribe audio).
async function pedirNvidia({ system, texto, creds }) {
  const r = await fetch(`${creds.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creds.apiKey}` },
    body: JSON.stringify({
      model: creds.model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: texto }],
      temperature: 0.2,
      max_tokens: 600,
      response_format: { type: 'json_object' },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) {
    const e = new Error(`NVIDIA ${r.status}`);
    e.status = r.status;
    e.detalle = (await r.text().catch(() => '')).slice(0, 300);
    throw e;
  }
  const data = await r.json();
  return JSON.parse(data?.choices?.[0]?.message?.content || '');
}

// POST /api/chat-cobro
// body: { texto?: string, audio?: { mime, data }, contexto?: object }
// Asistente de cobranzas con Gemini: detecta UNA accion y sus datos. La app
// SIEMPRE confirma en pantalla (no ejecuta nada solo).
chatCobroRouter.post('/', async (req, res, next) => {
  try {
    const texto = typeof req.body.texto === 'string' ? req.body.texto.trim() : '';
    const audio = req.body.audio && typeof req.body.audio === 'object' ? req.body.audio : null;
    if (!texto && !(audio && audio.data)) {
      return res.status(400).json({ error: 'Envia texto o audio.' });
    }

    const { apiKey, model } = await getGeminiCreds();
    if (!apiKey) {
      return res.json({
        configurado: false,
        accion: 'ninguna',
        respuesta: 'Falta tu API key de Gemini. Configurala en Ajustes (boton "Mensaje") para usar el chat.',
      });
    }

    const { rows } = await query('SELECT * FROM clientes ORDER BY nombre');
    const clientes = rows.map((c) => enriquecerCliente(c));
    const lista = clientes
      .map((c) => c.modalidad === 'PAGO_UNICO'
        ? `${c.id}: ${c.nombre} | PAGO UNICO S/${c.monto} | soporte ${c.soporte_estado} hasta ${c.soporte_hasta || 'sin compra'} | ${c.activo ? 'activo' : 'inactivo'}`
        : `${c.id}: ${c.nombre} | ${c.periodo} | cuota S/${c.monto}/mes | ${c.activo ? 'activo' : 'inactivo'} | debe S/${c.deuda} (${c.meses_debe}m) | ${c.deuda > 0 ? 'periodos pendientes' : 'proximo pago'} ${c.fecha_vencimiento_label}`)
      .join('\n');

    // Totales YA calculados por el codigo (para que el asistente NO sume a mano
    // y de cifras erroneas en consultas de totales).
    const activos = clientes.filter((c) => c.activo);
    const totDeuda = Number(activos.reduce((s, c) => s + Number(c.deuda), 0).toFixed(2));
    const totIngreso = Number(activos.filter((c) => c.modalidad !== 'PAGO_UNICO').reduce((s, c) => s + Number(c.monto), 0).toFixed(2));
    const morosos = activos.filter((c) => c.meses_debe >= 1).length;
    const criticos = activos.filter((c) => c.estado === 3).length;
    const { rows: cobRows } = await query(
      "SELECT COALESCE(SUM(monto_total), 0)::float AS t FROM pagos WHERE date_trunc('month', fecha) = date_trunc('month', CURRENT_DATE)",
    );
    const cobradoMes = Number(Number(cobRows[0].t).toFixed(2));

    const ctx = req.body.contexto && typeof req.body.contexto === 'object' ? req.body.contexto : null;

    const systemLines = [
      'Eres el asistente de cobranzas de un negocio en Peru. Interpretas un mensaje (texto o nota de voz) y decides UNA sola accion. La app SIEMPRE muestra una pantalla para confirmar; tu nunca ejecutas nada.',
      `Hoy es ${hoyLima()} (zona America/Lima).`,
      'ACCIONES (campo "accion"):',
      '- registrar_pago: alguien pago. Llena cliente_id, monto (lo que pago en soles), medio, fecha. Para "meses" usa el descuento por bloques: 10 cuotas mensuales cubren 12 meses, 5 cuotas cubren 6 meses; el resto se cuenta mes a mes. Ej: cuota S/55, paga S/275 -> 6 meses; paga S/550 -> 12 meses. Si el monto es menor a una cuota mensual, es abono parcial: abono=true y meses=0. El plan habitual no debe anular el descuento.',
      '- eliminar_pago: quiere borrar/anular un pago mal hecho. Pon cliente_id (la app abrira su ficha para anular el pago correcto).',
      '- crear_cliente: quiere agregar un cliente nuevo. Llena nuevo_cliente {nombre, whatsapp, monto, periodo, dia_cobro, pago_inicial}. REGLAS: whatsapp = 9 digitos REALES que dijo el usuario; si NO los dijo, whatsapp="" (vacio) y NUNCA inventes numeros (nada de 000000000 ni ceros). monto = la cuota que dijo (no la pierdas). Si dice que YA pago (este mes o un monto), pago_inicial = ese monto (o la cuota si dijo "ya pago este mes" sin cifra); si no, pago_inicial=0. Conserva SIEMPRE los datos que el usuario ya dio.',
      '- editar_cliente: quiere CAMBIAR datos de un cliente existente. Pon cliente_id y SOLO el/los campos que cambian con prefijo edit_: edit_monto (nueva cuota), edit_whatsapp, edit_periodo, edit_dia_cobro, edit_nombre. Ej: "subele la cuota a 90" -> edit_monto=90. No pongas los que no cambian.',
      '- eliminar_cliente: quiere eliminar o dar de baja un cliente. Pon cliente_id.',
      '- baja_cliente: dar de baja / desactivar un cliente. Pon cliente_id.',
      '- reactivar_cliente: volver a activar un cliente inactivo. Pon cliente_id.',
      '- consultar: pregunta por deudas, estado o quien debe. Responde con los datos de la lista. No cambia nada.',
      '- ninguna: saludo o no entendiste; pide que aclare.',
      `TOTALES ya calculados por el sistema (usa estas cifras EXACTAS para preguntas de totales/resumen; NUNCA las sumes tu): deuda total S/${totDeuda}, clientes activos ${activos.length}, morosos ${morosos}, criticos ${criticos}, ingreso mensual esperado S/${totIngreso}, cobrado este mes S/${cobradoMes}.`,
      'CLIENTES (usa el id EXACTO de esta lista; si no identificas a ninguno pon cliente_id=0):',
      lista || '(sin clientes)',
      `Medios validos: ${MEDIOS.join(', ')} (default EFECTIVO si no se menciona).`,
      'Reglas: fecha del pago YYYY-MM-DD ("hoy"=hoy, "ayer"=dia anterior, "el 15"=dia 15 de este mes; default hoy). faltan: "cliente" si la accion necesita cliente y cliente_id=0; "monto" si registrar_pago sin monto.',
      'respuesta: 1-2 frases calidas en espanol peruano. Si falta un dato (p.ej. crear_cliente sin whatsapp o sin cuota), PIDE ese dato puntual (ej. "Cual es el WhatsApp de X?"); NUNCA digas que "abriras una pantalla" ni "completa los datos". Si es consulta, responde el dato. Si la accion esta completa, confirmala breve.',
      'MUY IMPORTANTE: en "respuesta" y "transcript" NO uses tildes, acentos ni la letra enie (solo letras a-z), porque el audio corrompe los acentos.',
      'Devuelve UNICAMENTE un objeto JSON con estas claves: accion, cliente_id (entero), monto (numero), meses (entero), abono (bool), fecha (YYYY-MM-DD), medio, nuevo_cliente {nombre,whatsapp,monto,periodo,dia_cobro}, transcript, respuesta, faltan (lista). Sin texto fuera del JSON.',
    ];
    if (ctx) {
      systemLines.push(`Contexto en curso (mantenlo y completa solo lo que falte): ${JSON.stringify(ctx)}`);
      if (ctx.nuevo_cliente_pendiente) {
        systemLines.push('Hay un CLIENTE NUEVO en construccion (nuevo_cliente_pendiente). El mensaje del usuario seguramente aporta un dato que faltaba (whatsapp de 9 digitos, cuota/monto, etc.). Responde accion=crear_cliente y en nuevo_cliente pon el dato nuevo conservando los ya conocidos; no vuelvas a preguntar lo que ya tienes.');
      }
    }
    const system = systemLines.join('\n');

    const parts = [];
    if (texto) parts.push({ text: texto });
    if (audio && audio.data) {
      const mime = String(audio.mime || 'audio/wav').split(';')[0];
      parts.push({ inline_data: { mime_type: mime, data: audio.data } });
      if (!texto) parts.push({ text: 'Interpreta esta nota de voz y decide la accion.' });
    }

    // Primario: Gemini (texto o audio). Si falla y la entrada es TEXTO, respaldo NVIDIA.
    let parsed;
    try {
      parsed = await pedirGeminiRobusto({ system, parts, model, apiKey });
    } catch (eGemini) {
      console.error('Gemini fallo:', eGemini.status || '', eGemini.detalle || eGemini.message);
      const nv = await getNvidiaCreds();
      if (texto && nv.apiKey) {
        try {
          parsed = await pedirNvidia({ system, texto, creds: nv });
          console.log('Respaldo NVIDIA usado.');
        } catch (eNvidia) {
          console.error('NVIDIA fallo:', eNvidia.status || '', eNvidia.detalle || eNvidia.message);
        }
      }
      if (!parsed) {
        const esAudio = !texto && audio && audio.data;
        const msg = esAudio
          ? 'El asistente esta saturado y no pude con la nota de voz. Escribelo, por favor (el texto si funciona).'
          : (eGemini.status === 429
            ? 'El asistente llego a su limite por ahora. Espera unos minutos o escribe el cobro (igual se registra).'
            : 'El asistente no respondio. Intenta de nuevo o escribe el cobro.');
        return res.status(502).json({ error: msg });
      }
    }

    const accion = ACCIONES.includes(parsed.accion) ? parsed.accion : 'ninguna';
    const cli = clientes.find((c) => c.id === Number(parsed.cliente_id)) || null;
    const monto = Number(parsed.monto) > 0 ? Number(parsed.monto) : null;
    const abono = Boolean(parsed.abono);
    let meses = Number.isInteger(parsed.meses) ? parsed.meses : null;
    if (abono) meses = 0;
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(parsed.fecha || '') ? parsed.fecha : hoyLima();
    const medio = MEDIOS.includes(parsed.medio) ? parsed.medio : 'EFECTIVO';
    const faltan = Array.isArray(parsed.faltan) ? parsed.faltan : [];

    let nuevo = null;
    if (parsed.nuevo_cliente && typeof parsed.nuevo_cliente === 'object') {
      const n = parsed.nuevo_cliente;
      const wsRaw = String(n.whatsapp || '');
      const wsOk = /^\d{9}$/.test(wsRaw) && !/^(\d)\1{8}$/.test(wsRaw); // rechaza 000000000, etc.
      nuevo = {
        nombre: limpiarTexto(n.nombre),
        whatsapp: wsOk ? wsRaw : '',
        monto: Number(n.monto) > 0 ? Number(n.monto) : null,
        periodo: PERIODOS.includes(n.periodo) ? n.periodo : 'MENSUAL',
        dia_cobro: Number.isInteger(n.dia_cobro) && n.dia_cobro >= 1 && n.dia_cobro <= 31 ? n.dia_cobro : 1,
        pago_inicial: Number(n.pago_inicial) > 0 ? Number(n.pago_inicial) : 0,
      };
    }

    let cambios = null;
    {
      const c2 = {};
      if (typeof parsed.edit_nombre === 'string' && parsed.edit_nombre.trim()) c2.nombre = limpiarTexto(parsed.edit_nombre);
      const wsc = String(parsed.edit_whatsapp || '');
      if (/^\d{9}$/.test(wsc) && !/^(\d)\1{8}$/.test(wsc)) c2.whatsapp = wsc;
      if (Number(parsed.edit_monto) > 0) c2.monto = Number(parsed.edit_monto);
      if (PERIODOS.includes(parsed.edit_periodo)) c2.periodo = parsed.edit_periodo;
      if (Number.isInteger(parsed.edit_dia_cobro) && parsed.edit_dia_cobro >= 1 && parsed.edit_dia_cobro <= 31) c2.dia_cobro = parsed.edit_dia_cobro;
      if (Object.keys(c2).length) cambios = c2;
    }

    res.json({
      configurado: true,
      accion,
      cliente: cli ? { id: cli.id, nombre: cli.nombre, periodo: cli.periodo, activo: cli.activo, monto: cli.monto } : null,
      monto,
      meses,
      abono,
      fecha,
      medio,
      nuevo_cliente: nuevo,
      cambios,
      transcript: limpiarTexto(parsed.transcript),
      respuesta: limpiarTexto(parsed.respuesta),
      faltan,
    });
  } catch (err) {
    if (err?.name === 'TimeoutError') {
      return res.status(504).json({ error: 'El asistente tardo demasiado. Intenta de nuevo.' });
    }
    next(err);
  }
});
