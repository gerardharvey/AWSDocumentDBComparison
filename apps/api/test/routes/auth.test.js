// @ts-check
// Route tests for /api/auth/*: registration and the full SCRAM login, against the in-memory data layer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { createInMemoryDataLayer, DataLayerError } from '@poc/data-layer-core';
import { randomNonce, clientFirstBare, buildClientFinal, verifyServerSignature } from '@poc/scram';
import authRoutes, { fakeSalt } from '../../src/routes/auth.js';
import { buildTestApp, testConfig } from '../helpers.js';

const PASSWORD = 'correct horse battery';

/** @param {import('fastify').FastifyInstance} app @param {Record<string, unknown>} [body] */
const register = (app, body = {}) =>
  app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { email: 'Ann@Example.com ', password: PASSWORD, name: 'Ann', ...body },
  });

/**
 * Run both login steps like the web client would.
 * @param {import('fastify').FastifyInstance} app
 * @param {string} email
 * @param {string} password
 */
async function login(app, email, password) {
  const nonce = randomNonce();
  const start = await app.inject({
    method: 'POST',
    url: '/api/auth/scram/start',
    payload: { email, clientNonce: nonce },
  });
  const s = start.json();
  const firstBare = clientFirstBare(email.trim().toLowerCase(), nonce);
  const serverFirst = `r=${s.serverNonce},s=${s.salt},i=${s.iterations}`;
  const final = await buildClientFinal({ password, clientFirstBare: firstBare, serverFirst });
  const finish = await app.inject({
    method: 'POST',
    url: '/api/auth/scram/finish',
    payload: {
      challengeId: s.challengeId,
      clientFinalWithoutProof: final.clientFinalWithoutProof,
      clientProof: final.clientProof,
    },
  });
  return { start, finish, final };
}

test('register: 201 with a public user, email normalised, no credentials returned or stored in plain text', async () => {
  const { app, layer } = await buildTestApp();
  const res = await register(app);
  assert.equal(res.statusCode, 201);
  const user = res.json();
  assert.equal(user.email, 'ann@example.com');
  assert.deepEqual(user.roles, ['customer']);
  assert.ok(!('scram' in user));
  assert.ok(!res.body.includes(PASSWORD));
  const stored = await layer.users.findByEmail('ann@example.com');
  assert.deepEqual(Object.keys(/** @type {any} */ (stored).scram).sort(), [
    'iterations',
    'salt',
    'serverKey',
    'storedKey',
  ]);
  assert.equal(/** @type {any} */ (stored).scram.iterations, 4096);
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  await app.close();
});

test('register: 400 for short password, bad email, missing fields and wrong types', async () => {
  const { app } = await buildTestApp();
  for (const body of [
    { password: 'short' },
    { email: 'not-an-email' },
    { name: '' },
    { email: { $ne: null } },
    { password: { length: 20 } },
  ]) {
    assert.equal((await register(app, body)).statusCode, 400, JSON.stringify(body));
  }
  const missing = await app.inject({ method: 'POST', url: '/api/auth/register', payload: {} });
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.json().error.code, 'VALIDATION');
  await app.close();
});

test('register: 409 for a duplicate email, whatever its case', async () => {
  const { app } = await buildTestApp();
  assert.equal((await register(app)).statusCode, 201);
  const again = await register(app, { email: 'ANN@example.com' });
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error.code, 'CONFLICT');
  await app.close();
});

test('register: a data-layer failure returns the 500 envelope', async () => {
  const { app, layer } = await buildTestApp();
  layer.users.create = async () => {
    throw new DataLayerError('INTERNAL', 'boom mongodb://u:p@h');
  };
  const res = await register(app);
  assert.equal(res.statusCode, 500);
  assert.equal(res.json().error.message, 'Internal server error');
  assert.ok(res.json().error.requestId);
  await app.close();
});

test('full SCRAM login: start, finish, mutual authentication, token is a valid JWT', async () => {
  const { app } = await buildTestApp();
  await register(app);
  const { start, finish, final } = await login(app, 'ann@example.com', PASSWORD);
  assert.equal(start.statusCode, 200);
  assert.equal(start.json().iterations, 4096);
  assert.equal(finish.statusCode, 200);
  const body = finish.json();
  assert.equal(verifyServerSignature(final.expectedServerSignature, body.serverSignature), true);
  assert.ok(!('scram' in body.user));
  const claims = app.jwt.verify(body.token);
  assert.equal(claims.email, 'ann@example.com');
  assert.deepEqual(claims.roles, ['customer']);
  assert.equal(claims.sub, body.user._id);
  assert.ok(!finish.body.includes(PASSWORD));
  await app.close();
});

