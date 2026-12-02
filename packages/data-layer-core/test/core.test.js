// @ts-check
// Unit tests for the query builders, error mapping, pricing and validation helpers (no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DataLayerError,
  mapDriverError,
  buildProductQuery,
  buildProductSort,
  buildProductUpdate,
  buildNewProduct,
  normalizePaging,
  isEmptyFilter,
  computeShippingMinor,
  assertNoOperatorKeys,
  checkNewUser,
  checkVector,
  isHexId,
} from '../src/index.js';

const code = (/** @type {() => unknown} */ fn) => {
  try {
    fn();
  } catch (e) {
    return e instanceof DataLayerError ? e.code : 'OTHER';
  }
  return 'NONE';
};

test('buildProductQuery maps each filter to a fixed database filter', () => {
  assert.deepEqual(
    buildProductQuery({
      category: 'toys',
      brand: 'Acme',
      minPriceMinor: 100,
      maxPriceMinor: 900,
      inStock: true,
      ids: ['a', 'b'],
    }),
    {
      categorySlug: 'toys',
      brand: 'Acme',
      priceMinor: { $gte: 100, $lte: 900 },
      stock: { $gt: 0 },
      _id: { $in: ['a', 'b'] },
    },
  );
  assert.deepEqual(buildProductQuery({}), {});
});

test('buildProductQuery rejects operators, unknown keys and wrong types', () => {
  assert.equal(
    code(() => buildProductQuery(/** @type {any} */ ({ $where: 'x' }))),
    'VALIDATION',
  );
  assert.equal(
    code(() => buildProductQuery(/** @type {any} */ ({ category: { $ne: 1 } }))),
    'VALIDATION',
  );
  assert.equal(
    code(() => buildProductQuery(/** @type {any} */ ({ unknown: 1 }))),
    'VALIDATION',
  );
  assert.equal(
    code(() => buildProductQuery({ minPriceMinor: 1.5 })),
    'VALIDATION',
  );
  assert.equal(
    code(() => buildProductQuery(/** @type {any} */ ({ inStock: 'yes' }))),
    'VALIDATION',
  );
  assert.equal(
    code(() => buildProductQuery(/** @type {any} */ ({ ids: 'a' }))),
    'VALIDATION',
  );
  assert.equal(
    code(() => buildProductQuery(/** @type {any} */ ('x'))),
    'VALIDATION',
  );
});

test('isEmptyFilter and buildProductSort and normalizePaging', () => {
  assert.equal(isEmptyFilter({}), true);
  assert.equal(isEmptyFilter({ category: undefined }), true);
  assert.equal(isEmptyFilter({ category: 'toys' }), false);
  assert.deepEqual(buildProductSort('priceDesc'), { priceMinor: -1, _id: 1 });
  assert.equal(
    code(() => buildProductSort('nope')),
    'VALIDATION',
  );
  assert.deepEqual(normalizePaging({ page: 3, pageSize: 500 }), {
    page: 3,
    pageSize: 100,
    skip: 200,
  });
  assert.equal(
    code(() => normalizePaging({ page: 0 })),
    'VALIDATION',
  );
});

test('buildProductUpdate marks search-affecting changes stale, sets updatedAt and the slug', () => {
  const now = new Date(0);
  assert.deepEqual(buildProductUpdate({ set: { name: 'New' } }, now), {
    $set: { name: 'New', embeddingStale: true, updatedAt: now },
  });
  assert.deepEqual(buildProductUpdate({ set: { priceMinor: 5 }, inc: { stock: -1 } }, now), {
    $set: { priceMinor: 5, updatedAt: now },
    $inc: { stock: -1 },
  });
  const cat = /** @type {any} */ (buildProductUpdate({ set: { category: 'Garden & Patio' } }, now));
  assert.equal(cat.$set.categorySlug, 'garden-and-patio');
  assert.equal(cat.$set.embeddingStale, true);
  assert.deepEqual(buildProductUpdate({ set: { attributes: { promo: 'x' } } }, now), {
    $set: { 'attributes.promo': 'x', updatedAt: now },
  });
});

