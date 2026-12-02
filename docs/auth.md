# Authentication

Users sign in with an email and password using SCRAM-SHA-256 (RFC 5802 / RFC 7677) carried over JSON. The password never travels during login, and the server stores only derived keys. The primitives are in `packages/scram` (Web Crypto only), shared by the API and the web app. Use HTTPS outside localhost. There is no channel binding (GS2 header `n,,`, which is `biws` in base64).

## Stored credentials

`users.scram` is `{ salt, iterations, storedKey, serverKey }`, all base64 except `iterations`:

```
SaltedPassword = PBKDF2-HMAC-SHA256(NFKC(password), salt, iterations)
ClientKey      = HMAC(SaltedPassword, "Client Key")
StoredKey      = SHA256(ClientKey)
ServerKey      = HMAC(SaltedPassword, "Server Key")
```

The salt is 16 random bytes and `iterations` is `SCRAM_ITERATIONS` (600000 by default). The password and SaltedPassword are never stored.

## Registration

`POST /api/auth/register { email, password, name }` returns 201 with the public user (no credentials). The password must be at least 12 characters and is sent once over TLS; the server derives and stores the credentials. The email is trimmed and lowercased. A duplicate email is 409. New users get `roles: ["customer"]`.

## Login

The JSON fields carry the three SCRAM messages. The `AuthMessage` the proof is computed over is built from them exactly as in the RFC:

| Message                   | Built as                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `clientFirstBare`         | `n=<email>,r=<clientNonce>` (`=` and `,` in the email are escaped as `=3D` and `=2C`) |
| `serverFirst`             | `r=<combinedNonce>,s=<salt>,i=<iterations>`                                           |
| `clientFinalWithoutProof` | `c=biws,r=<combinedNonce>`                                                            |
| `AuthMessage`             | `clientFirstBare + "," + serverFirst + "," + clientFinalWithoutProof`                 |

`combinedNonce` is the client nonce followed by the server's nonce. Nonces contain no commas.

1. **Start.** `POST /api/auth/scram/start { email, clientNonce }` returns `{ challengeId, serverNonce, salt, iterations }`, where `serverNonce` is the full combined nonce. The server stores `{ _id: challengeId, email, clientFirstBare, serverFirst, expiresAt }` in `authChallenges` (60 second TTL). For an email with no account it returns a deterministic fake salt, `HMAC(JWT_SECRET, email)`, with the configured iterations, so the response does not reveal whether the account exists.
2. **Client computes.** It rebuilds `serverFirst` as `r=<serverNonce>,s=<salt>,i=<iterations>` and calls `buildClientFinal({ password, clientFirstBare, serverFirst })`, which returns `clientFinalWithoutProof`, `clientProof` (`ClientKey XOR HMAC(StoredKey, AuthMessage)`) and `expectedServerSignature`.
3. **Finish.** `POST /api/auth/scram/finish { challengeId, clientFinalWithoutProof, clientProof }`. The server consumes the challenge (single use, deleted even when the proof is wrong), checks `clientFinalWithoutProof` matches the stored nonce, recovers `ClientKey = ClientProof XOR HMAC(StoredKey, AuthMessage)` and compares `SHA256(ClientKey)` with `StoredKey` in constant time. On success it returns `{ serverSignature, token, user }`.
4. **Mutual authentication.** The client must call `verifyServerSignature(expectedServerSignature, serverSignature)` and refuse the token if it fails.

Every failure (unknown challenge, expired challenge, wrong nonce, wrong proof, unknown email) returns the same `401 { error: { code: "UNAUTHORIZED", message: "Invalid credentials" } }`. For an unknown email the server still performs a proof check against a dummy key. Malformed bodies are 400. `/api/auth/*` is rate limited (300 requests a minute per client by default, per route); product routes are not.

Example client (web app):

```js
import { randomNonce, clientFirstBare, buildClientFinal, verifyServerSignature } from '@poc/scram';

const clientNonce = randomNonce();
const start = await api.post('/api/auth/scram/start', { email, clientNonce });
const firstBare = clientFirstBare(email.trim().toLowerCase(), clientNonce);
const serverFirst = `r=${start.serverNonce},s=${start.salt},i=${start.iterations}`;
const { clientFinalWithoutProof, clientProof, expectedServerSignature } = await buildClientFinal({
  password,
  clientFirstBare: firstBare,
  serverFirst,
});
const done = await api.post('/api/auth/scram/finish', {
  challengeId: start.challengeId,
  clientFinalWithoutProof,
  clientProof,
});
if (!verifyServerSignature(expectedServerSignature, done.serverSignature))
  throw new Error('Server failed to prove itself');
```

PBKDF2 at 600,000 iterations takes noticeable time in a browser, so show progress during step 2.

## Session

`token` is a JWT (HS256, `JWT_TTL_SECONDS`, signed with `JWT_SECRET`) with claims `sub` (user id), `email` and `roles`. Send it as `Authorization: Bearer <token>`. The web app keeps it in memory and in `sessionStorage`. Product write routes need the `admin` role (403 otherwise). Passwords, proofs, keys and tokens are never logged.

## Profile

`GET /api/me` returns the profile (never credentials). `PATCH /api/me` changes `name` and `addresses` only; any other field, such as `email` or `roles`, is rejected with 400.

## Seeding

`npm run seed:users -- [--target both|mongodb|documentdb]` creates the admin (`ADMIN_EMAIL`, `ADMIN_PASSWORD`) and the benchmark user (`BENCH_USER_EMAIL`, `BENCH_USER_PASSWORD`), both with role `admin`, using the same `_id` and the same salt and keys in each database. It is idempotent: an existing email is updated in place. Empty passwords are refused.
