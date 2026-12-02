// @ts-check
// Route tests for /api/me: profile read and update.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DataLayerError } from '@poc/data-layer-core';
import { deriveCredentials } from '@poc/scram';
import { buildTestApp, authHeader } from '../helpers.js';

const ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ADDRESS = {
  name: 'Ann',
  line1: '1 High St',
  city: 'Leeds',
  postcode: 'LS1 1AA',
  country: 'UK',
};

async function appWithUser() {
  const scram = await deriveCredentials('correct horse battery', 'AAAAAAAAAAAAAAAAAAAAAA==', 4096);
  const ctx = await buildTestApp();
  await ctx.layer.users.create({
    _id: ID,
    email: 'ann@example.com',
    name: 'Ann',
    roles: ['customer'],
    scram,
  });
  return ctx;
}

test('GET /api/me returns the profile without credentials', async () => {
  const { app } = await appWithUser();
  const res = await app.inject({ url: '/api/me', headers: authHeader(app, { sub: ID }) });
  assert.equal(res.statusCode, 200);
  const user = res.json();
  assert.equal(user.email, 'ann@example.com');
  assert.deepEqual(user.addresses, []);
  assert.ok(!('scram' in user));
  assert.ok(!res.body.includes('storedKey'));
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.match(String(res.headers['server-timing']), /^db;dur=/);
  await app.close();
});

test('GET /api/me needs a valid token (401) and the user must exist (404)', async () => {
  const { app } = await appWithUser();
  assert.equal((await app.inject('/api/me')).statusCode, 401);
  assert.equal(
    (await app.inject({ url: '/api/me', headers: { authorization: 'Bearer bad' } })).statusCode,
    401,
  );
  const gone = await app.inject({
    url: '/api/me',
    headers: authHeader(app, { sub: 'bbbbbbbbbbbbbbbbbbbbbbbb' }),
  });
  assert.equal(gone.statusCode, 404);
  assert.equal(gone.json().error.code, 'NOT_FOUND');
  await app.close();
});

test('PATCH /api/me updates name and addresses', async () => {
  const { app } = await appWithUser();
  const res = await app.inject({
    method: 'PATCH',
    url: '/api/me',
    headers: authHeader(app, { sub: ID }),
    payload: { name: '  Ann Smith ', addresses: [ADDRESS] },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().name, 'Ann Smith');
  assert.equal(res.json().addresses[0].city, 'Leeds');
  const again = await app.inject({ url: '/api/me', headers: authHeader(app, { sub: ID }) });
  assert.equal(again.json().addresses.length, 1);
  await app.close();
});

test('PATCH /api/me rejects email, roles and other fields, and bad values (400)', async () => {
  const { app } = await appWithUser();
  const patch = (/** @type {object} */ payload) =>
    app.inject({ method: 'PATCH', url: '/api/me', headers: authHeader(app, { sub: ID }), payload });
  assert.equal((await patch({ email: 'evil@example.com' })).statusCode, 400);
  assert.equal((await patch({ roles: ['admin'] })).statusCode, 400);
  assert.equal((await patch({ scram: {} })).statusCode, 400);
  assert.equal((await patch({ $set: { roles: ['admin'] } })).statusCode, 400);
  assert.equal((await patch({})).statusCode, 400);
  assert.equal((await patch({ name: '' })).statusCode, 400);
  assert.equal((await patch({ addresses: [{ name: 'x' }] })).statusCode, 400);
  assert.equal((await patch({ addresses: 'nope' })).statusCode, 400);
  const me = await app.inject({ url: '/api/me', headers: authHeader(app, { sub: ID }) });
  assert.equal(me.json().email, 'ann@example.com');
  assert.deepEqual(me.json().roles, ['customer']);
  await app.close();
});

test('PATCH /api/me without a token is 401 even with a bad body, and a missing user is 404', async () => {
  const { app } = await appWithUser();
  assert.equal(
    (await app.inject({ method: 'PATCH', url: '/api/me', payload: { email: 'x@y.zz' } }))
      .statusCode,
    401,
  );
  const gone = await app.inject({
    method: 'PATCH',
    url: '/api/me',
    headers: authHeader(app, { sub: 'bbbbbbbbbbbbbbbbbbbbbbbb' }),
    payload: { name: 'X' },
  });
  assert.equal(gone.statusCode, 404);
  await app.close();
});

test('a data-layer failure returns the 500 envelope for both methods', async () => {
  const { app, layer } = await appWithUser();
  layer.users.findById = async () => {
    throw new DataLayerError('UNAVAILABLE', 'db down');
  };
  const get = await app.inject({ url: '/api/me', headers: authHeader(app, { sub: ID }) });
  assert.equal(get.statusCode, 503);
  layer.users.update = async () => {
    throw new Error('boom');
  };
  const patch = await app.inject({
    method: 'PATCH',
    url: '/api/me',
    headers: authHeader(app, { sub: ID }),
    payload: { name: 'X' },
  });
  assert.equal(patch.statusCode, 500);
  assert.equal(patch.json().error.message, 'Internal server error');
  await app.close();
});
