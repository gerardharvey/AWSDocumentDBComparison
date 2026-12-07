// @ts-check
// SCRAM-SHA-256 login against the API, returning a JWT token for use in bench requests.
import { randomNonce, clientFirstBare, buildClientFinal, verifyServerSignature } from '@poc/scram';

/**
 * Log in via SCRAM-SHA-256 and return a JWT bearer token.
 * @param {string} apiUrl Base URL of the API (e.g. "http://localhost:3001").
 * @param {string} email
 * @param {string} password
 * @returns {Promise<string>} JWT token.
 * @throws {Error} When login fails or server signature verification fails.
 */
export async function authenticate(apiUrl, email, password) {
  const clientNonce = randomNonce();
  const firstBare = clientFirstBare(email, clientNonce);

  const startRes = await fetch(`${apiUrl}/api/auth/scram/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, clientNonce }),
  });
  if (!startRes.ok)
    throw new Error(`SCRAM start failed: ${startRes.status} ${startRes.statusText}`);

  /** @type {{ challengeId: string, serverNonce: string, salt: string, iterations: number }} */
  const startData = await startRes.json();
  const { challengeId, serverNonce, salt, iterations } = startData;
  const serverFirst = `r=${serverNonce},s=${salt},i=${iterations}`;

  const { clientFinalWithoutProof, clientProof, expectedServerSignature } = await buildClientFinal({
    password,
    clientFirstBare: firstBare,
    serverFirst,
  });

  const finishRes = await fetch(`${apiUrl}/api/auth/scram/finish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId, clientFinalWithoutProof, clientProof }),
  });
  if (!finishRes.ok)
    throw new Error(`SCRAM finish failed: ${finishRes.status} ${finishRes.statusText}`);

  /** @type {{ serverSignature: string, token: string }} */
  const finishData = await finishRes.json();
  if (!verifyServerSignature(expectedServerSignature, finishData.serverSignature))
    throw new Error('Server signature verification failed — possible MITM');

  return finishData.token;
}
