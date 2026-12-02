// @ts-check
// Tests for POST /api/products, PATCH /api/products/:id and PATCH /api/products (admin only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryDataLayer } from '@poc/data-layer-core';
import { authHeader, buildTestApp, sampleProducts } from '../helpers.js';

const newProduct = {
  _id: 'BENCH-1',
  name: 'Bench product',
  category: 'Toys',
  priceMinor: 1299,
  stock: 5,
};

/** @param {import('fastify').FastifyInstance} app */
const admin = (app) => authHeader(app, { roles: ['admin'] });

test('create requires authentication and the admin role', async () => {
  const { app } = await buildTestApp();
  const anon = await app.inject({ method: 'POST', url: '/api/products', payload: newProduct });
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.json().error.code, 'UNAUTHORIZED');
  const customer = await app.inject({
    method: 'POST',
    url: '/api/products',
    payload: newProduct,
    headers: authHeader(app),
  });
  assert.equal(customer.statusCode, 403);
  // Auth is checked before the body, so an invalid body without a token is still 401.
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/products', payload: {} })).statusCode,
    401,
  );
  await app.close();
});

test('creates a product: 201, Location header, defaults and no embedding', async () => {
  const { app, layer } = await buildTestApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/products',
    payload: newProduct,
    headers: admin(app),
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.headers.location, '/api/products/BENCH-1');
  const p = res.json();
  assert.equal(p._id, 'BENCH-1');
  assert.equal(p.categorySlug, 'toys');
  assert.equal(p.currency, 'GBP');
  assert.ok(!res.body.includes('embedding'));
  assert.ok(layer._state.products.has('BENCH-1'));
  assert.equal(res.headers['x-data-layer'], 'mongodb');
  assert.match(String(res.headers['server-timing']), /^db;dur=/);
  await app.close();
});

test('creating an existing id returns 409', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/products',
    payload: { ...newProduct, _id: 'P1' },
    headers: admin(app),
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error.code, 'CONFLICT');
  await app.close();
});

test('create validates the body with 400', async () => {
  const { app } = await buildTestApp();
  for (const payload of [
    {},
    { ...newProduct, priceMinor: 0 },
    { ...newProduct, priceMinor: 1.5 },
    { ...newProduct, name: '' },
    { ...newProduct, stock: -1 },
    { ...newProduct, rating: 9 },
    { ...newProduct, attributes: { nested: { a: 1 } } },
    { name: 'no id', category: 'Toys', priceMinor: 100 },
  ]) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/products',
      payload,
      headers: admin(app),
    });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    assert.equal(res.json().error.code, 'VALIDATION');
  }
  await app.close();
});

test('create rejects operator keys and a client-supplied embedding', async () => {
  const { app, layer } = await buildTestApp();
  const withOperator = await app.inject({
    method: 'POST',
    url: '/api/products',
    payload: { ...newProduct, attributes: { $where: 'x' } },
    headers: admin(app),
  });
  assert.equal(withOperator.statusCode, 400);
  const topLevel = await app.inject({
    method: 'POST',
    url: '/api/products',
    payload: { ...newProduct, $set: { a: 1 } },
    headers: admin(app),
  });
  assert.equal(topLevel.statusCode, 400);
  const sneaky = await app.inject({
    method: 'POST',
    url: '/api/products',
    payload: { ...newProduct, embedding: [1, 2, 3] },
    headers: admin(app),
  });
  assert.equal(sneaky.statusCode, 400);
  assert.equal(layer._state.products.has('BENCH-1'), false);
  await app.close();
});

test('patch one product: increments stock and sets fields', async () => {
  const { app } = await buildTestApp();
  const inc = await app.inject({
    method: 'PATCH',
    url: '/api/products/P1',
    payload: { inc: { stock: -3 } },
    headers: admin(app),
  });
  assert.equal(inc.statusCode, 200);
  assert.equal(inc.json().stock, 7);
  const set = await app.inject({
    method: 'PATCH',
    url: '/api/products/P1',
    payload: { set: { priceMinor: 999, attributes: { promo: true } } },
    headers: admin(app),
  });
  assert.equal(set.json().priceMinor, 999);
  assert.equal(set.json().attributes.promo, true);
  assert.equal(set.json().attributes.reviews, 101, 'attributes are merged, not replaced');
  assert.ok(!set.body.includes('embedding'));
  await app.close();
});

test('changing search fields marks the embedding stale; price changes do not', async () => {
  const { app, layer } = await buildTestApp();
  await app.inject({
    method: 'PATCH',
    url: '/api/products/P1',
    payload: { set: { priceMinor: 999 } },
    headers: admin(app),
  });
  assert.notEqual(layer._state.products.get('P1').embeddingStale, true);
  await app.inject({
    method: 'PATCH',
    url: '/api/products/P1',
    payload: { set: { name: 'Renamed' } },
    headers: admin(app),
  });
  assert.equal(layer._state.products.get('P1').embeddingStale, true);
  await app.close();
});

