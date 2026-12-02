// @ts-check
// Tests for POST /api/checkout: pricing on the server, mock payment, stock conflicts and the failure paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DataLayerError, createInMemoryDataLayer } from '@poc/data-layer-core';
import { buildTestApp, authHeader, sampleProducts } from '../helpers.js';

const ALICE = 'a'.repeat(24);
const address = {
  name: 'Ada Lovelace',
  line1: '1 Analytical Way',
  city: 'London',
  postcode: 'N1 1AA',
  country: 'GB',
};
const good = {
  shippingAddress: address,
  payment: { method: 'mock', cardNumber: '4242424242424242' },
};

/** @param {import('fastify').FastifyInstance} app */
const as = (app) => authHeader(app, { sub: ALICE });

/**
 * Seed with P0 x2 (500 each) and P1 x1 (600) in ALICE's cart.
 * @param {any[]} [products]
 */
function seedWithCart(products = sampleProducts()) {
  return {
    products,
    carts: [
      {
        _id: ALICE,
        items: [
          { productId: 'P0', quantity: 2 },
          { productId: 'P1', quantity: 1 },
        ],
        updatedAt: new Date(),
      },
    ],
  };
}

/**
 * App whose user has the seeded cart.
 * @param {Parameters<typeof buildTestApp>[0]} [extra]
 */
async function appWithCart(extra) {
  return buildTestApp({ seed: seedWithCart(), ...extra });
}

/**
 * A layer with the cart seeded, changed before the app is built (the app copies its functions at build time).
 * @param {(layer: ReturnType<typeof createInMemoryDataLayer>) => void} change
 */
async function appWithChangedLayer(change) {
  const layer = createInMemoryDataLayer(seedWithCart());
  change(layer);
  return buildTestApp({ dataLayer: layer });
}

/** @param {any} layer */
const stockOf = (layer) =>
  Object.fromEntries(
    [...layer._state.products.values()].map((/** @type {any} */ p) => [p._id, p.stock]),
  );

test('checkout needs a token', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({ method: 'POST', url: '/api/checkout', payload: good });
  assert.equal(res.statusCode, 401);
  await app.close();
});

test('success: 201, prices from the server, stock decremented, cart cleared, no card in the response', async () => {
  const { app, layer } = await appWithCart();
  const res = await app.inject({
    method: 'POST',
    url: '/api/checkout',
    headers: as(app),
    payload: good,
  });
  assert.equal(res.statusCode, 201);
  const order = res.json();
  assert.deepEqual(order.items, [
    { productId: 'P0', name: 'Product 0 rocket', priceMinor: 500, quantity: 2 },
    { productId: 'P1', name: 'Product 1 spade', priceMinor: 600, quantity: 1 },
  ]);
  assert.equal(order.subtotalMinor, 1600);
  assert.equal(order.shippingMinor, 399);
  assert.equal(order.totalMinor, 1999);
  assert.equal(order.status, 'placed');
  assert.equal(order.userId, ALICE);
  assert.deepEqual(order.shippingAddress, address);
  assert.ok(!res.body.includes('4242'));
  assert.ok(!res.body.includes('cardNumber'));
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.equal(stockOf(layer).P0, 8);
  assert.equal(stockOf(layer).P1, 9);
  assert.deepEqual((await layer.carts.get(ALICE)).items, []);
  await app.close();
});

test('the declined test card returns 402 and places nothing', async () => {
  let placed = 0;
  const { app, layer } = await appWithChangedLayer((l) => {
    const real = l.orders.placeFromCart;
    l.orders.placeFromCart = async (...args) => {
      placed++;
      return real(...args);
    };
  });
  const res = await app.inject({
    method: 'POST',
    url: '/api/checkout',
    headers: as(app),
    payload: { ...good, payment: { method: 'mock', cardNumber: '4000000000000002' } },
  });
  assert.equal(res.statusCode, 402);
  assert.equal(res.json().error.code, 'PAYMENT_DECLINED');
  assert.equal(placed, 0);
  assert.equal(stockOf(layer).P0, 10);
  assert.equal((await layer.carts.get(ALICE)).items.length, 2);
  await app.close();
});