test('buildProductUpdate rejects operators, unknown fields, empties and bad values', () => {
  for (const bad of [
    {},
    { set: {} },
    { $set: { a: 1 } },
    { set: { embedding: [1] } },
    { set: { _id: 'x' } },
    { set: { name: { $gt: '' } } },
    { set: { priceMinor: 0 } },
    { set: { stock: -1 } },
    { set: { rating: 6 } },
    { set: { attributes: { 'a.b': 1 } } },
    { set: { attributes: { a: { b: 1 } } } },
    { inc: { priceMinor: 1 } },
    { set: { stock: 1 }, inc: { stock: 1 } },
  ]) {
    assert.equal(
      code(() => buildProductUpdate(/** @type {any} */ (bad))),
      'VALIDATION',
      JSON.stringify(bad),
    );
  }
});

test('buildNewProduct applies defaults and whitelists fields', () => {
  const now = new Date(0);
  const p = buildNewProduct(
    { _id: 'N1', name: 'Thing', category: 'Hi-Fi Speakers', priceMinor: 100, attributes: { a: 1 } },
    now,
  );
  assert.deepEqual(p, {
    _id: 'N1',
    name: 'Thing',
    category: 'Hi-Fi Speakers',
    categorySlug: 'hi-fi-speakers',
    priceMinor: 100,
    currency: 'GBP',
    stock: 0,
    createdAt: now,
    updatedAt: now,
    attributes: { a: 1 },
  });
  assert.equal(
    code(() =>
      buildNewProduct(
        /** @type {any} */ ({ _id: 'N1', name: 'x', category: 'c', priceMinor: 1, embedding: [] }),
      ),
    ),
    'VALIDATION',
  );
  assert.equal(
    code(() => buildNewProduct(/** @type {any} */ ({ name: 'x', category: 'c', priceMinor: 1 }))),
    'VALIDATION',
  );
});

test('assertNoOperatorKeys finds a $ key at any depth', () => {
  assert.equal(
    code(() => assertNoOperatorKeys({ a: [{ b: { $x: 1 } }] })),
    'VALIDATION',
  );
  assert.equal(
    code(() => assertNoOperatorKeys({ a: { b: 1 } })),
    'NONE',
  );
});

test('mapDriverError converts driver errors and hides their text', () => {
  const dup = mapDriverError(Object.assign(new Error('E11000 mongodb://u:p@h'), { code: 11000 }));
  assert.equal(dup.code, 'CONFLICT');
  assert.ok(!dup.message.includes('mongodb://'));
  assert.equal(
    mapDriverError(Object.assign(new Error('x'), { name: 'MongoNetworkError' })).code,
    'UNAVAILABLE',
  );
  assert.equal(mapDriverError(new Error('secret')).code, 'INTERNAL');
  const own = new DataLayerError('NOT_FOUND', 'nope');
  assert.equal(mapDriverError(own), own);
});

test('computeShippingMinor charges below the threshold and is free at or above it', () => {
  assert.equal(computeShippingMinor(4999), 399);
  assert.equal(computeShippingMinor(5000), 0);
  assert.equal(computeShippingMinor(0), 0);
});

test('validation helpers', () => {
  assert.equal(isHexId('a'.repeat(24)), true);
  assert.equal(isHexId('xyz'), false);
  assert.equal(checkVector([1, 2], undefined, 150), 150);
  assert.equal(
    code(() => checkVector([1, 2], 5000, 150)),
    'VALIDATION',
  );
  const scram = { salt: 's', iterations: 1, storedKey: 'a', serverKey: 'b' };
  assert.equal(
    checkNewUser({ email: ' A@B.C ', name: ' N ', roles: ['admin'], scram }).email,
    'a@b.c',
  );
  assert.equal(
    code(() => checkNewUser({ email: 'a@b.c', name: 'n', roles: [], scram })),
    'VALIDATION',
  );
});