test('patch one product: auth, 404 and validation', async () => {
  const { app } = await buildTestApp();
  const url = '/api/products/P1';
  assert.equal(
    (await app.inject({ method: 'PATCH', url, payload: { inc: { stock: 1 } } })).statusCode,
    401,
  );
  assert.equal(
    (
      await app.inject({
        method: 'PATCH',
        url,
        payload: { inc: { stock: 1 } },
        headers: authHeader(app),
      })
    ).statusCode,
    403,
  );
  const missing = await app.inject({
    method: 'PATCH',
    url: '/api/products/NOPE',
    payload: { inc: { stock: 1 } },
    headers: admin(app),
  });
  assert.equal(missing.statusCode, 404);
  for (const payload of [
    {},
    { set: {} },
    { set: { priceMinor: -5 } },
    { inc: { priceMinor: 1 } },
    { set: { stock: 1 }, inc: { stock: 1 } },
    { set: { _id: 'X' } },
  ]) {
    const res = await app.inject({ method: 'PATCH', url, payload, headers: admin(app) });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  await app.close();
});

test('patch rejects operator injection', async () => {
  const { app } = await buildTestApp();
  const res = await app.inject({
    method: 'PATCH',
    url: '/api/products/P1',
    payload: { $set: { stock: 0 } },
    headers: admin(app),
  });
  assert.equal(res.statusCode, 400);
  const nested = await app.inject({
    method: 'PATCH',
    url: '/api/products/P1',
    payload: { set: { attributes: { $gt: 1 } } },
    headers: admin(app),
  });
  assert.equal(nested.statusCode, 400);
  await app.close();
});

test('bulk update changes every matching product and reports counts', async () => {
  const { app, layer } = await buildTestApp();
  const res = await app.inject({
    method: 'PATCH',
    url: '/api/products',
    payload: {
      filter: { category: 'toys' },
      changes: { set: { attributes: { promo: 'spring' } } },
    },
    headers: admin(app),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { matched: 4, modified: 4 });
  assert.equal(layer._state.products.get('P0').attributes.promo, 'spring');
  assert.equal(layer._state.products.get('P1').attributes.promo, undefined);
  const again = await app.inject({
    method: 'PATCH',
    url: '/api/products',
    payload: {
      filter: { category: 'toys' },
      changes: { set: { attributes: { promo: 'spring' } } },
    },
    headers: admin(app),
  });
  assert.deepEqual(again.json(), { matched: 4, modified: 0 });
  await app.close();
});

test('bulk update rejects an empty or missing filter', async () => {
  const { app } = await buildTestApp();
  const changes = { set: { stock: 1 } };
  for (const payload of [
    { filter: {}, changes },
    { changes },
    { filter: { category: 'toys' } },
    { filter: { unknownField: 1 }, changes },
  ]) {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/products',
      payload,
      headers: admin(app),
    });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  await app.close();
});

test('bulk update requires admin and rejects operator injection', async () => {
  const { app } = await buildTestApp();
  const payload = { filter: { category: 'toys' }, changes: { set: { stock: 1 } } };
  assert.equal(
    (await app.inject({ method: 'PATCH', url: '/api/products', payload })).statusCode,
    401,
  );
  assert.equal(
    (await app.inject({ method: 'PATCH', url: '/api/products', payload, headers: authHeader(app) }))
      .statusCode,
    403,
  );
  const injected = await app.inject({
    method: 'PATCH',
    url: '/api/products',
    payload: { filter: { category: { $ne: 'x' } }, changes: { set: { stock: 0 } } },
    headers: admin(app),
  });
  assert.equal(injected.statusCode, 400);
  const keyed = await app.inject({
    method: 'PATCH',
    url: '/api/products',
    payload: { filter: { $or: [{ category: 'toys' }] }, changes: { set: { stock: 0 } } },
    headers: admin(app),
  });
  assert.equal(keyed.statusCode, 400);
  await app.close();
});

test('data-layer failures return the 500 envelope', async () => {
  const layer = createInMemoryDataLayer({ products: sampleProducts() });
  layer.products.insertOne = async () => {
    throw new Error('boom');
  };
  layer.products.updateOne = async () => {
    throw new Error('boom');
  };
  layer.products.updateMany = async () => {
    throw new Error('boom');
  };
  const { app } = await buildTestApp({ dataLayer: layer });
  const headers = admin(app);
  const results = await Promise.all([
    app.inject({ method: 'POST', url: '/api/products', payload: newProduct, headers }),
    app.inject({
      method: 'PATCH',
      url: '/api/products/P1',
      payload: { inc: { stock: 1 } },
      headers,
    }),
    app.inject({
      method: 'PATCH',
      url: '/api/products',
      payload: { filter: { category: 'toys' }, changes: { set: { stock: 1 } } },
      headers,
    }),
  ]);
  for (const res of results) {
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().error.code, 'INTERNAL');
  }
  await app.close();
});