test('insufficient stock is a 409 naming the items, and cart and stock are unchanged', async () => {
  const products = sampleProducts();
  products[1].stock = 0;
  const { app, layer } = await appWithCart({ seed: seedWithCart(products) });
  const res = await app.inject({
    method: 'POST',
    url: '/api/checkout',
    headers: as(app),
    payload: good,
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error.code, 'INSUFFICIENT_STOCK');
  assert.deepEqual(res.json().error.details.itemIds, ['P1']);
  assert.equal(stockOf(layer).P0, 10);
  assert.equal((await layer.carts.get(ALICE)).items.length, 2);
  assert.deepEqual(await layer.orders.listForUser(ALICE), []);
  await app.close();
});

test('an empty cart is a 400', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/checkout',
    headers: as(app),
    payload: good,
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error.code, 'VALIDATION');
  await app.close();
});

test('invalid bodies are 400 and never reach the data layer', async () => {
  let placed = 0;
  const { app } = await appWithChangedLayer((l) => {
    l.orders.placeFromCart = async () => {
      placed++;
      throw new Error('should not be called');
    };
  });
  const bodies = [
    {},
    { shippingAddress: address },
    { payment: good.payment },
    { ...good, shippingAddress: { ...address, postcode: '' } },
    { ...good, shippingAddress: { name: 'x' } },
    { ...good, payment: { method: 'paypal', cardNumber: '4242424242424242' } },
    { ...good, payment: { method: 'mock', cardNumber: '4242' } },
    { ...good, payment: { method: 'mock', cardNumber: 'abcdabcdabcdabcd' } },
    { ...good, payment: { method: 'mock', cardNumber: { $ne: '1' } } },
    { ...good, shippingAddress: { ...address, name: { $gt: '' } } },
  ];
  for (const payload of bodies) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/checkout',
      headers: as(app),
      payload,
    });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  assert.equal(placed, 0);
  await app.close();
});

test('unknown keys in the address are rejected, so operator keys cannot be smuggled into the order', async () => {
  const { app, layer } = await appWithCart();
  for (const extra of [{ $where: '1' }, { extra: 'x' }]) {
    const payload = { ...good, shippingAddress: { ...address, ...extra } };
    const res = await app.inject({
      method: 'POST',
      url: '/api/checkout',
      headers: as(app),
      payload,
    });
    assert.equal(res.statusCode, 400);
  }
  assert.equal(layer._state.orders.size, 0);
  await app.close();
});

test('a client-supplied price is rejected, and the order is priced from the database', async () => {
  const { app } = await appWithCart();
  const payload = {
    ...good,
    subtotalMinor: 1,
    items: [{ productId: 'P0', priceMinor: 1, quantity: 1 }],
  };
  const rejected = await app.inject({
    method: 'POST',
    url: '/api/checkout',
    headers: as(app),
    payload,
  });
  assert.equal(rejected.statusCode, 400);
  const res = await app.inject({
    method: 'POST',
    url: '/api/checkout',
    headers: as(app),
    payload: good,
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.json().subtotalMinor, 1600);
  await app.close();
});

test('a data-layer failure returns the 500 envelope without driver text', async () => {
  const { app } = await appWithChangedLayer((l) => {
    l.orders.placeFromCart = async () => {
      throw new DataLayerError('INTERNAL', 'transaction exploded at mongodb://u:secret@h');
    };
  });
  const res = await app.inject({
    method: 'POST',
    url: '/api/checkout',
    headers: as(app),
    payload: good,
  });
  assert.equal(res.statusCode, 500);
  assert.equal(res.json().error.message, 'Internal server error');
  assert.ok(!res.body.includes('secret'));
  await app.close();
});
