// @ts-check
// Tests for the cart routes (GET, PUT item, DELETE item, DELETE cart) on the in-memory data layer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DataLayerError, createInMemoryDataLayer } from '@poc/data-layer-core';
import { buildTestApp, authHeader, sampleProducts } from '../helpers.js';

const ALICE = 'a'.repeat(24);
const BOB = 'b'.repeat(24);

/** @param {string} sub */
const as = (app, sub = ALICE) => authHeader(app, { sub });

test('every cart route needs a token', async () => {
  const { app } = await buildTestApp();
  for (const [method, url] of [
    ['GET', '/api/cart'],
    ['PUT', '/api/cart/items/P0'],
    ['DELETE', '/api/cart/items/P0'],
    ['DELETE', '/api/cart'],
  ]) {
    const res = await app.inject({
      method: /** @type {any} */ (method),
      url,
      payload: method === 'PUT' ? { quantity: 1 } : undefined,
    });
    assert.equal(res.statusCode, 401, `${method} ${url}`);
    assert.equal(res.json().error.code, 'UNAUTHORIZED');
  }
  await app.close();
});

test('a new user gets an empty cart with zero totals and the response headers', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({ url: '/api/cart', headers: as(app) });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    items: [],
    unavailable: [],
    subtotalMinor: 0,
    shippingMinor: 0,
    totalMinor: 0,
    currency: 'GBP',
  });
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.match(String(res.headers['server-timing']), /^db;dur=/);
  await app.close();
});

test('PUT adds an item priced from the product, with flat shipping below the free threshold', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P0',
    headers: as(app),
    payload: { quantity: 2 },
  });
  assert.equal(res.statusCode, 200);
  const cart = res.json();
  assert.deepEqual(cart.items, [
    {
      productId: 'P0',
      name: 'Product 0 rocket',
      priceMinor: 500,
      quantity: 2,
      lineTotalMinor: 1000,
      imageUrl: 'https://img/0.jpg',
      stock: 10,
    },
  ]);
  assert.equal(cart.subtotalMinor, 1000);
  assert.equal(cart.shippingMinor, 399);
  assert.equal(cart.totalMinor, 1399);
  assert.ok(!res.body.includes('embedding'));
  await app.close();
});

test('shipping is free once the subtotal reaches the threshold', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P0',
    headers: as(app),
    payload: { quantity: 10 },
  });
  assert.equal(res.json().subtotalMinor, 5000);
  assert.equal(res.json().shippingMinor, 0);
  await app.close();
});

test('prices always come from the current product, not from when the item was added', async () => {
  const { app, layer } = await buildTestApp();
  await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P1',
    headers: as(app),
    payload: { quantity: 1 },
  });
  await layer.products.updateOne('P1', { set: { priceMinor: 1234 } });
  const cart = (await app.inject({ url: '/api/cart', headers: as(app) })).json();
  assert.equal(cart.items[0].priceMinor, 1234);
  assert.equal(cart.subtotalMinor, 1234);
  await app.close();
});

test('PUT with quantity 0 removes the item', async () => {
  const { app } = await buildTestApp();
  await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P0',
    headers: as(app),
    payload: { quantity: 1 },
  });
  const res = await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P0',
    headers: as(app),
    payload: { quantity: 0 },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().items, []);
  await app.close();
});

test('PUT for an unknown product is 404', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({
    method: 'PUT',
    url: '/api/cart/items/NOPE',
    headers: as(app),
    payload: { quantity: 1 },
  });
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().error.code, 'NOT_FOUND');
  await app.close();
});

test('PUT rejects bad bodies with 400 and operator objects never reach the data layer', async () => {
  // The layer is changed before the app is built: the app copies its functions at build time.
  const layer = createInMemoryDataLayer({ products: sampleProducts() });
  let calls = 0;
  const real = layer.carts.setItem;
  layer.carts.setItem = async (...args) => {
    calls++;
    return real(...args);
  };
  const { app } = await buildTestApp({ dataLayer: layer });
  for (const payload of [
    {},
    { quantity: -1 },
    { quantity: 100 },
    { quantity: 1.5 },
    { quantity: 'two' },
    { quantity: { $gt: 0 } },
  ]) {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/cart/items/P0',
      headers: as(app),
      payload,
    });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    assert.equal(res.json().error.code, 'VALIDATION');
  }
  assert.equal(calls, 0);
  await app.close();
});

