// One normalizer for live intake and history; provider credentials stay outside.
export function contenidoMensaje(evento = {}) {
  let m = evento.message || {};
  for (let i=0;i<6;i++) {
    const nested = m.ephemeralMessage?.message || m.viewOnceMessage?.message
      || m.viewOnceMessageV2?.message || m.documentWithCaptionMessage?.message || m.editedMessage?.message;
    if (!nested) break;
    m = nested;
  }
  const text = m.conversation ?? m.extendedTextMessage?.text;
  if (typeof text === 'string' && text.trim()) return { cuerpo:text.trim().slice(0,65536),tipo:'texto',media:false,mediaNombre:null };
  for (const [key,tipo,label] of [['imageMessage','imagen','Foto'],['documentMessage','archivo','Documento'],['audioMessage','audio','Nota de voz'],['videoMessage','video','Video']]) {
    if (!m[key]) continue;
    const file = typeof m[key].fileName==='string' ? m[key].fileName.slice(0,250) : null;
    const caption = typeof m[key].caption==='string' ? m[key].caption.slice(0,65536) : null;
    return { cuerpo:[label,file,caption].filter(Boolean).join(' — '),tipo,media:true,mediaNombre:file };
  }
  const call = m.callLogMessage || m.callMessage;
  if (call || evento.messageType==='call') return {cuerpo:`Llamada ${evento.key?.fromMe?'saliente':'entrante'}`,tipo:'llamada',media:false,mediaNombre:null};
  if (m.contactMessage) return {cuerpo:`Contacto compartido${m.contactMessage.displayName ? ': '+String(m.contactMessage.displayName).slice(0,200):''}`,tipo:'contacto',media:false,mediaNombre:null};
  if (m.locationMessage) return {cuerpo:`Ubicacion${m.locationMessage.name ? ': '+String(m.locationMessage.name).slice(0,500):''}`,tipo:'ubicacion',media:false,mediaNombre:null};
  if (m.stickerMessage) return {cuerpo:'[Sticker]',tipo:'sticker',media:false,mediaNombre:null};
  return {cuerpo:'[Mensaje no compatible: revisar en WhatsApp]',tipo:'no_soportado',media:false,mediaNombre:null};
}
