// @ts-check
// Tests for the application skeleton: headers, error envelope, auth decorators, docs, security headers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTestApp, authHeader } from '../helpers.js';
import { DataLayerError } from '@poc/data-layer-core';

test('every response carries X-Data-Layer and Server-Timing', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject('/nope');
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.match(String(res.headers['server-timing']), /^db;dur=\d+\.\d+$/);
  await app.close();
});

test('unknown route returns the 404 envelope with a request id', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject('/nope');
  assert.equal(res.statusCode, 404);
  const { error } = res.json();
  assert.equal(error.code, 'NOT_FOUND');
  assert.ok(error.requestId);
  await app.close();
});

test('an unexpected error becomes a generic 500 envelope that leaks nothing', async () => {
  const { app } = await buildTestApp();
  app.get('/boom', async () => {
    throw new Error('mongodb://user:secret@host failed');
  });
  const res = await app.inject('/boom');
  assert.equal(res.statusCode, 500);
  assert.equal(res.json().error.message, 'Internal server error');
  assert.ok(!res.body.includes('secret'));
  await app.close();
});

test('data-layer errors map to statuses, including details', async () => {
  const { app } = await buildTestApp();
  app.get('/stock', async () => {
    throw new DataLayerError('INSUFFICIENT_STOCK', 'short', { itemIds: ['P1'] });
  });
  const res = await app.inject('/stock');
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.json().error.details, { itemIds: ['P1'] });
  await app.close();
});

test('authenticate and requireAdmin return 401 and 403', async () => {
  const { app } = await buildTestApp();
  app.get('/user-only', { preHandler: app.authenticate }, async () => ({ ok: true }));
  app.get('/admin-only', { preHandler: app.requireAdmin }, async () => ({ ok: true }));
  assert.equal((await app.inject('/user-only')).statusCode, 401);
  assert.equal(
    (await app.inject({ url: '/user-only', headers: { authorization: 'Bearer junk' } })).statusCode,
    401,
  );
  assert.equal((await app.inject({ url: '/user-only', headers: authHeader(app) })).statusCode, 200);
  assert.equal(
    (await app.inject({ url: '/admin-only', headers: authHeader(app) })).statusCode,
    403,
  );
  assert.equal(
    (await app.inject({ url: '/admin-only', headers: authHeader(app, { roles: ['admin'] }) }))
      .statusCode,
    200,
  );
  await app.close();
});

test('OpenAPI docs are served and security headers are set', async () => {
  const { app } = await buildTestApp();
  const docs = await app.inject('/docs/json');
  assert.equal(docs.statusCode, 200);
  assert.equal(docs.json().openapi.startsWith('3.'), true);
  assert.equal((await app.inject('/nope')).headers['x-content-type-options'], 'nosniff');
  await app.close();
});

test('a method replaced on the data layer after buildApp is the one the routes call', async () => {
  const { app, layer } = await buildTestApp();
  app.get('/probe', async () => ({ ok: await app.data.ping() }));
  layer.ping = async () => {
    throw new DataLayerError('UNAVAILABLE', 'down');
  };
  const res = await app.inject('/probe');
  assert.equal(res.statusCode, 503);
  await app.close();
});
