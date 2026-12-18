// Security primitives: role-based access control, tamper-evident audit chain,
// passphrase encryption for exports (WebCrypto: PBKDF2-SHA256 + AES-256-GCM).
// IMPORTANT LIMITATION (documented in docs/05_SECURITY.md): in a browser-only
// deployment RBAC is enforced in the client and is therefore a workflow control,
// not a security boundary. A server-side policy point is required for multi-user
// enforcement (designed in docs/03_ARCHITECTURE.md §Sync).

export const ROLES = ['technician', 'engineer', 'reviewer', 'admin'];

const BASE = {
  technician: ['scan.capture', 'scan.import', 'scan.annotate', 'measure.create', 'inspection.create', 'observation.create', 'report.view', 'daily.create', 'daily.submit'],
  engineer: ['asset.edit', 'suggestion.decide', 'scan.analyze', 'comparison.run', 'inspection.submit', 'criteria.edit', 'export.data', 'units.confirm', 'hierarchy.edit', 'schedule.edit', 'cost.view', 'cost.edit', 'daily.approve', 'payment.prepare'],
  reviewer: ['inspection.review', 'payment.certify'],
  admin: ['users.manage', 'ai.external.configure', 'backup.restore', 'data.delete', 'audit.verify'],
};

export const PERMISSIONS = (() => {
  const out = {};
  let acc = [];
  for (const r of ROLES) { acc = [...acc, ...BASE[r]]; out[r] = new Set(acc); }
  return out;
})();

export function can(user, permission) {
  return !!(user && PERMISSIONS[user.role] && PERMISSIONS[user.role].has(permission));
}

export function assertCan(user, permission) {
  if (!can(user, permission)) {
    const e = new Error(`Permission denied: ${user?.role || 'anonymous'} cannot ${permission}`);
    e.code = 'EPERM';
    throw e;
  }
}

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('WebCrypto unavailable (requires HTTPS or localhost)');
  return s;
};
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Canonical JSON: sorted keys, so hashes are stable across engines. */
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

export async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return hex(await subtle().digest('SHA-256', bytes));
}

/** Create the next audit entry; each entry commits to its predecessor's hash.
 * `chain` may be the full chain or just [tail]. */
export async function appendAudit(chain, { actor, role, action, entity, details = {}, at = new Date().toISOString() }) {
  const last = chain.length ? chain[chain.length - 1] : null;
  const prev = last ? last.hash : 'GENESIS';
  const entry = { seq: (last?.seq || 0) + 1, at, actor, role, action, entity, details, prev };
  entry.hash = await sha256Hex(canonical(entry));
  return entry;
}

/** Verify the full chain. Returns { ok, brokenAt } (1-based seq of first bad entry). */
export async function verifyAudit(chain) {
  let prev = 'GENESIS';
  for (const e of chain) {
    const { hash, ...rest } = e;
    if (rest.prev !== prev) return { ok: false, brokenAt: e.seq, reason: 'link' };
    if ((await sha256Hex(canonical(rest))) !== hash) return { ok: false, brokenAt: e.seq, reason: 'hash' };
    prev = hash;
  }
  return { ok: true, brokenAt: null, entries: chain.length };
}

const MAGIC = new TextEncoder().encode('RTENC1');
export const KDF_ITERATIONS = 310000; // OWASP 2023 guidance for PBKDF2-HMAC-SHA256

async function deriveKey(passphrase, salt, iterations) {
  const base = await subtle().importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Encrypt bytes -> RTENC1 | iterations(u32) | salt(16) | iv(12) | ciphertext+tag */
export async function encryptBytes(passphrase, plain, { iterations = KDF_ITERATIONS } = {}) {
  if (!passphrase || passphrase.length < 10) throw new Error('Passphrase must be at least 10 characters');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, iterations);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, plain));
  const out = new Uint8Array(MAGIC.length + 4 + 16 + 12 + ct.length);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(MAGIC.length, iterations, true);
  out.set(salt, MAGIC.length + 4); out.set(iv, MAGIC.length + 20); out.set(ct, MAGIC.length + 32);
  return out;
}

export function isEncrypted(bytes) {
  return bytes.length > MAGIC.length && MAGIC.every((b, i) => bytes[i] === b);
}

export async function decryptBytes(passphrase, data) {
  if (!isEncrypted(data)) throw new Error('Not an RTENC1 encrypted file');
  const iterations = new DataView(data.buffer, data.byteOffset).getUint32(MAGIC.length, true);
  const salt = data.slice(MAGIC.length + 4, MAGIC.length + 20);
  const iv = data.slice(MAGIC.length + 20, MAGIC.length + 32);
  const key = await deriveKey(passphrase, salt, iterations);
  try {
    return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv }, key, data.slice(MAGIC.length + 32)));
  } catch {
    throw new Error('Decryption failed: wrong passphrase or corrupted file');
  }
}
