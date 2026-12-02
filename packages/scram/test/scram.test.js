// @ts-check
// Tests for the SCRAM primitives: the RFC 7677 section 3 example must reproduce exactly, plus round trips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clientFirstBare,
  buildServerFirst,
  parseServerFirst,
  buildClientFinal,
  buildAuthMessage,
  buildClientFinalWithoutProof,
  deriveCredentials,
  verifyClientProof,
  verifyServerSignature,
  serverSignature,
  toBase64,
  fromBase64,
  timingSafeEqual,
  randomNonce,
  hmac,
} from '../src/index.js';

const CLIENT_NONCE = 'rOprNGfwEbeRWgbNEkqO';
const COMBINED = 'rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0';
const SALT = 'W22ZaJ0SNY7soEsUEjb6gQ==';
const FIRST_BARE = 'n=user,r=rOprNGfwEbeRWgbNEkqO';
const SERVER_FIRST = `r=${COMBINED},s=${SALT},i=4096`;

test('RFC 7677 section 3: messages, client proof and server signature reproduce exactly', async () => {
  assert.equal(clientFirstBare('user', CLIENT_NONCE), FIRST_BARE);
  assert.equal(buildServerFirst({ nonce: COMBINED, salt: SALT, iterations: 4096 }), SERVER_FIRST);
  assert.equal(buildClientFinalWithoutProof(COMBINED), `c=biws,r=${COMBINED}`);

  const final = await buildClientFinal({
    password: 'pencil',
    clientFirstBare: FIRST_BARE,
    serverFirst: SERVER_FIRST,
  });
  assert.equal(final.clientFinalWithoutProof, `c=biws,r=${COMBINED}`);
  assert.equal(final.clientProof, 'dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=');
  assert.equal(final.expectedServerSignature, '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=');

  // The server side, from stored credentials only, accepts the proof and produces the same signature.
  const creds = await deriveCredentials('pencil', SALT, 4096);
  const message = buildAuthMessage(FIRST_BARE, SERVER_FIRST, final.clientFinalWithoutProof);
  assert.equal(
    await verifyClientProof({
      storedKey: creds.storedKey,
      authMessage: message,
      clientProof: final.clientProof,
    }),
    true,
  );
  assert.equal(
    await serverSignature(creds.serverKey, message),
    '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=',
  );
});

test('a wrong password, a tampered message or a malformed proof is rejected', async () => {
  const creds = await deriveCredentials('pencil', SALT, 4096);
  const bad = await buildClientFinal({
    password: 'pencil2',
    clientFirstBare: FIRST_BARE,
    serverFirst: SERVER_FIRST,
  });
  const message = buildAuthMessage(FIRST_BARE, SERVER_FIRST, bad.clientFinalWithoutProof);
  assert.equal(
    await verifyClientProof({
      storedKey: creds.storedKey,
      authMessage: message,
      clientProof: bad.clientProof,
    }),
    false,
  );

  const good = await buildClientFinal({
    password: 'pencil',
    clientFirstBare: FIRST_BARE,
    serverFirst: SERVER_FIRST,
  });
  assert.equal(
    await verifyClientProof({
      storedKey: creds.storedKey,
      authMessage: `${message}x`,
      clientProof: good.clientProof,
    }),
    false,
  );
  assert.equal(
    await verifyClientProof({
      storedKey: creds.storedKey,
      authMessage: message,
      clientProof: 'AAAA',
    }),
    false,
  );
  assert.equal(
    await verifyClientProof({
      storedKey: creds.storedKey,
      authMessage: message,
      clientProof: '***',
    }),
    false,
  );
});

test('password is NFKC normalised, so equivalent spellings give the same credentials', async () => {
  const a = await deriveCredentials('\u00e9clair-secret', SALT, 4096); // precomposed
  const b = await deriveCredentials('e\u0301clair-secret', SALT, 4096); // e + combining accent
  assert.deepEqual(a, b);
});

test('deriveCredentials stores only salt, iterations and the two keys', async () => {
  const c = await deriveCredentials('pencil', fromBase64(SALT), 4096);
  assert.deepEqual(Object.keys(c).sort(), ['iterations', 'salt', 'serverKey', 'storedKey']);
  assert.equal(c.salt, SALT);
  assert.equal(c.iterations, 4096);
});

test('server signature check is for mutual authentication', async () => {
  assert.equal(verifyServerSignature('abcd', 'abcd'), true);
  assert.equal(verifyServerSignature('abcd', 'abce'), false);
  assert.equal(verifyServerSignature('abcd', '***'), false);
});

test('parseServerFirst rejects malformed messages; names are escaped', () => {
  assert.deepEqual(parseServerFirst(SERVER_FIRST), {
    nonce: COMBINED,
    salt: SALT,
    iterations: 4096,
  });
  assert.throws(() => parseServerFirst('nonsense'), /Malformed/);
  assert.equal(clientFirstBare('a=b,c@x.com', 'n1'), 'n=a=3Db=2Cc@x.com,r=n1');
});

test('helpers: base64 round trip, constant-time equality, nonce, hmac', async () => {
  const bytes = Uint8Array.from([0, 1, 2, 250, 255]);
  assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
  assert.equal(timingSafeEqual(bytes, Uint8Array.from(bytes)), true);
  assert.equal(timingSafeEqual(bytes, Uint8Array.from([0, 1, 2, 250])), false);
  assert.notEqual(randomNonce(), randomNonce());
  assert.ok(!randomNonce().includes(','));
  assert.equal((await hmac('k', 'd')).length, 32);
});
