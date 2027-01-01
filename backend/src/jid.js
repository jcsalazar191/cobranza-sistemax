import { query } from './db.js';
import { mensajesConAliasLid } from './evolution.js';
import { crearConsultaLid } from './lidEvidence.js';
import { esChatExcluido, politicaPrivacidadConfigurada } from './waPrivacy.js';

const consultarLid = crearConsultaLid({ leer: mensajesConAliasLid });

export function normalizarJid(jid) {
  return String(jid || '').trim().toLowerCase().replace(/:\d+(?=@)/, '');
}

export function aliasLID(jid, alternativo) {
  return [jid, alternativo].map(normalizarJid).find((s) => /^\d+@lid$/.test(s)) || null;
}

export function jidToPhone(jid) {
  const s = normalizarJid(jid);
  if (!/^(?:\+?\d+)(?:@(?:s\.whatsapp\.net|c\.us))?$/.test(s)) return '';
  const num = s.split('@')[0].replace(/^\+/, '');
  if (num.startsWith('670400') || !/^[1-9]\d{7,14}$/.test(num)) return '';
  return num;
}

// No UPDATE before INSERT: persist the alias with the lead, in its transaction.
// Database failures must reach the durable retry queue.
export async function resolverTelefono(jid, jidAlt) {
  if (esChatExcluido(jid, jidAlt)) throw new Error('chat_excluido');
  const directo = jidToPhone(jid);
  const alt = jidToPhone(jidAlt);
  if (directo && alt && directo !== alt) throw new Error('identidad_conflictiva');
  const lid = aliasLID(jid, jidAlt);
  if (politicaPrivacidadConfigurada()) {
    const { rows } = await query('SELECT telefono, lid FROM leads WHERE telefono = $1 OR telefono = $2 OR lid = $3',
      [directo || null, alt || null, lid]);
    if (esChatExcluido(jid, jidAlt, ...rows.flatMap((row) => [row.telefono, row.lid]))) throw new Error('chat_excluido');
  }
  let conocido = '';
  if (lid) {
    const { rows } = await query('SELECT telefono FROM leads WHERE lid = $1', [lid]);
    conocido = rows[0]?.telefono || '';
  }
  const telefono = directo || alt;
  if (conocido && telefono && conocido !== telefono) throw new Error('identidad_conflictiva');
  // Missing aliases stay pending unless Evolution supplies an explicit pair.
  // guardarLead/guardarMensaje persist the alias in their identity transaction.
  const resuelto = telefono || conocido || (lid ? await consultarLid(lid) : '');
  if (esChatExcluido(jid, jidAlt, resuelto)) throw new Error('chat_excluido');
  return resuelto;
}
