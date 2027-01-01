const errorCursor = () => Object.assign(new Error('Cursor de conversación inválido.'), { status: 400 });
const fechaValida = (value) => {
  if (typeof value !== 'string' || !value.trim() || !Number.isFinite(Date.parse(value))) throw errorCursor();
  const date = new Date(value);
  if (date.getUTCFullYear() < 2000 || date.getTime() > Date.now() + 86400000) throw errorCursor();
  return date.toISOString();
};

// Recent local data is never blocked by provider history. Remote history is
// read in bounded batches only when requested, without persisting chat content.
export async function leerPaginaConversacion({ lead, params = {}, ejecutar, leerRemoto, normalizarRemoto }) {
  const limit = params.limit === undefined ? 50 : Number(params.limit);
  if (!Number.isSafeInteger(limit) || limit < 1) throw errorCursor();
  const size = Math.min(limit, 100);
  if (params.source && params.source !== 'provider') throw errorCursor();
  const remota = async (untilValue, pageValue) => {
    const until = fechaValida(untilValue);
    const page = Number(pageValue ?? 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw errorCursor();
    const jids = [...new Set([lead.lid, lead.telefono ? `${lead.telefono}@s.whatsapp.net` : null].filter(Boolean))];
    // Fixed provider page size keeps cursors stable if the caller changes limit.
    const results = await Promise.all(jids.map(jid => leerRemoto(jid, { page, limit: 25, until })));
    const vistos = new Set();
    const messages = results.flatMap(r => r.records).map(normalizarRemoto).filter(m => {
      if (!m || !m.wa_id || !m.fecha || vistos.has(m.wa_id)) return false;
      vistos.add(m.wa_id); return true;
    }).sort((a, b) => Date.parse(a.fecha) - Date.parse(b.fecha) || String(a.wa_id).localeCompare(String(b.wa_id)));
    const hasMore = results.some(r => r.hasMore);
    return { messages, hasMore, nextBefore: hasMore ? { source: 'provider', page: page + 1, until } : null };
  };
  if (params.source === 'provider') return remota(params.until, params.page);
  if (params.page !== undefined || params.until !== undefined) throw errorCursor();
  const hasFecha = params.before_fecha !== undefined;
  const hasId = params.before_id !== undefined;
  if (hasFecha !== hasId) throw errorCursor();
  const values = [lead.id];
  let cursor = '';
  if (hasFecha) {
    const fecha = fechaValida(params.before_fecha);
    const id = Number(params.before_id);
    if (!/^\d+$/.test(String(params.before_id)) || !Number.isSafeInteger(id) || id < 1) throw errorCursor();
    values.push(fecha, id);
    cursor = 'AND (fecha < $2 OR (fecha = $2 AND id < $3))';
  }
  values.push(size + 1);
  const { rows } = await ejecutar(`SELECT id, wa_id, direccion, cuerpo, fecha, tipo, media_archivo,
    media_mime, media_nombre, media_texto FROM lead_mensajes
    WHERE lead_id=$1 ${cursor} ORDER BY fecha DESC, id DESC LIMIT $${values.length}`, values);
  const messages = rows.slice(0, size).reverse();
  const oldest = messages[0];
  if (!oldest) {
    const until = hasFecha ? params.before_fecha : new Date().toISOString();
    return remota(until, 1);
  }
  if (rows.length > size) {
    return { messages, hasMore: true, nextBefore: { fecha: new Date(oldest.fecha).toISOString(), id: oldest.id } };
  }
  // An extra upward request can discover provider-only older messages. It does
  // not fetch any provider history while opening a locally available chat.
  return { messages, hasMore: true, nextBefore: { source: 'provider', page: 1, until: new Date(oldest.fecha).toISOString() } };
}