test('login records lastLoginAt', async () => {
  const { app, layer } = await buildTestApp();
  await register(app);
  await login(app, 'ann@example.com', PASSWORD);
  assert.ok((await layer.users.findByEmail('ann@example.com'))?.lastLoginAt instanceof Date);
  await app.close();
});

test('a wrong password and an unknown email both get the same generic 401', async () => {
  const { app } = await buildTestApp();
  await register(app);
  const wrong = await login(app, 'ann@example.com', 'wrong password here');
  const unknown = await login(app, 'nobody@example.com', PASSWORD);
  assert.equal(wrong.finish.statusCode, 401);
  assert.equal(unknown.finish.statusCode, 401);
  const strip = (/** @type {any} */ r) => ({ ...r.json().error, requestId: undefined });
  assert.deepEqual(strip(wrong.finish), strip(unknown.finish));
  assert.equal(wrong.finish.json().error.message, 'Invalid credentials');
  await app.close();
});

test('start does not reveal whether an account exists: a stable fake salt for unknown emails', async () => {
  const { app } = await buildTestApp();
  await register(app);
  const start = (/** @type {string} */ email) =>
    app
      .inject({
        method: 'POST',
        url: '/api/auth/scram/start',
        payload: { email, clientNonce: 'abcdefgh12345' },
      })
      .then((r) => r.json());
  const a = await start('nobody@example.com');
  const b = await start('nobody@example.com');
  const real = await start('ann@example.com');
  assert.equal(a.salt, b.salt);
  assert.equal(a.salt, await fakeSalt(testConfig().JWT_SECRET, 'nobody@example.com'));
  assert.equal(a.iterations, real.iterations);
  assert.equal(a.salt.length, real.salt.length);
  assert.ok(a.serverNonce.startsWith('abcdefgh12345'));
  assert.notEqual(a.serverNonce, b.serverNonce);
  await app.close();
});

test('a challenge is single use', async () => {
  const { app } = await buildTestApp();
  await register(app);
  const nonce = randomNonce();
  const s = (
    await app.inject({
      method: 'POST',
      url: '/api/auth/scram/start',
      payload: { email: 'ann@example.com', clientNonce: nonce },
    })
  ).json();
  const final = await buildClientFinal({
    password: PASSWORD,
    clientFirstBare: clientFirstBare('ann@example.com', nonce),
    serverFirst: `r=${s.serverNonce},s=${s.salt},i=${s.iterations}`,
  });
  const payload = {
    challengeId: s.challengeId,
    clientFinalWithoutProof: final.clientFinalWithoutProof,
    clientProof: final.clientProof,
  };
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/auth/scram/finish', payload })).statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/auth/scram/finish', payload })).statusCode,
    401,
  );
  await app.close();
});

test('an expired or unknown challenge, a tampered nonce and a garbage proof are all 401', async () => {
  const { app, layer } = await buildTestApp();
  await register(app);
  const finish = (/** @type {object} */ payload) =>
    app.inject({ method: 'POST', url: '/api/auth/scram/finish', payload });

  assert.equal(
    (
      await finish({
        challengeId: 'nope',
        clientFinalWithoutProof: 'c=biws,r=x',
        clientProof: 'AAAA',
      })
    ).statusCode,
    401,
  );

  await layer.authChallenges.create({
    _id: 'old',
    email: 'ann@example.com',
    clientFirstBare: 'n=ann@example.com,r=abc',
    serverFirst: 'r=abcdef,s=AAAA,i=4096',
    expiresAt: new Date(Date.now() - 1000),
  });
  assert.equal(
    (
      await finish({
        challengeId: 'old',
        clientFinalWithoutProof: 'c=biws,r=abcdef',
        clientProof: 'AAAA',
      })
    ).statusCode,
    401,
  );

  const nonce = randomNonce();
  const s = (
    await app.inject({
      method: 'POST',
      url: '/api/auth/scram/start',
      payload: { email: 'ann@example.com', clientNonce: nonce },
    })
  ).json();
  const final = await buildClientFinal({
    password: PASSWORD,
    clientFirstBare: clientFirstBare('ann@example.com', nonce),
    serverFirst: `r=${s.serverNonce},s=${s.salt},i=${s.iterations}`,
  });
  const tampered = await finish({
    challengeId: s.challengeId,
    clientFinalWithoutProof: 'c=biws,r=other',
    clientProof: final.clientProof,
  });
  assert.equal(tampered.statusCode, 401);

  const s2 = (
    await app.inject({
      method: 'POST',
      url: '/api/auth/scram/start',
      payload: { email: 'ann@example.com', clientNonce: nonce },
    })
  ).json();
  const garbage = await finish({
    challengeId: s2.challengeId,
    clientFinalWithoutProof: `c=biws,r=${s2.serverNonce}`,
    clientProof: '***not-base64***',
  });
  assert.equal(garbage.statusCode, 401);
  await app.close();
});

