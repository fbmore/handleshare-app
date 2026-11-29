// ---------------------------------------------------------------------------
// Encrypted replies, format "hsr1". The card page encrypts a visitor's
// details in their browser, once per recipient key the card lists; the
// Worker only ever holds the envelopes. The app decrypts with CryptoKit:
//
//   P256.KeyAgreement.PrivateKey.sharedSecretFromKeyAgreement(with: epk)
//     .hkdfDerivedSymmetricKey(using: SHA256.self, salt: epkRaw,
//                              sharedInfo: info, outputByteCount: 32)
//   AES.GCM.open(SealedBox(combined: iv + ct), using: key, authenticating: aad)
//
// with info = aad = UTF-8 "hsr1|<cardId>|<kid>". One ephemeral key pair per
// envelope; epk is the 65-byte uncompressed point; ct is ciphertext||tag.
//
// One file, two homes, kept byte-identical (a test checks):
//   handleshare-views/reply-crypto.js  (node tests, test vector)
//   handleshare-app/reply-crypto.js    (served on handleshare.me, imported
//                                       by view.html)
// Plain ES module, WebCrypto only: modern browsers and Node 20+.
// ---------------------------------------------------------------------------

const subtle = () => globalThis.crypto.subtle;
const utf8 = (s) => new TextEncoder().encode(s);

/** base64url, no padding. */
export function b64url(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64url(s) {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '==='.slice((t.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
/** Standard base64 with padding (file data inside the plaintext). */
export function b64std(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}

export const B64URL = /^[A-Za-z0-9_-]+$/;
/** A key id: 16 bytes, base64url. */
export const KID = /^[A-Za-z0-9_-]{22}$/;

export function infoFor(cardId, kid) { return utf8(`hsr1|${cardId}|${kid}`); }

/**
 * The card's public reply keys, as /card returns them (JSON string or
 * object). Only well-formed P-256 keys survive, at most two; null when there
 * are none (the page then shows no reply UI).
 */
export function parseReplyKeys(value) {
  let o = value;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch { return null; } }
  if (!o || o.v !== 1 || !Array.isArray(o.keys)) return null;
  const keys = o.keys.filter((k) => k && KID.test(k.kid || '') &&
    typeof k.x === 'string' && typeof k.y === 'string' && fromB64urlSafe(k.x) === 32 && fromB64urlSafe(k.y) === 32 &&
    (k.role === 'owner' || k.role === 'team')).slice(0, 2);
  return keys.some((k) => k.role === 'owner') ? keys : null;
}
function fromB64urlSafe(s) { try { return B64URL.test(s) ? fromB64url(s).length : -1; } catch { return -1; } }

async function aesKeyFor(sharedBits, epkRaw, info) {
  const ikm = await subtle().importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epkRaw, info }, ikm,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/**
 * One envelope for one recipient key {kid, x, y}. `bytes` is the UTF-8
 * plaintext. `ephemeral` (a CryptoKeyPair) and `iv` are for the fixed test
 * vector only; leave them out.
 */
export async function encryptFor(cardId, key, bytes, { ephemeral, iv } = {}) {
  const recipient = await subtle().importKey('jwk', { kty: 'EC', crv: 'P-256', x: key.x, y: key.y, ext: true },
    { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const eph = ephemeral || await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const epkRaw = new Uint8Array(await subtle().exportKey('raw', eph.publicKey));
  const shared = await subtle().deriveBits({ name: 'ECDH', public: recipient }, eph.privateKey, 256);
  const info = infoFor(cardId, key.kid);
  const aes = await aesKeyFor(shared, epkRaw, info);
  const nonce = iv || globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv: nonce, additionalData: info, tagLength: 128 }, aes, bytes);
  return { v: 1, kid: key.kid, epk: b64url(epkRaw), iv: b64url(nonce), ct: b64url(ct) };
}

/** Drops empty strings and empty lists, so the plaintext carries only what was filled in. */
export function compactPlaintext(p) {
  const out = { v: 1 };
  for (const [k, v] of Object.entries(p || {})) {
    if (k === 'v') continue;
    if (v == null) continue;
    if (typeof v === 'string' && !v.trim()) continue;
    if (Array.isArray(v) && !v.length) continue;
    out[k] = typeof v === 'string' ? v.trim() : v;
  }
  if (!out.sentAt) out.sentAt = Date.now();
  return out;
}

/** Every envelope a reply needs: one per key, each with its own ephemeral key. */
export async function encryptReply(cardId, keys, plaintext) {
  const bytes = utf8(JSON.stringify(compactPlaintext(plaintext)));
  const out = [];
  for (const k of keys) out.push(await encryptFor(cardId, k, bytes));
  return out;
}

/**
 * The recipient's side, for tests (the app does this in Swift). `priv` is
 * {d, x, y} base64url. Returns the plaintext bytes; throws if anything was
 * changed in transit.
 */
export async function decryptEnvelope(cardId, envelope, priv) {
  const mine = await subtle().importKey('jwk', { kty: 'EC', crv: 'P-256', d: priv.d, x: priv.x, y: priv.y, ext: true },
    { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const epkRaw = fromB64url(envelope.epk);
  const epk = await subtle().importKey('raw', epkRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await subtle().deriveBits({ name: 'ECDH', public: epk }, mine, 256);
  const info = infoFor(cardId, envelope.kid);
  const aes = await aesKeyFor(shared, epkRaw, info);
  return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: fromB64url(envelope.iv), additionalData: info, tagLength: 128 },
    aes, fromB64url(envelope.ct)));
}
