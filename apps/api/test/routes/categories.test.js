// @ts-check
// Tests for GET /api/categories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryDataLayer } from '@poc/data-layer-core';
import { buildTestApp, sampleProducts } from '../helpers.js';

test('lists every category with its product count, without auth', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject('/api/categories');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().items, [
    { _id: 'garden-and-patio', name: 'Garden & Patio', productCount: 4 },
    { _id: 'hi-fi-speakers', name: 'Hi-Fi Speakers', productCount: 4 },
    { _id: 'toys', name: 'Toys', productCount: 4 },
  ]);
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.match(String(res.headers['server-timing']), /^db;dur=/);
  await app.close();
});

test('returns an empty list when there are no categories', async () => {
  const { app } = await buildTestApp({ seed: { products: [] } });
  assert.deepEqual((await app.inject('/api/categories')).json(), { items: [] });
  await app.close();
});

test('a data-layer failure returns the 500 envelope', async () => {
  const layer = createInMemoryDataLayer({ products: sampleProducts() });
  layer.categories.list = async () => {
    throw new Error('connection to mongodb://user:secret@host lost');
  };
  const { app } = await buildTestApp({ dataLayer: layer });
  const res = await app.inject('/api/categories');
  assert.equal(res.statusCode, 500);
  assert.equal(res.json().error.code, 'INTERNAL');
  assert.ok(!res.body.includes('secret'));
  await app.close();
});