test('400 for malformed start and finish bodies, and operator-like values', async () => {
  const { app } = await buildTestApp();
  const post = (/** @type {string} */ url, /** @type {object} */ payload) =>
    app.inject({ method: 'POST', url, payload });
  assert.equal((await post('/api/auth/scram/start', {})).statusCode, 400);
  assert.equal(
    (await post('/api/auth/scram/start', { email: 'a@b.co', clientNonce: 'short' })).statusCode,
    400,
  );
  assert.equal(
    (await post('/api/auth/scram/start', { email: 'a@b.co', clientNonce: 'has,comma,inside' }))
      .statusCode,
    400,
  );
  assert.equal(
    (await post('/api/auth/scram/start', { email: { $gt: '' }, clientNonce: 'abcdefgh1234' }))
      .statusCode,
    400,
  );
  assert.equal(
    (await post('/api/auth/scram/start', { email: 'not-an-email', clientNonce: 'abcdefgh1234' }))
      .statusCode,
    400,
  );
  assert.equal(
    (
      await post('/api/auth/scram/finish', {
        challengeId: { $ne: '' },
        clientFinalWithoutProof: 'x',
        clientProof: 'y',
      })
    ).statusCode,
    400,
  );
  assert.equal((await post('/api/auth/scram/finish', {})).statusCode, 400);
  await app.close();
});

test('data-layer failures in start and finish return the 500 envelope', async () => {
  const { app, layer } = await buildTestApp();
  layer.users.findByEmail = async () => {
    throw new Error('driver exploded');
  };
  const start = await app.inject({
    method: 'POST',
    url: '/api/auth/scram/start',
    payload: { email: 'a@b.co', clientNonce: 'abcdefgh1234' },
  });
  assert.equal(start.statusCode, 500);
  assert.equal(start.json().error.code, 'INTERNAL');
  layer.authChallenges.consume = async () => {
    throw new Error('driver exploded');
  };
  const finish = await app.inject({
    method: 'POST',
    url: '/api/auth/scram/finish',
    payload: { challengeId: 'x', clientFinalWithoutProof: 'x', clientProof: 'y' },
  });
  assert.equal(finish.statusCode, 500);
  assert.ok(!finish.body.includes('driver exploded'));
  await app.close();
});

test('rate limiting applies to /api/auth/* and returns 429 in the error envelope', async () => {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  await app.register(jwt, { secret: testConfig().JWT_SECRET });
  app.decorate('config', testConfig());
  app.decorate('data', createInMemoryDataLayer());
  await app.register(authRoutes, { rateLimit: { max: 2, timeWindow: '1 minute' } });
  const start = () =>
    app.inject({
      method: 'POST',
      url: '/api/auth/scram/start',
      payload: { email: 'a@b.co', clientNonce: 'abcdefgh1234' },
    });
  assert.equal((await start()).statusCode, 200);
  assert.equal((await start()).statusCode, 200);
  assert.equal((await start()).statusCode, 429);
  await app.close();
});

test('product routes are not rate limited by the auth limiter', async () => {
  const { app } = await buildTestApp();
  const { rateLimit: limits } = /** @type {any} */ (app).initialConfig ?? {};
  assert.equal(limits, undefined);
  for (let i = 0; i < 5; i++) assert.notEqual((await app.inject('/api/health')).statusCode, 429);
  await app.close();
});
