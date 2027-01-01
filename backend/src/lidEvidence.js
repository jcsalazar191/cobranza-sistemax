const normalizar = (s) => String(s || '').trim().toLowerCase().replace(/:\d+(?=@)/, '');
const esTelefono = (s) => /^[1-9]\d{7,14}@s\.whatsapp\.net$/.test(s) && !s.startsWith('670400');

// Only explicit pairs supplied by the same provider instance are evidence.
// Names, message bodies and the numeric part of a LID never identify a phone.
export function telefonoDeEvidencia(lid, mensajes) {
  if (!/^\d+@lid$/.test(lid)) return '';
  const candidatos = new Set();
  for (const mensaje of mensajes || []) {
    const jid = normalizar(mensaje?.key?.remoteJid);
    const alt = normalizar(mensaje?.key?.remoteJidAlt);
    if (jid === lid && esTelefono(alt)) candidatos.add(alt.split('@')[0]);
    if (alt === lid && esTelefono(jid)) candidatos.add(jid.split('@')[0]);
  }
  if (candidatos.size > 1) throw new Error('identidad_conflictiva');
  return [...candidatos][0] || '';
}

// Bound retries and concurrent reads during history recovery. Cache no bodies.
export function crearConsultaLid({ leer, ahora = Date.now, maxCache = 500, concurrencia = 3 }) {
  const cache = new Map();
  const pendientes = new Map();
  let activas = 0;
  return async (lid) => {
    if (!/^\d+@lid$/.test(lid)) return '';
    const previa = cache.get(lid);
    if (previa && previa.hasta > ahora()) {
      if (previa.conflicto) throw new Error('identidad_conflictiva');
      return previa.telefono;
    }
    if (pendientes.has(lid)) return pendientes.get(lid);
    if (activas >= concurrencia) return '';
    activas += 1;
    const consulta = (async () => {
      try {
        const telefono = telefonoDeEvidencia(lid, await Promise.resolve().then(() => leer(lid)));
        cache.delete(lid);
        cache.set(lid, { telefono, hasta: ahora() + (telefono ? 60000 : 15000) });
        return telefono;
      } catch (e) {
        const conflicto = e.message === 'identidad_conflictiva';
        cache.set(lid, { telefono: '', conflicto, hasta: ahora() + 15000 });
        if (conflicto) throw new Error('identidad_conflictiva');
        return ''; // Durable inbox retains it; never invent an identity on failure.
      } finally {
        activas -= 1;
        pendientes.delete(lid);
        while (cache.size > maxCache) cache.delete(cache.keys().next().value);
      }
    })();
    pendientes.set(lid, consulta);
    return consulta;
  };
}
