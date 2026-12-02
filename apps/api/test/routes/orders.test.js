// @ts-check
// Tests for the order history routes: listing, paging, reading one order and keeping users apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DataLayerError, createInMemoryDataLayer } from '@poc/data-layer-core';
import { buildTestApp, authHeader, sampleProducts } from '../helpers.js';

const ALICE = 'a'.repeat(24);
const BOB = 'b'.repeat(24);
const address = { name: 'Ada', line1: '1 Way', city: 'London', postcode: 'N1', country: 'GB' };

/**
 * @param {string} id
 * @param {string} userId
 * @param {number} day
 */
const order = (id, userId, day) => ({
  _id: id,
  userId,
  items: [{ productId: 'P0', name: 'Product 0 rocket', priceMinor: 500, quantity: 1 }],
  subtotalMinor: 500,
  shippingMinor: 399,
  totalMinor: 899,
  currency: 'GBP',
  shippingAddress: address,
  status: /** @type {const} */ ('placed'),
  createdAt: new Date(Date.UTC(2024, 5, day)),
});
const hex = (/** @type {number} */ n) => n.toString(16).padStart(24, '0');

async function seeded() {
  const orders = [
    order(hex(1), ALICE, 1),
    order(hex(2), ALICE, 3),
    order(hex(3), ALICE, 2),
    order(hex(4), BOB, 5),
  ];
  return buildTestApp({ seed: { products: sampleProducts(), orders } });
}
/** @param {import('fastify').FastifyInstance} app @param {string} [sub] */
const as = (app, sub = ALICE) => authHeader(app, { sub });

test('order routes need a token', async () => {
  const { app } = await seeded();
  for (const url of ['/api/orders', `/api/orders/${hex(1)}`]) {
    assert.equal((await app.inject(url)).statusCode, 401, url);
  }
  await app.close();
});

test('lists only the user’s orders, newest first, in the list envelope', async () => {
  const { app } = await seeded();
  const res = await app.inject({ url: '/api/orders', headers: as(app) });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.deepEqual(
    body.items.map((/** @type {any} */ o) => o._id),
    [hex(2), hex(3), hex(1)],
  );
  assert.equal(body.page, 1);
  assert.equal(body.pageSize, 20);
  assert.equal(body.hasMore, false);
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.match(String(res.headers['server-timing']), /^db;dur=/);
  await app.close();
});

test('a user with no orders gets an empty page', async () => {
  const { app } = await seeded();
  const res = await app.inject({ url: '/api/orders', headers: as(app, 'c'.repeat(24)) });
  assert.deepEqual(res.json(), { items: [], page: 1, pageSize: 20, hasMore: false });
  await app.close();
});

test('paging splits the history and reports hasMore', async () => {
  const { app } = await seeded();
  const first = (await app.inject({ url: '/api/orders?pageSize=2', headers: as(app) })).json();
  assert.equal(first.items.length, 2);
  assert.equal(first.hasMore, true);
  const second = (
    await app.inject({ url: '/api/orders?pageSize=2&page=2', headers: as(app) })
  ).json();
  assert.deepEqual(
    second.items.map((/** @type {any} */ o) => o._id),
    [hex(1)],
  );
  assert.equal(second.hasMore, false);
  await app.close();
});

test('bad paging is a 400', async () => {
  const { app } = await seeded();
  for (const q of ['pageSize=101', 'pageSize=0', 'page=0', 'page=abc', 'sort[$ne]=1']) {
    const res = await app.inject({ url: `/api/orders?${q}`, headers: as(app) });
    assert.ok(res.statusCode === 400 || res.statusCode === 200, q);
    if (!q.startsWith('sort')) assert.equal(res.statusCode, 400, q);
  }
  await app.close();
});

test('reads one of the user’s own orders', async () => {
  const { app } = await seeded();
  const res = await app.inject({ url: `/api/orders/${hex(2)}`, headers: as(app) });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json()._id, hex(2));
  assert.equal(res.json().totalMinor, 899);
  await app.close();
});

test('another user’s order, a missing order and a malformed id are all the same 404', async () => {
  const { app } = await seeded();
  const bodies = [];
  for (const id of [hex(4), hex(99), 'not-an-id', '$ne']) {
    const res = await app.inject({
      url: `/api/orders/${encodeURIComponent(id)}`,
      headers: as(app),
    });
    assert.equal(res.statusCode, 404, id);
    assert.equal(res.json().error.code, 'NOT_FOUND');
    bodies.push(res.json().error.message);
  }
  assert.equal(new Set(bodies).size, 1);
  await app.close();
});

test('a data-layer failure returns the 500 envelope', async () => {
  // The layer is changed before the app is built: the app copies its functions at build time.
  const layer = createInMemoryDataLayer({
    products: sampleProducts(),
    orders: [order(hex(1), ALICE, 1)],
  });
  layer.orders.listForUser = async () => {
    throw new DataLayerError('INTERNAL', 'driver exploded');
  };
  layer.orders.get = async () => {
    throw new DataLayerError('INTERNAL', 'driver exploded');
  };
  const { app } = await buildTestApp({ dataLayer: layer });
  for (const url of ['/api/orders', `/api/orders/${hex(1)}`]) {
    const res = await app.inject({ url, headers: as(app) });
    assert.equal(res.statusCode, 500, url);
    assert.equal(res.json().error.message, 'Internal server error');
  }
  await app.close();
});
