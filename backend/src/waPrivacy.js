import { createHmac } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

let cache;

// No dependency on jid.js: privacy checks must also run before identity lookup.
export function normalizarIdentificadorPrivado(value) {
  if (typeof value !== 'string') return '';
  const jid = value.trim().toLowerCase().replace(/:\d+(?=@)/, '');
  if (/^\d+@lid$/.test(jid)) return jid;
  const phone = jid.replace(/@(?:s\.whatsapp\.net|c\.us)$/, '').replace(/^\+/, '')
    .replace(/[\s().-]/g, '');
  return /^[1-9]\d{7,14}$/.test(phone) ? `${phone}@s.whatsapp.net` : '';
}

export function politicaPrivacidadConfigurada() {
  return process.env.WA_PRIVACY_POLICY_FILE !== undefined;
}

function cargarPolitica() {
  const path = process.env.WA_PRIVACY_POLICY_FILE;
  if (path === undefined) { cache = undefined; return null; }
  try {
    if (!path.trim()) throw new Error();
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error();
    const fileVersion = [path, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    const raw = cache?.fileVersion === fileVersion ? cache.raw : JSON.parse(readFileSync(path, 'utf8'));
    if (!raw || typeof raw.secret !== 'string' || !/^[a-f\d]{64}$/i.test(raw.secret)
        || !Array.isArray(raw.hashes) || raw.hashes.some((hash) => typeof hash !== 'string' || !/^[a-f\d]{64}$/i.test(hash))) {
      throw new Error();
    }
    let derivedVersion = '';
    if (raw.derivedHashesFile !== undefined) {
      if (typeof raw.derivedHashesFile !== 'string' || !raw.derivedHashesFile.trim()) throw new Error();
      const derivedStat = statSync(raw.derivedHashesFile);
      if (!derivedStat.isFile() || derivedStat.size > 1024 * 1024) throw new Error();
      derivedVersion = [derivedStat.dev, derivedStat.ino, derivedStat.size, derivedStat.mtimeMs, derivedStat.ctimeMs].join(':');
    }
    const version = `${fileVersion}:${derivedVersion}`;
    if (cache?.version === version) return cache.policy;
    const derived = raw.derivedHashesFile === undefined ? []
      : readFileSync(raw.derivedHashesFile, 'utf8').split(/\r?\n/).filter((line) => line !== '');
    if (derived.some((hash) => !/^[a-f\d]{64}$/i.test(hash))) throw new Error();
    // The key is 32 random bytes encoded as hex, not the 64-character text.
    const policy = { key: Buffer.from(raw.secret, 'hex'), hashes: new Set([...raw.hashes, ...derived].map((hash) => hash.toLowerCase())) };
    cache = { version, fileVersion, raw, policy };
    return policy;
  } catch {
    // Never fall back to an old permissive cache, log the path/key, or disclose
    // policy contents. A configured missing/malformed file excludes all intake.
    cache = undefined;
    return false;
  }
}

export function esChatExcluido(...identifiers) {
  const policy = cargarPolitica();
  if (policy === false) throw Object.assign(new Error('Politica de privacidad no disponible.'), {
    code: 'WA_PRIVACY_POLICY_INVALID', status: 503,
  });
  if (!policy) return false;
  return identifiers.some((value) => {
    const jid = normalizarIdentificadorPrivado(value);
    return jid && policy.hashes.has(createHmac('sha256', policy.key).update(jid, 'utf8').digest('hex'));
  });
}