test('a cart holds at most 100 different products, but existing lines can still change', async () => {
  const lines = Array.from({ length: 100 }, (_, i) => ({
    productId: i === 0 ? 'P0' : `GONE${i}`,
    quantity: 1,
  }));
  const { app } = await buildTestApp({
    seed: {
      products: sampleProducts(),
      carts: [{ _id: ALICE, items: lines, updatedAt: new Date() }],
    },
  });
  const full = await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P1',
    headers: as(app),
    payload: { quantity: 1 },
  });
  assert.equal(full.statusCode, 400);
  assert.match(full.json().error.message, /at most 100/);
  const change = await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P0',
    headers: as(app),
    payload: { quantity: 3 },
  });
  assert.equal(change.statusCode, 200);
  assert.equal(change.json().items[0].quantity, 3);
  await app.close();
});

test('items whose product is gone are listed as unavailable and left out of the totals', async () => {
  const { app } = await buildTestApp({
    seed: {
      products: sampleProducts(),
      carts: [
        {
          _id: ALICE,
          items: [
            { productId: 'P0', quantity: 1 },
            { productId: 'GONE', quantity: 4 },
          ],
          updatedAt: new Date(),
        },
      ],
    },
  });
  const cart = (await app.inject({ url: '/api/cart', headers: as(app) })).json();
  assert.deepEqual(cart.unavailable, ['GONE']);
  assert.equal(cart.items.length, 1);
  assert.equal(cart.subtotalMinor, 500);
  await app.close();
});

test('DELETE item removes one line and DELETE cart clears everything', async () => {
  const { app } = await buildTestApp();
  await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P0',
    headers: as(app),
    payload: { quantity: 1 },
  });
  await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P1',
    headers: as(app),
    payload: { quantity: 1 },
  });
  const one = await app.inject({ method: 'DELETE', url: '/api/cart/items/P0', headers: as(app) });
  assert.deepEqual(
    one.json().items.map((/** @type {any} */ i) => i.productId),
    ['P1'],
  );
  const none = await app.inject({ method: 'DELETE', url: '/api/cart', headers: as(app) });
  assert.equal(none.statusCode, 200);
  assert.deepEqual(none.json().items, []);
  await app.close();
});

test('carts are per user', async () => {
  const { app } = await buildTestApp();
  await app.inject({
    method: 'PUT',
    url: '/api/cart/items/P0',
    headers: as(app, ALICE),
    payload: { quantity: 1 },
  });
  const bob = (await app.inject({ url: '/api/cart', headers: as(app, BOB) })).json();
  assert.deepEqual(bob.items, []);
  await app.close();
});

test('a data-layer failure returns the 500 envelope', async () => {
  const layer = createInMemoryDataLayer({ products: sampleProducts() });
  layer.carts.get = async () => {
    throw new DataLayerError('INTERNAL', 'mongodb://user:secret@host exploded');
  };
  const { app } = await buildTestApp({ dataLayer: layer });
  const res = await app.inject({ url: '/api/cart', headers: as(app) });
  assert.equal(res.statusCode, 500);
  assert.equal(res.json().error.code, 'INTERNAL');
  assert.equal(res.json().error.message, 'Internal server error');
  assert.ok(res.json().error.requestId);
  assert.ok(!res.body.includes('secret'));
  await app.close();
});

test('an unavailable database is a 503', async () => {
  const layer = createInMemoryDataLayer({ products: sampleProducts() });
  layer.carts.clear = async () => {
    throw new DataLayerError('UNAVAILABLE', 'database unavailable');
  };
  const { app } = await buildTestApp({ dataLayer: layer });
  const res = await app.inject({ method: 'DELETE', url: '/api/cart', headers: as(app) });
  assert.equal(res.statusCode, 503);
  await app.close();
});
