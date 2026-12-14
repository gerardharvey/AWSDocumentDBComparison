// @ts-check
// Tests for GET /api/health.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryDataLayer, DataLayerError } from '@poc/data-layer-core';
import { buildTestApp } from '../helpers.js';

test('reports status, data layer, server version and ping latency without auth', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject('/api/health');
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.dataLayer, 'mongodb');
  assert.equal(body.serverVersion, 'in-memory');
  assert.ok(typeof body.dbPingMs === 'number' && body.dbPingMs >= 0);
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.match(String(res.headers['server-timing']), /^db;dur=/);
  await app.close();
});

test('reports the data layer the app was built with', async () => {
  const layer = createInMemoryDataLayer({}, { name: 'documentdb' });
  const { app } = await buildTestApp({ dataLayer: layer });
  const res = await app.inject('/api/health');
  assert.equal(res.json().dataLayer, 'documentdb');
  assert.equal(res.headers['x-data-layer'], 'documentdb');
  await app.close();
});

test('returns a 503 envelope when the database ping fails', async () => {
  const layer = createInMemoryDataLayer({});
  layer.categories.list = async () => {
    throw new DataLayerError('UNAVAILABLE', 'database unavailable');
  };
  const { app } = await buildTestApp({ dataLayer: layer });
  const res = await app.inject('/api/health');
  assert.equal(res.statusCode, 503);
  const { error } = res.json();
  assert.equal(error.code, 'UNAVAILABLE');
  assert.ok(error.requestId);
  await app.close();
});
