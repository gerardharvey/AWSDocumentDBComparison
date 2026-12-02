// @ts-check
// Tests for GET /api/products and GET /api/products/:id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryDataLayer } from '@poc/data-layer-core';
import { buildTestApp, sampleProducts } from '../helpers.js';

/** @param {import('fastify').FastifyInstance} app @param {string} url */
const get = async (app, url) => app.inject(url);

test('lists products with paging fields, headers and no embedding', async () => {
  const { app } = await buildTestApp();
  const res = await get(app, '/api/products');
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.items.length, 12);
  assert.deepEqual([body.page, body.pageSize, body.hasMore], [1, 20, false]);
  assert.ok(body.items.every((/** @type {any} */ p) => !('embedding' in p)));
  assert.ok(!res.body.includes('"embedding"'));
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.match(String(res.headers['server-timing']), /^db;dur=/);
  assert.ok(!String(res.headers['server-timing']).includes('embed'));
  await app.close();
});

test('paginates and reports hasMore', async () => {
  const { app } = await buildTestApp();
  const first = (await get(app, '/api/products?pageSize=5&page=1&sort=priceAsc')).json();
  const last = (await get(app, '/api/products?pageSize=5&page=3&sort=priceAsc')).json();
  assert.deepEqual(
    first.items.map((/** @type {any} */ p) => p._id),
    ['P0', 'P1', 'P2', 'P3', 'P4'],
  );
  assert.equal(first.hasMore, true);
  assert.deepEqual(
    last.items.map((/** @type {any} */ p) => p._id),
    ['P10', 'P11'],
  );
  assert.equal(last.hasMore, false);
  await app.close();
});

test('caps pageSize at 100', async () => {
  const { app } = await buildTestApp({ seed: { products: sampleProducts(150) } });
  const body = (await get(app, '/api/products?pageSize=500')).json();
  assert.equal(body.pageSize, 100);
  assert.equal(body.items.length, 100);
  assert.equal(body.hasMore, true);
  await app.close();
});

test('filters by category, price range (pence) and stock', async () => {
  const products = sampleProducts();
  products[0].stock = 0;
  const { app } = await buildTestApp({ seed: { products } });
  const toys = (await get(app, '/api/products?category=toys')).json();
  assert.deepEqual(
    toys.items.map((/** @type {any} */ p) => p._id).sort(),
    ['P0', 'P3', 'P6', 'P9'].sort(),
  );
  const priced = (await get(app, '/api/products?minPrice=700&maxPrice=900')).json();
  assert.deepEqual(
    priced.items.map((/** @type {any} */ p) => p.priceMinor),
    [700, 800, 900],
  );
  const inStock = (await get(app, '/api/products?category=toys&inStock=true')).json();
  assert.ok(!inStock.items.some((/** @type {any} */ p) => p._id === 'P0'));
  assert.equal((await get(app, '/api/products?brand=Nobody')).json().items.length, 0);
  await app.close();
});

test('sorts by price descending, name and newest', async () => {
  const { app } = await buildTestApp();
  const desc = (await get(app, '/api/products?sort=priceDesc&pageSize=2')).json();
  assert.deepEqual(
    desc.items.map((/** @type {any} */ p) => p._id),
    ['P11', 'P10'],
  );
  const newest = (await get(app, '/api/products?sort=newest&pageSize=1')).json();
  assert.equal(newest.items[0]._id, 'P11');
  const name = (await get(app, '/api/products?sort=nameAsc&pageSize=1')).json();
  assert.equal(name.items[0]._id, 'P0');
  await app.close();
});

test('rejects invalid query values with 400', async () => {
  const { app } = await buildTestApp();
  for (const url of [
    '/api/products?sort=random',
    '/api/products?page=0',
    '/api/products?pageSize=0',
    '/api/products?minPrice=-1',
    '/api/products?inStock=maybe',
    '/api/products?minPrice=abc',
  ]) {
    const res = await get(app, url);
    assert.equal(res.statusCode, 400, url);
    assert.equal(res.json().error.code, 'VALIDATION');
  }
  await app.close();
});

test('operator-looking query values are treated as plain text, not as operators', async () => {
  const { app } = await buildTestApp();
  const res = await get(app, '/api/products?category=%24ne&brand=%7B%22%24ne%22%3Anull%7D');
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().items.length, 0);
  // Bracket syntax is not expanded into an object either.
  const nested = await get(app, '/api/products?category[$ne]=toys');
  assert.equal(nested.statusCode, 200);
  assert.equal(nested.json().items.length, 12);
  await app.close();
});

test('returns one product with its attributes and without the embedding', async () => {
  const { app } = await buildTestApp();
  const res = await get(app, '/api/products/P3');
  assert.equal(res.statusCode, 200);
  const p = res.json();
  assert.equal(p._id, 'P3');
  assert.deepEqual(p.attributes, { reviews: 103, isBestSeller: false });
  assert.equal(p.createdAt, '2024-01-04T00:00:00.000Z');
  assert.ok(!res.body.includes('embedding'));
  await app.close();
});

test('returns 404 for an unknown product', async () => {
  const { app } = await buildTestApp();
  const res = await get(app, '/api/products/NOPE');
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().error.code, 'NOT_FOUND');
  assert.ok(res.json().error.requestId);
  await app.close();
});

test('data-layer failures return the 500 envelope', async () => {
  const layer = createInMemoryDataLayer({ products: sampleProducts() });
  layer.products.find = async () => {
    throw new Error('boom');
  };
  layer.products.findById = async () => {
    throw new Error('boom');
  };
  const { app } = await buildTestApp({ dataLayer: layer });
  for (const url of ['/api/products', '/api/products/P1']) {
    const res = await get(app, url);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(Object.keys(res.json().error).sort(), ['code', 'message', 'requestId']);
  }
  await app.close();
});
