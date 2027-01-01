// Attribution is user-editable message evidence, never certified acquisition.
const FUENTES = new Set(['Google', 'Bing', 'ChatGPT', 'Gemini', 'Perplexity', 'Claude', 'Copilot', 'Google Ads', 'Anuncio (CPC/PPC)']);
const RUTA = /^\/(?:precios|software-para-farmacias|sistema-para-boticas|facturacion-electronica-farmacias|control-inventario-farmacia|plantilla-control-vencimientos-farmacia|pos-farmacia|politica-de-privacidad|respaldo-google-drive|consultar-comprobante|software-farmacia-[a-z-]+|sysfarma-vs-[a-z0-9-]+|alternativas?-?[a-z0-9-]*|blog(?:\/[a-z0-9-]+)?|equipos-para-farmacia(?:\/(?:kit\/)?[a-z0-9-]+)?)?$/;

export function rutaPublica(value) {
  return typeof value === 'string' && value.length <= 180 && RUTA.test(value) ? value : null;
}

export function parsearAtribucion(cuerpo) {
  if (typeof cuerpo !== 'string') return null;
  const lines = cuerpo.trimEnd().split(/\r?\n/);
  const start = lines.findLastIndex(line => line.startsWith('Origen: '));
  if (start < 0 || lines.length - start > 4) return null;
  const values = {};
  for (const line of lines.slice(start)) {
    const match = /^(Origen|Entrada|Fuente|Anuncio previo): (.+)$/.exec(line);
    if (!match || Object.hasOwn(values, match[1])) return null;
    values[match[1]] = match[2].trim();
  }
  const origen = rutaPublica(values.Origen);
  if (!origen) return null;
  if (values.Entrada && !rutaPublica(values.Entrada)) return null;
  if (values.Fuente && !FUENTES.has(values.Fuente)) return null;
  if (values['Anuncio previo'] && values['Anuncio previo'].normalize('NFD').replace(/[\u0300-\u036f]/g, '') !== 'ultimos 30 dias') return null;
  return {
    pagina_origen: origen,
    pagina_entrada: values.Entrada || origen,
    fuente: values.Fuente || null,
    anuncio_previo: Boolean(values['Anuncio previo']),
  };
}

export async function guardarAtribucion(client, { leadId, mensajeId, cuerpo, fecha }) {
  const datos = parsearAtribucion(cuerpo);
  if (!datos) return null;
  const eventDate = new Date(fecha || Date.now());
  if (!Number.isFinite(eventDate.getTime())) throw new RangeError('Fecha de atribucion invalida.');
  const args = [leadId, mensajeId, datos.fuente, datos.pagina_entrada, datos.pagina_origen, datos.anuncio_previo, eventDate];
  const inserted = await client.query(
    `INSERT INTO lead_atribuciones (lead_id, mensaje_id, fuente, pagina_entrada, pagina_origen, anuncio_previo, fecha, tipo)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'mensaje') ON CONFLICT (mensaje_id) DO NOTHING RETURNING id`, args,
  );
  if (!inserted.rows.length) return datos;
  // First evidence is retained. Later conversations remain in the event ledger.
  // A reviewed manual correction must never be overwritten by an old delivery.
  await client.query(
    `UPDATE leads SET fuente=$3, pagina_entrada=$4, pagina_origen=$5, anuncio_previo=$6,
       atribucion_fecha=$7, atribucion_mensaje_id=$2, atribucion_tipo='mensaje'
     WHERE id=$1 AND atribucion_tipo IS DISTINCT FROM 'manual'
       AND (atribucion_fecha IS NULL OR $7 < atribucion_fecha)`, args,
  );
  return datos;
}

export function validarAtribucionManual(datos = {}) {
  const fuente = datos.fuente === '' || datos.fuente == null ? null : datos.fuente;
  const entrada = datos.pagina_entrada === '' || datos.pagina_entrada == null ? null : rutaPublica(datos.pagina_entrada);
  const origen = datos.pagina_origen === '' || datos.pagina_origen == null ? null : rutaPublica(datos.pagina_origen);
  if ((fuente && !FUENTES.has(fuente)) || (datos.pagina_entrada && !entrada) || (datos.pagina_origen && !origen)
      || (datos.anuncio_previo !== undefined && typeof datos.anuncio_previo !== 'boolean')) {
    const error = new Error('Fuente o pagina de atribucion invalida.'); error.status = 400; throw error;
  }
  return { fuente, pagina_entrada: entrada, pagina_origen: origen, anuncio_previo: datos.anuncio_previo === true };
}

export async function corregirAtribucion(client, { leadId, datos, actor }) {
  const d = validarAtribucionManual(datos);
  const args = [leadId, d.fuente, d.pagina_entrada, d.pagina_origen, d.anuncio_previo, String(actor || 'usuario').slice(0, 200)];
  const { rows } = await client.query(
    `UPDATE leads SET fuente=$2,pagina_entrada=$3,pagina_origen=$4,anuncio_previo=$5,
       atribucion_tipo='manual',atribucion_fecha=clock_timestamp(),atribucion_mensaje_id=NULL
     WHERE id=$1 RETURNING id`, args.slice(0, 5),
  );
  if (!rows.length) return null;
  await client.query(
    `INSERT INTO lead_atribuciones(lead_id,fuente,pagina_entrada,pagina_origen,anuncio_previo,tipo,actor)
     VALUES($1,$2,$3,$4,$5,'manual',$6)`, args,
  );
  return d;
}
