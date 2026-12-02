// @ts-check
// Tests for GET /api/products/search/text and POST /api/products/search/vector.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryDataLayer } from '@poc/data-layer-core';
import { buildTestApp, fakeEmbedder, makeVector, sampleProducts } from '../helpers.js';

test('text search returns scored hits without the embedding', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject('/api/products/search/text?q=rocket');
  assert.equal(res.statusCode, 200);
  const { items } = res.json();
  assert.ok(items.length > 0);
  assert.ok(
    items.every((/** @type {any} */ p) => p.name.includes('rocket') && typeof p.score === 'number'),
  );
  assert.ok(!res.body.includes('"embedding"'));
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.ok(!String(res.headers['server-timing']).includes('embed'));
  await app.close();
});

test('text search honours category and limit, and defaults the limit from config', async () => {
  const { app } = await buildTestApp({ seed: { products: sampleProducts(60) } });
  const filtered = (
    await app.inject('/api/products/search/text?q=product&category=toys&limit=3')
  ).json();
  assert.equal(filtered.items.length, 3);
  assert.ok(filtered.items.every((/** @type {any} */ p) => p.categorySlug === 'toys'));
  const defaulted = (await app.inject('/api/products/search/text?q=product')).json();
  assert.equal(defaulted.items.length, 10); // SEARCH_DEFAULT_LIMIT
  await app.close();
});

test('text search validates q and limit', async () => {
  const { app } = await buildTestApp();
  for (const url of [
    '/api/products/search/text',
    '/api/products/search/text?q=',
    '/api/products/search/text?q=x&limit=0',
    '/api/products/search/text?q=x&limit=51',
    '/api/products/search/text?q=x&limit=abc',
  ]) {
    const res = await app.inject(url);
    assert.equal(res.statusCode, 400, url);
    assert.equal(res.json().error.code, 'VALIDATION');
  }
  await app.close();
});

test('text search passes operator-looking text through as plain text', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({ url: '/api/products/search/text', query: { q: '{"$ne":null}' } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().items, []);
  await app.close();
});

test('vector search with a vector does not call Voyage and ranks by similarity', async () => {
  const { app, embedder } = await buildTestApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/products/search/vector',
    payload: { vector: makeVector(4), limit: 3 },
  });
  assert.equal(res.statusCode, 200);
  const { items } = res.json();
  assert.equal(items.length, 3);
  assert.equal(items[0]._id, 'P4');
  assert.ok(items[0].score >= items[1].score);
  assert.equal(embedder.calls.length, 0);
  assert.ok(!String(res.headers['server-timing']).includes('embed'));
  assert.ok(!res.body.includes('"embedding"'));
  await app.close();
});

test('vector search with query text embeds it and reports embed timing', async () => {
  const { app, embedder } = await buildTestApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/products/search/vector',
    payload: { query: 'garden spade', category: 'toys' },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(embedder.calls, ['garden spade']);
  assert.match(String(res.headers['server-timing']), /^db;dur=\d+\.\d+, embed;dur=\d+\.\d+$/);
  assert.ok(res.json().items.every((/** @type {any} */ p) => p.categorySlug === 'toys'));
  await app.close();
});

test('vector search requires exactly one of query and vector', async () => {
  const { app } = await buildTestApp();
  const post = (/** @type {object} */ payload) =>
    app.inject({ method: 'POST', url: '/api/products/search/vector', payload });
  assert.equal((await post({})).statusCode, 400);
  assert.equal((await post({ limit: 5 })).statusCode, 400);
  const both = await post({ query: 'x', vector: makeVector(1) });
  assert.equal(both.statusCode, 400);
  assert.equal(both.json().error.code, 'VALIDATION');
  await app.close();
});

test('vector search validates vector length, limit and types', async () => {
  const { app } = await buildTestApp();
  const post = (/** @type {object} */ payload) =>
    app.inject({ method: 'POST', url: '/api/products/search/vector', payload });
  assert.equal((await post({ vector: [1, 2, 3] })).statusCode, 400);
  assert.equal((await post({ vector: makeVector(1), limit: 0 })).statusCode, 400);
  assert.equal((await post({ vector: makeVector(1), limit: 51 })).statusCode, 400);
  assert.equal((await post({ query: '' })).statusCode, 400);
  assert.equal((await post({ query: { $ne: '' } })).statusCode, 400);
  assert.equal((await post({ query: 'x', category: { $ne: 'toys' } })).statusCode, 400);
  await app.close();
});

test('vector search rejects keys that start with $', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/products/search/vector',
    payload: { query: 'x', $where: '1' },
  });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error.message, /\$/);
  await app.close();
});

test('an embedding failure returns a 502 envelope without internals', async () => {
  const embedder = fakeEmbedder();
  embedder.embedQuery = async () => {
    throw new Error('HTTP 401 for key secret-key');
  };
  const { app } = await buildTestApp({ embedder });
  const res = await app.inject({
    method: 'POST',
    url: '/api/products/search/vector',
    payload: { query: 'x' },
  });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error.code, 'EMBEDDING_UNAVAILABLE');
  assert.ok(!res.body.includes('secret-key'));
  await app.close();
});

test('search data-layer failures return the 500 envelope', async () => {
  const layer = createInMemoryDataLayer({ products: sampleProducts() });
  layer.products.textSearch = async () => {
    throw new Error('boom');
  };
  layer.products.vectorSearch = async () => {
    throw new Error('boom');
  };
  const { app } = await buildTestApp({ dataLayer: layer });
  assert.equal((await app.inject('/api/products/search/text?q=x')).statusCode, 500);
  const res = await app.inject({
    method: 'POST',
    url: '/api/products/search/vector',
    payload: { vector: makeVector(1) },
  });
  assert.equal(res.statusCode, 500);
  assert.equal(res.json().error.code, 'INTERNAL');
  await app.close();
});

test('search paths are not captured by /api/products/:id', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject('/api/products/search/text?q=product');
  assert.equal(res.statusCode, 200);
  assert.ok(Array.isArray(res.json().items));
  await app.close();
});
