// @ts-check
// SCRAM-SHA-256 (RFC 5802 / RFC 7677) primitives on Web Crypto only, so the API (Node 24) and the browser share
// one implementation. No Buffer, no node: imports. Binary values travel as base64 strings.

const encoder = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;

/**
 * @param {Uint8Array} bytes
 * @returns {string} Base64.
 */
export function toBase64(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * @param {string} text Base64.
 * @returns {Uint8Array}
 * @throws {Error} When the text is not valid base64.
 */
export function fromBase64(text) {
  const binary = atob(text);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/**
 * Random bytes from the platform's secure generator.
 * @param {number} length
 * @returns {Uint8Array}
 */
export function randomBytes(length) {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/**
 * A random nonce: printable, with no comma (RFC 5802 forbids commas in nonces).
 * @param {number} [bytes] Entropy in bytes. Default 18.
 * @returns {string}
 */
export function randomNonce(bytes = 18) {
  return toBase64(randomBytes(bytes));
}

/**
 * Compare two byte arrays without stopping at the first difference.
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @returns {boolean}
 */
export function timingSafeEqual(a, b) {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/**
 * HMAC-SHA-256.
 * @param {Uint8Array | string} key
 * @param {Uint8Array | string} data
 * @returns {Promise<Uint8Array>}
 */
export async function hmac(key, data) {
  const keyBytes = typeof key === 'string' ? encoder.encode(key) : key;
  const dataBytes = typeof data === 'string' ? encoder.encode(data) : data;
  const k = await subtle().importKey(
    'raw',
    /** @type {BufferSource} */ (keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await subtle().sign('HMAC', k, /** @type {BufferSource} */ (dataBytes)));
}

/**
 * SHA-256.
 * @param {Uint8Array} data
 * @returns {Promise<Uint8Array>}
 */
export async function sha256(data) {
  return new Uint8Array(await subtle().digest('SHA-256', /** @type {BufferSource} */ (data)));
}

/**
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @returns {Uint8Array} a XOR b (same length).
 */
function xor(a, b) {
  return Uint8Array.from(a, (v, i) => v ^ b[i]);
}

/**
 * SaltedPassword = PBKDF2-HMAC-SHA256(NFKC(password), salt, iterations), 32 bytes.
 * @param {string} password
 * @param {Uint8Array} salt
 * @param {number} iterations
 * @returns {Promise<Uint8Array>}
 */
export async function saltedPassword(password, salt, iterations) {
  const key = await subtle().importKey(
    'raw',
    encoder.encode(password.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await subtle().deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: /** @type {BufferSource} */ (salt), iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

/** @param {Uint8Array} salted @returns {Promise<Uint8Array>} ClientKey = HMAC(SaltedPassword, "Client Key"). */
export const clientKey = (salted) => hmac(salted, 'Client Key');
/** @param {Uint8Array} key ClientKey. @returns {Promise<Uint8Array>} StoredKey = SHA-256(ClientKey). */
export const storedKey = (key) => sha256(key);
/** @param {Uint8Array} salted @returns {Promise<Uint8Array>} ServerKey = HMAC(SaltedPassword, "Server Key"). */
export const serverKey = (salted) => hmac(salted, 'Server Key');

/**
 * What the server stores for a user. The password and SaltedPassword are never stored.
 * @typedef {object} Credentials
 * @property {string} salt Base64.
 * @property {number} iterations
 * @property {string} storedKey Base64.
 * @property {string} serverKey Base64.
 */

/**
 * Derive the stored credentials for a password.
 * @param {string} password
 * @param {Uint8Array | string} salt Bytes, or base64 text.
 * @param {number} iterations
 * @returns {Promise<Credentials>}
 */
export async function deriveCredentials(password, salt, iterations) {
  const saltBytes = typeof salt === 'string' ? fromBase64(salt) : salt;
  const salted = await saltedPassword(password, saltBytes, iterations);
  return {
    salt: toBase64(saltBytes),
    iterations,
    storedKey: toBase64(await storedKey(await clientKey(salted))),
    serverKey: toBase64(await serverKey(salted)),
  };
}

/**
 * SASLprep-lite escaping of a user name (RFC 5802): "=" becomes "=3D" and "," becomes "=2C".
 * @param {string} name
 * @returns {string}
 */
function saslName(name) {
  return name.replace(/=/g, '=3D').replace(/,/g, '=2C');
}

/**
 * client-first-message-bare: `n=<email>,r=<clientNonce>`.
 * @param {string} email
 * @param {string} clientNonce
 * @returns {string}
 */
export function clientFirstBare(email, clientNonce) {
  return `n=${saslName(email)},r=${clientNonce}`;
}

/**
 * server-first-message: `r=<combinedNonce>,s=<salt>,i=<iterations>`.
 * @param {{ nonce: string, salt: string, iterations: number }} parts
 * @returns {string}
 */
export function buildServerFirst({ nonce, salt, iterations }) {
  return `r=${nonce},s=${salt},i=${iterations}`;
}

/**
 * Parse a server-first-message.
 * @param {string} message
 * @returns {{ nonce: string, salt: string, iterations: number }}
 * @throws {Error} When the message is malformed.
 */
export function parseServerFirst(message) {
  const m = /^r=([^,]+),s=([^,]+),i=(\d+)$/.exec(message);
  if (!m) throw new Error('Malformed server-first message');
  return { nonce: m[1], salt: m[2], iterations: Number(m[3]) };
}

/**
 * client-final-message-without-proof: `c=biws,r=<combinedNonce>` ("biws" is base64 of the GS2 header "n,,").
 * @param {string} combinedNonce
 * @returns {string}
 */
export function buildClientFinalWithoutProof(combinedNonce) {
  return `c=biws,r=${combinedNonce}`;
}

/**
 * AuthMessage = client-first-message-bare + "," + server-first-message + "," + client-final-message-without-proof.
 * @param {string} firstBare
 * @param {string} serverFirst
 * @param {string} finalWithoutProof
 * @returns {string}
 */
export function buildAuthMessage(firstBare, serverFirst, finalWithoutProof) {
  return `${firstBare},${serverFirst},${finalWithoutProof}`;
}

/**
 * Client step 2: from the password and the server's first message, produce the proof and the signature to expect.
 * @param {object} args
 * @param {string} args.password
 * @param {string} args.clientFirstBare The bare first message the client sent.
 * @param {string} args.serverFirst The server's first message, as received.
 * @returns {Promise<{ clientFinalWithoutProof: string, clientProof: string, expectedServerSignature: string }>}
 * @throws {Error} When serverFirst is malformed.
 */
export async function buildClientFinal({ password, clientFirstBare: firstBare, serverFirst }) {
  const { nonce, salt, iterations } = parseServerFirst(serverFirst);
  const clientFinalWithoutProof = buildClientFinalWithoutProof(nonce);
  const authMessage = buildAuthMessage(firstBare, serverFirst, clientFinalWithoutProof);
  const salted = await saltedPassword(password, fromBase64(salt), iterations);
  const key = await clientKey(salted);
  const signature = await hmac(await storedKey(key), authMessage);
  return {
    clientFinalWithoutProof,
    clientProof: toBase64(xor(key, signature)),
    expectedServerSignature: toBase64(await hmac(await serverKey(salted), authMessage)),
  };
}

/**
 * Client mutual-authentication check: the server's signature must match what the client computed.
 * @param {string} expected Base64, from buildClientFinal.
 * @param {string} received Base64, from the server.
 * @returns {boolean}
 */
export function verifyServerSignature(expected, received) {
  try {
    return timingSafeEqual(fromBase64(expected), fromBase64(received));
  } catch {
    return false;
  }
}

/**
 * Server check of a client proof: ClientKey = proof XOR HMAC(StoredKey, AuthMessage); valid when SHA-256(ClientKey)
 * equals StoredKey (compared in constant time). Never throws for bad input; it returns false.
 * @param {object} args
 * @param {string} args.storedKey Base64.
 * @param {string} args.authMessage
 * @param {string} args.clientProof Base64.
 * @returns {Promise<boolean>}
 */
export async function verifyClientProof({ storedKey: storedKeyB64, authMessage, clientProof }) {
  try {
    const stored = fromBase64(storedKeyB64);
    const proof = fromBase64(clientProof);
    const signature = await hmac(stored, authMessage);
    if (proof.length !== signature.length) {
      await sha256(signature); // keep the work similar for a wrong-length proof
      return false;
    }
    return timingSafeEqual(await sha256(xor(proof, signature)), stored);
  } catch {
    return false;
  }
}

/**
 * ServerSignature = HMAC(ServerKey, AuthMessage), base64.
 * @param {string} serverKeyB64 Base64.
 * @param {string} authMessage
 * @returns {Promise<string>}
 */
export async function serverSignature(serverKeyB64, authMessage) {
  return toBase64(await hmac(fromBase64(serverKeyB64), authMessage));
}
