# @poc/scram

SCRAM-SHA-256 (RFC 5802 / RFC 7677) primitives on Web Crypto only (`globalThis.crypto.subtle`), shared by the API (Node 24) and the web app. No `Buffer`, no `node:` imports. Binary values are base64 strings.

## Public API

- Credentials: `saltedPassword`, `clientKey`, `storedKey`, `serverKey`, `deriveCredentials(password, salt, iterations)` returning `{ salt, iterations, storedKey, serverKey }` (what the server stores; the password and SaltedPassword never are).
- Messages: `clientFirstBare(email, nonce)`, `buildServerFirst`, `parseServerFirst`, `buildClientFinalWithoutProof`, `buildAuthMessage`.
- Client: `buildClientFinal({ password, clientFirstBare, serverFirst })` returns the proof and the server signature to expect; `verifyServerSignature(expected, received)` must pass before the token is trusted.
- Server: `verifyClientProof({ storedKey, authMessage, clientProof })` (constant time, returns false on bad input) and `serverSignature(serverKey, authMessage)`.
- Helpers: `randomNonce`, `randomBytes`, `toBase64`, `fromBase64`, `timingSafeEqual`, `hmac`, `sha256`.

The message layout carried over JSON is in `docs/auth.md`.

## Test

`npm run test:scram`. It includes the RFC 7677 section 3 example (user `user`, password `pencil`, 4096 iterations), reproduced exactly.
