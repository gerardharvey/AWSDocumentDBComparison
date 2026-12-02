// @ts-check
// The data-layer contract suite. Every implementation (and the in-memory fake) must pass it, which is what makes
// them interchangeable. It uses node:test, so a file that calls runContractSuite runs under `node --test` or alone.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DataLayerError } from '../src/errors.js';

export const DIMENSION = 1024;

/**
 * @typedef {object} ContractHarness
 * @property {import('../src/types.js').DataLayer} layer The layer under test, not yet connected.
 * @property {(collection: 'products' | 'categories', docs: any[]) => Promise<void>} insertRaw Put documents (including
 *   embeddings, which the interface cannot write) straight into the store.
 * @property {() => Promise<void>} cleanup Close the layer and drop the throwaway database.
 */

/**
 * @typedef {object} ContractOptions
 * @property {boolean} [search] Run text search tests. Default true.
 * @property {boolean} [vector] Run vector search tests. Default true.
 * @property {number} [eventuallyMs] How long search results may lag writes (Atlas Search is eventually consistent). Default 0.
 */

/**
 * A deterministic 1024-number vector with a spike at `seed`, so each seed has its own direction.
 * @param {number} seed
 * @returns {number[]}
 */
export function makeVector(seed) {
  return Array.from(
    { length: DIMENSION },
    (_, i) => Math.sin(seed * 12.9898 + i * 0.37) + (i === seed % DIMENSION ? 3 : 0),
  );
}

const hex = () => randomBytes(12).toString('hex');
const CATEGORIES = [
  ['Toys', 'toys'],
  ['Garden & Patio', 'garden-and-patio'],
  ['Hi-Fi Speakers', 'hi-fi-speakers'],
];
const WORDS = ['rocket', 'spade', 'speaker'];

/**
 * Twelve seed products C-0..C-11, three categories, prices 500 + 100 * i pence, with embeddings.
 * @returns {any[]}
 */
function seedProducts() {
  return Array.from({ length: 12 }, (_, i) => ({
    _id: `C-${i}`,
    name: `Contract ${WORDS[i % 3]} ${i}`,
    description: `Contract ${WORDS[i % 3]} ${i}`,
    category: CATEGORIES[i % 3][0],
    categorySlug: CATEGORIES[i % 3][1],
    priceMinor: 500 + i * 100,
    currency: 'GBP',
    imageUrl: `https://img/${i}.jpg`,
    rating: 4,
    stock: 10,
    attributes: { reviews: 100 + i },
    createdAt: new Date(Date.UTC(2024, 0, 1 + i)),
    updatedAt: new Date(Date.UTC(2024, 0, 1 + i)),
    embedding: makeVector(i),
    embeddingStale: false,
  }));
}

/**
 * Retry an assertion until it passes or the time runs out.
 * @param {() => Promise<void>} fn
 * @param {number} ms
 * @returns {Promise<void>}
 */
async function eventually(fn, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (Date.now() >= deadline) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

/**
 * Assert a promise rejects with a DataLayerError of the given code.
 * @param {Promise<unknown>} promise
 * @param {string} code
 * @returns {Promise<DataLayerError>}
 */
async function rejectsWith(promise, code) {
  try {
    await promise;
  } catch (err) {
    assert.ok(
      err instanceof DataLayerError,
      `expected DataLayerError, got ${/** @type {Error} */ (err)?.name}: ${/** @type {Error} */ (err)?.message}`,
    );
    assert.equal(err.code, code);
    return err;
  }
  assert.fail(`expected a ${code} error but the call succeeded`);
}

/**
 * @param {any} product
 * @returns {void}
 */
function assertNoEmbedding(product) {
  for (const key of ['embedding', 'embeddingHash', 'embeddingModel', 'embeddingDim']) {
    assert.equal(key in product, false, `${key} must never be returned`);
  }
}

const SCRAM = { salt: 'c2FsdA==', iterations: 4096, storedKey: 'c3RvcmVk', serverKey: 'c2VydmVy' };
const ADDRESS = {
  name: 'A Person',
  line1: '1 High Street',
  city: 'London',
  postcode: 'N1 1AA',
  country: 'GB',
};

/**
 * Register the contract tests for one implementation.
 * @param {string} name Implementation name, used in the suite title.
 * @param {() => Promise<ContractHarness>} createLayer Builds a layer on a throwaway database.
 * @param {ContractOptions} [options]
 * @returns {void}
 */
export function runContractSuite(name, createLayer, options = {}) {
  const { search = true, vector = true, eventuallyMs = 0 } = options;

  describe(`data layer contract: ${name}`, () => {
    /** @type {ContractHarness} */
    let h;
    /** @type {import('../src/types.js').DataLayer} */
    let layer;

    before(async () => {
      h = await createLayer();
      layer = h.layer;
      if (!search && !vector && '_ensureSearchIndexes' in layer) {
        // Plain MongoDB has no search indexes; the rest of ensureIndexes still runs.
        /** @type {any} */ (layer)._ensureSearchIndexes = async () => {};
      }
      await layer.connect();
      await layer.ensureIndexes();
      await h.insertRaw('products', seedProducts());
      await h.insertRaw(
        'categories',
        CATEGORIES.map(([n, slug]) => ({ _id: slug, name: n, productCount: 4 })),
      );
    });
    after(async () => {
      await h?.cleanup();
    });

    describe('connection', () => {
      test('ping reports a latency and describe names the database', async () => {
        const p = await layer.ping();
        assert.equal(typeof p.latencyMs, 'number');
        const d = await layer.describe();
        assert.equal(typeof d.name, 'string');
        assert.ok(d.name.length > 0);
        assert.equal(typeof d.serverVersion, 'string');
      });

      test('ensureIndexes can be run again', async () => {
        await layer.ensureIndexes();
      });
    });

    describe('products: reads', () => {
      test('findById returns the product without any embedding field', async () => {
        const p = await layer.products.findById('C-3');
        assert.ok(p);
        assert.equal(p._id, 'C-3');
        assert.equal(p.categorySlug, 'toys');
        assert.equal(p.priceMinor, 800);
        assert.ok(p.createdAt instanceof Date);
        assertNoEmbedding(p);
      });

      test('findById returns null for an unknown id', async () => {
        assert.equal(await layer.products.findById('NOPE'), null);
      });

      test('find filters by category and pages with hasMore', async () => {
        const first = await layer.products.find(
          { category: 'toys' },
          { page: 1, pageSize: 3, sort: 'priceAsc' },
        );
        assert.deepEqual(
          first.items.map((p) => p._id),
          ['C-0', 'C-3', 'C-6'],
        );
        assert.equal(first.hasMore, true);
        assert.equal(first.page, 1);
        assert.equal(first.pageSize, 3);
        const second = await layer.products.find(
          { category: 'toys' },
          { page: 2, pageSize: 3, sort: 'priceAsc' },
        );
        assert.deepEqual(
          second.items.map((p) => p._id),
          ['C-9'],
        );
        assert.equal(second.hasMore, false);
        first.items.forEach(assertNoEmbedding);
      });

      test('find sorts by price, name and newest', async () => {
        const ids = async (/** @type {any} */ sort) =>
          (await layer.products.find({ category: 'toys' }, { sort })).items.map((p) => p._id);
        assert.deepEqual(await ids('priceAsc'), ['C-0', 'C-3', 'C-6', 'C-9']);
        assert.deepEqual(await ids('priceDesc'), ['C-9', 'C-6', 'C-3', 'C-0']);
        assert.deepEqual(await ids('newest'), ['C-9', 'C-6', 'C-3', 'C-0']);
        assert.deepEqual(await ids('nameAsc'), ['C-0', 'C-3', 'C-6', 'C-9']);
      });

      test('find filters by price range, stock and ids', async () => {
        const range = await layer.products.find(
          { category: 'toys', minPriceMinor: 700, maxPriceMinor: 1100 },
          { sort: 'priceAsc' },
        );
        assert.deepEqual(
          range.items.map((p) => p._id),
          ['C-3', 'C-6'],
        );
        const byIds = await layer.products.find(
          { ids: ['C-1', 'C-2', 'MISSING'] },
          { sort: 'priceAsc' },
        );
        assert.deepEqual(
          byIds.items.map((p) => p._id),
          ['C-1', 'C-2'],
        );
        const inStock = await layer.products.find({ category: 'toys', inStock: true });
        assert.equal(inStock.items.length, 4);
        assert.equal(
          (await layer.products.find({ category: 'toys', inStock: false })).items.length,
          0,
        );
      });

      test('find caps pageSize at 100', async () => {
        assert.equal((await layer.products.find({}, { pageSize: 500 })).pageSize, 100);
      });

      test('find rejects unknown filters, bad sorts and operator keys', async () => {
        await rejectsWith(layer.products.find(/** @type {any} */ ({ nope: 1 })), 'VALIDATION');
        await rejectsWith(
          layer.products.find({}, { sort: /** @type {any} */ ('random') }),
          'VALIDATION',
        );
        await rejectsWith(
          layer.products.find(/** @type {any} */ ({ category: { $ne: null } })),
          'VALIDATION',
        );
        await rejectsWith(layer.products.find(/** @type {any} */ ({ $where: '1' })), 'VALIDATION');
        await rejectsWith(layer.products.find({}, { page: 0 }), 'VALIDATION');
      });
    });

    describe('products: writes', () => {
      test('insertOne stores defaults and returns the product', async () => {
        const p = await layer.products.insertOne({
          _id: 'NEW-1',
          name: 'Brand new thing',
          category: 'Garden & Patio',
          priceMinor: 1234,
        });
        assert.equal(p.categorySlug, 'garden-and-patio');
        assert.equal(p.currency, 'GBP');
        assert.equal(p.stock, 0);
        assert.deepEqual((await layer.products.findById('NEW-1'))?.name, 'Brand new thing');
      });

      test('insertOne reports CONFLICT for an existing id', async () => {
        await rejectsWith(
          layer.products.insertOne({ _id: 'C-1', name: 'x', category: 'Toys', priceMinor: 100 }),
          'CONFLICT',
        );
      });

      test('insertOne rejects invalid input, operator keys and client-supplied embeddings', async () => {
        await rejectsWith(
          layer.products.insertOne(/** @type {any} */ ({ _id: 'X', name: 'x', category: 'Toys' })),
          'VALIDATION',
        );
        await rejectsWith(
          layer.products.insertOne(
            /** @type {any} */ ({
              _id: 'X',
              name: 'x',
              category: 'Toys',
              priceMinor: 100,
              $set: {},
            }),
          ),
          'VALIDATION',
        );
        await rejectsWith(
          layer.products.insertOne(
            /** @type {any} */ ({
              _id: 'X',
              name: 'x',
              category: 'Toys',
              priceMinor: 100,
              embedding: [1],
            }),
          ),
          'VALIDATION',
        );
        await rejectsWith(
          layer.products.insertOne(
            /** @type {any} */ ({
              _id: 'X',
              name: 'x',
              category: 'Toys',
              priceMinor: 100,
              attributes: { 'a.b': 1 },
            }),
          ),
          'VALIDATION',
        );
      });

      test('updateOne changing a search field marks the embedding stale and sets updatedAt', async () => {
        await layer.products.insertOne({
          _id: 'UPD-1',
          name: 'Before',
          category: 'Toys',
          priceMinor: 500,
          stock: 5,
        });
        await h.insertRaw('products', []);
        const before = await layer.products.findById('UPD-1');
        const p = await layer.products.updateOne('UPD-1', { set: { name: 'After' } });
        assert.equal(p?.name, 'After');
        assert.equal(p?.embeddingStale, true);
        assert.ok(p && before && p.updatedAt.getTime() >= before.updatedAt.getTime());
        assertNoEmbedding(p);
      });

      test('updateOne changing only price or stock leaves the embedding fresh', async () => {
        const p = await layer.products.updateOne('C-4', { set: { priceMinor: 999 }, inc: {} });
        assert.equal(p?.priceMinor, 999);
        assert.notEqual(p?.embeddingStale, true);
        const q = await layer.products.updateOne('C-4', { inc: { stock: -3 } });
        assert.equal(q?.stock, 7);
        assert.notEqual(q?.embeddingStale, true);
      });

      test('updateOne changing the category also changes the slug', async () => {
        await layer.products.insertOne({
          _id: 'UPD-2',
          name: 'Mover',
          category: 'Toys',
          priceMinor: 500,
        });
        const p = await layer.products.updateOne('UPD-2', { set: { category: 'Hi-Fi Speakers' } });
        assert.equal(p?.categorySlug, 'hi-fi-speakers');
        assert.equal(p?.embeddingStale, true);
      });

      test('updateOne merges attributes key by key', async () => {
        const p = await layer.products.updateOne('C-5', {
          set: { attributes: { promo: 'spring' } },
        });
        assert.equal(p?.attributes?.promo, 'spring');
        assert.equal(p?.attributes?.reviews, 105, 'existing attributes are kept');
      });

      test('updateOne returns null for an unknown id', async () => {
        assert.equal(await layer.products.updateOne('NOPE', { set: { priceMinor: 100 } }), null);
      });

      test('updateOne rejects operators, unknown fields and empty changes', async () => {
        await rejectsWith(
          layer.products.updateOne('C-1', /** @type {any} */ ({ $set: { priceMinor: 1 } })),
          'VALIDATION',
        );
        await rejectsWith(
          layer.products.updateOne('C-1', /** @type {any} */ ({ set: { embedding: [1] } })),
          'VALIDATION',
        );
        await rejectsWith(
          layer.products.updateOne('C-1', /** @type {any} */ ({ set: { _id: 'other' } })),
          'VALIDATION',
        );
        await rejectsWith(
          layer.products.updateOne('C-1', /** @type {any} */ ({ set: { name: { $gt: '' } } })),
          'VALIDATION',
        );
        await rejectsWith(layer.products.updateOne('C-1', { set: {} }), 'VALIDATION');
        await rejectsWith(
          layer.products.updateOne('C-1', /** @type {any} */ ({ inc: { priceMinor: 1 } })),
          'VALIDATION',
        );
      });

      test('updateMany updates every match and reports counts', async () => {
        for (let i = 0; i < 3; i++) {
          await layer.products.insertOne({
            _id: `BULK-${i}`,
            name: `Bulk ${i}`,
            category: 'Bulk Things',
            priceMinor: 300,
            stock: 5,
          });
        }
        const r = await layer.products.updateMany(
          { category: 'bulk-things' },
          { set: { attributes: { promo: 'sale' } }, inc: { stock: 2 } },
        );
        assert.equal(r.matched, 3);
        assert.ok(r.modified >= 1 && r.modified <= 3);
        const after = await layer.products.find({ category: 'bulk-things' });
        assert.ok(after.items.every((p) => p.attributes?.promo === 'sale' && p.stock === 7));
        assert.deepEqual(
          await layer.products.updateMany({ category: 'no-such-category' }, { set: { stock: 1 } }),
          { matched: 0, modified: 0 },
        );
      });

      test('updateMany refuses an empty filter and operator keys', async () => {
        await rejectsWith(layer.products.updateMany({}, { set: { stock: 0 } }), 'VALIDATION');
        await rejectsWith(
          layer.products.updateMany(/** @type {any} */ ({ category: { $ne: 'x' } }), {
            set: { stock: 0 },
          }),
          'VALIDATION',
        );
      });
    });

    describe('categories', () => {
      test('list returns slug, name and count sorted by slug', async () => {
        const list = await layer.categories.list();
        const toys = list.find((c) => c._id === 'toys');
        assert.equal(toys?.name, 'Toys');
        assert.equal(typeof toys?.productCount, 'number');
        const slugs = list.map((c) => c._id);
        assert.deepEqual(slugs, [...slugs].sort());
      });
    });

    describe('text search', { skip: !search }, () => {
      test('finds products by word, ranks name matches, and never returns the embedding', async () => {
        await eventually(async () => {
          const { items } = await layer.products.textSearch('spade');
          assert.ok(items.length >= 4, `got ${items.length}`);
          assert.ok(items.every((p) => p.name.includes('spade')));
          items.forEach(assertNoEmbedding);
        }, eventuallyMs);
      });

      test('respects limit and the category filter', async () => {
        await eventually(async () => {
          const limited = await layer.products.textSearch('contract', { limit: 2 });
          assert.equal(limited.items.length, 2);
          const filtered = await layer.products.textSearch('contract', {
            category: 'toys',
            limit: 50,
          });
          assert.ok(filtered.items.length >= 4);
          assert.ok(filtered.items.every((p) => p.categorySlug === 'toys'));
        }, eventuallyMs);
      });

      test('returns nothing for words that match no product', async () => {
        await eventually(async () => {
          assert.deepEqual((await layer.products.textSearch('qqqzzzxxx')).items, []);
        }, eventuallyMs);
      });

      test('rejects an empty query and a bad limit', async () => {
        await rejectsWith(layer.products.textSearch('   '), 'VALIDATION');
        await rejectsWith(layer.products.textSearch('x', { limit: 0 }), 'VALIDATION');
        await rejectsWith(layer.products.textSearch('x', { limit: 1000 }), 'VALIDATION');
      });
    });

    describe('vector search', { skip: !vector }, () => {
      test('returns the nearest product first and never the embedding', async () => {
        await eventually(async () => {
          const { items } = await layer.products.vectorSearch(makeVector(3), { limit: 5 });
          assert.ok(items.length >= 1);
          assert.equal(items[0]._id, 'C-3');
          items.forEach(assertNoEmbedding);
        }, eventuallyMs);
      });

      test('respects limit and the category filter', async () => {
        await eventually(async () => {
          const limited = await layer.products.vectorSearch(makeVector(2), { limit: 3 });
          assert.ok(limited.items.length <= 3 && limited.items.length >= 1);
          const filtered = await layer.products.vectorSearch(makeVector(1), {
            limit: 3,
            category: 'garden-and-patio',
          });
          assert.ok(filtered.items.length >= 1);
          assert.ok(filtered.items.every((p) => p.categorySlug === 'garden-and-patio'));
          assert.equal(filtered.items[0]._id, 'C-1');
        }, eventuallyMs);
      });

      test('rejects a malformed vector and a bad candidates value', async () => {
        await rejectsWith(layer.products.vectorSearch(/** @type {any} */ ('nope')), 'VALIDATION');
        await rejectsWith(layer.products.vectorSearch([]), 'VALIDATION');
        await rejectsWith(layer.products.vectorSearch([NaN]), 'VALIDATION');
        await rejectsWith(
          layer.products.vectorSearch(makeVector(1), { candidates: 0 }),
          'VALIDATION',
        );
      });
    });

    describe('users', () => {
      test('create, findByEmail (case-insensitive) and findById', async () => {
        const id = hex();
        const u = await layer.users.create({
          _id: id,
          email: '  Ada@Example.COM ',
          name: 'Ada',
          roles: ['customer'],
          scram: SCRAM,
        });
        assert.equal(u._id, id);
        assert.equal(u.email, 'ada@example.com');
        assert.deepEqual(u.addresses, []);
        assert.ok(u.createdAt instanceof Date);
        assert.deepEqual((await layer.users.findByEmail('ADA@example.com'))?.scram, SCRAM);
        assert.equal((await layer.users.findById(id))?.name, 'Ada');
      });

      test('a duplicate email is a CONFLICT', async () => {
        await layer.users.create({
          email: 'dup@example.com',
          name: 'One',
          roles: ['customer'],
          scram: SCRAM,
        });
        await rejectsWith(
          layer.users.create({
            email: 'DUP@example.com',
            name: 'Two',
            roles: ['customer'],
            scram: SCRAM,
          }),
          'CONFLICT',
        );
      });

      test('unknown users are null, including malformed ids', async () => {
        assert.equal(await layer.users.findByEmail('nobody@example.com'), null);
        assert.equal(await layer.users.findById(hex()), null);
        assert.equal(await layer.users.findById('not-an-id'), null);
        assert.equal(await layer.users.update(hex(), { name: 'x' }), null);
      });

      test('update changes name, addresses and lastLoginAt', async () => {
        const u = await layer.users.create({
          email: 'upd@example.com',
          name: 'Old',
          roles: ['admin'],
          scram: SCRAM,
        });
        const when = new Date('2025-01-02T03:04:05.000Z');
        const updated = await layer.users.update(u._id, {
          name: 'New',
          addresses: [ADDRESS],
          lastLoginAt: when,
        });
        assert.equal(updated?.name, 'New');
        assert.deepEqual(updated?.addresses, [ADDRESS]);
        assert.equal(updated?.lastLoginAt?.getTime(), when.getTime());
        assert.deepEqual(updated?.roles, ['admin']);
      });

      test('create and update reject bad input', async () => {
        await rejectsWith(
          layer.users.create({ email: 'bad', name: 'x', roles: ['customer'], scram: SCRAM }),
          'VALIDATION',
        );
        await rejectsWith(
          layer.users.create({
            email: 'r@example.com',
            name: 'x',
            roles: /** @type {any} */ (['root']),
            scram: SCRAM,
          }),
          'VALIDATION',
        );
        await rejectsWith(
          layer.users.create({
            _id: 'zzz',
            email: 'i@example.com',
            name: 'x',
            roles: ['customer'],
            scram: SCRAM,
          }),
          'VALIDATION',
        );
        const u = await layer.users.create({
          email: 'v@example.com',
          name: 'x',
          roles: ['customer'],
          scram: SCRAM,
        });
        await rejectsWith(
          layer.users.update(u._id, /** @type {any} */ ({ roles: ['admin'] })),
          'VALIDATION',
        );
        await rejectsWith(
          layer.users.update(u._id, /** @type {any} */ ({ email: 'other@example.com' })),
          'VALIDATION',
        );
      });
    });

    describe('carts', () => {
      test('a user with no cart gets an empty one', async () => {
        const id = hex();
        const cart = await layer.carts.get(id);
        assert.equal(cart._id, id);
        assert.deepEqual(cart.items, []);
      });

      test('setItem adds, updates, and removes at quantity 0', async () => {
        const id = hex();
        let cart = await layer.carts.setItem(id, 'C-1', 2);
        assert.deepEqual(cart.items, [{ productId: 'C-1', quantity: 2 }]);
        cart = await layer.carts.setItem(id, 'C-2', 1);
        cart = await layer.carts.setItem(id, 'C-1', 5);
        assert.deepEqual(
          [...cart.items].sort((a, b) => (a.productId < b.productId ? -1 : 1)),
          [
            { productId: 'C-1', quantity: 5 },
            { productId: 'C-2', quantity: 1 },
          ],
        );
        cart = await layer.carts.setItem(id, 'C-1', 0);
        assert.deepEqual(cart.items, [{ productId: 'C-2', quantity: 1 }]);
        assert.ok(cart.updatedAt instanceof Date);
      });

      test('removeItem and clear', async () => {
        const id = hex();
        await layer.carts.setItem(id, 'C-1', 1);
        await layer.carts.setItem(id, 'C-2', 1);
        assert.deepEqual((await layer.carts.removeItem(id, 'C-1')).items, [
          { productId: 'C-2', quantity: 1 },
        ]);
        assert.deepEqual((await layer.carts.clear(id)).items, []);
        assert.deepEqual((await layer.carts.get(id)).items, []);
      });

      test('rejects an unknown product, a bad quantity and a malformed user id', async () => {
        const id = hex();
        await rejectsWith(layer.carts.setItem(id, 'NOPE', 1), 'NOT_FOUND');
        await rejectsWith(layer.carts.setItem(id, 'C-1', 100), 'VALIDATION');
        await rejectsWith(layer.carts.setItem(id, 'C-1', -1), 'VALIDATION');
        await rejectsWith(layer.carts.setItem(id, 'C-1', 1.5), 'VALIDATION');
        await rejectsWith(layer.carts.get('not-an-id'), 'VALIDATION');
      });
    });

    describe('orders', () => {
      /**
       * @param {string} id
       * @param {number} priceMinor
       * @param {number} stock
       */
      const product = (id, priceMinor, stock) =>
        layer.products.insertOne({
          _id: id,
          name: `Order ${id}`,
          category: 'Order Things',
          priceMinor,
          stock,
        });

      test('placeFromCart prices from the database, takes stock, clears the cart and totals with shipping', async () => {
        await product('ORD-A', 500, 5);
        await product('ORD-B', 600, 5);
        const user = hex();
        await layer.carts.setItem(user, 'ORD-A', 2);
        await layer.carts.setItem(user, 'ORD-B', 1);
        await layer.products.updateOne('ORD-A', { set: { priceMinor: 550 } }); // price changes after the item was added
        const order = await layer.orders.placeFromCart(user, ADDRESS);
        assert.equal(order.userId, user);
        assert.equal(order.status, 'placed');
        assert.equal(order.subtotalMinor, 2 * 550 + 600);
        assert.equal(order.shippingMinor, 399);
        assert.equal(order.totalMinor, 1700 + 399);
        assert.equal(order.currency, 'GBP');
        assert.deepEqual(order.shippingAddress, ADDRESS);
        const lineA = order.items.find((i) => i.productId === 'ORD-A');
        assert.deepEqual(lineA, {
          productId: 'ORD-A',
          name: 'Order ORD-A',
          priceMinor: 550,
          quantity: 2,
        });
        assert.equal((await layer.products.findById('ORD-A'))?.stock, 3);
        assert.equal((await layer.products.findById('ORD-B'))?.stock, 4);
        assert.deepEqual((await layer.carts.get(user)).items, []);
        assert.equal((await layer.orders.get(user, order._id))?.totalMinor, order.totalMinor);
        assert.deepEqual(
          (await layer.orders.listForUser(user)).map((o) => o._id),
          [order._id],
        );
      });

      test('orders at or above the free-shipping threshold ship free', async () => {
        await product('ORD-C', 2500, 5);
        const user = hex();
        await layer.carts.setItem(user, 'ORD-C', 2);
        const order = await layer.orders.placeFromCart(user, ADDRESS);
        assert.equal(order.subtotalMinor, 5000);
        assert.equal(order.shippingMinor, 0);
        assert.equal(order.totalMinor, 5000);
      });

      test('an empty cart is a VALIDATION error and creates no order', async () => {
        const user = hex();
        await rejectsWith(layer.orders.placeFromCart(user, ADDRESS), 'VALIDATION');
        assert.deepEqual(await layer.orders.listForUser(user), []);
      });

      test('a shortage aborts everything: no stock taken, no order, cart kept, short ids reported', async () => {
        await product('ORD-D', 400, 5);
        await product('ORD-E', 400, 1);
        const user = hex();
        await layer.carts.setItem(user, 'ORD-D', 2);
        await layer.carts.setItem(user, 'ORD-E', 3);
        const err = await rejectsWith(
          layer.orders.placeFromCart(user, ADDRESS),
          'INSUFFICIENT_STOCK',
        );
        assert.deepEqual(err.details.itemIds, ['ORD-E']);
        assert.equal(
          (await layer.products.findById('ORD-D'))?.stock,
          5,
          'the in-stock item is untouched',
        );
        assert.equal((await layer.products.findById('ORD-E'))?.stock, 1);
        assert.deepEqual(await layer.orders.listForUser(user), []);
        assert.equal((await layer.carts.get(user)).items.length, 2);
      });

      test('concurrent checkouts never oversell', async () => {
        await product('ORD-F', 300, 3);
        const users = Array.from({ length: 6 }, hex);
        for (const u of users) await layer.carts.setItem(u, 'ORD-F', 1);
        const results = await Promise.allSettled(
          users.map((u) => layer.orders.placeFromCart(u, ADDRESS)),
        );
        const ok = results.filter((r) => r.status === 'fulfilled');
        const failed = /** @type {PromiseRejectedResult[]} */ (
          results.filter((r) => r.status === 'rejected')
        );
        assert.equal(ok.length, 3);
        assert.ok(
          failed.every(
            (r) => r.reason instanceof DataLayerError && r.reason.code === 'INSUFFICIENT_STOCK',
          ),
        );
        assert.equal((await layer.products.findById('ORD-F'))?.stock, 0);
      });

      test('orders belong to their user', async () => {
        await product('ORD-G', 300, 5);
        const owner = hex();
        await layer.carts.setItem(owner, 'ORD-G', 1);
        const order = await layer.orders.placeFromCart(owner, ADDRESS);
        assert.equal(await layer.orders.get(hex(), order._id), null);
        assert.equal(await layer.orders.get(owner, hex()), null);
        assert.equal(await layer.orders.get(owner, 'not-an-id'), null);
        assert.deepEqual(await layer.orders.listForUser(hex()), []);
      });

      test('listForUser returns newest first', async () => {
        await product('ORD-H', 300, 9);
        const user = hex();
        const ids = [];
        for (let i = 0; i < 3; i++) {
          await layer.carts.setItem(user, 'ORD-H', 1);
          ids.push((await layer.orders.placeFromCart(user, ADDRESS))._id);
          await new Promise((r) => setTimeout(r, 5));
        }
        assert.deepEqual(
          (await layer.orders.listForUser(user)).map((o) => o._id),
          ids.reverse(),
        );
      });
    });

    describe('auth challenges', () => {
      /** @param {string} id @param {number} ttlMs */
      const challenge = (id, ttlMs) => ({
        _id: id,
        email: 'a@example.com',
        clientFirstBare: 'n=a,r=abc',
        serverFirst: 'r=abcdef,s=c2FsdA==,i=4096',
        expiresAt: new Date(Date.now() + ttlMs),
      });

      test('consume returns the challenge once and then null', async () => {
        await layer.authChallenges.create(challenge('ch-1', 60_000));
        const c = await layer.authChallenges.consume('ch-1');
        assert.equal(c?.clientFirstBare, 'n=a,r=abc');
        assert.equal(c?.serverFirst, 'r=abcdef,s=c2FsdA==,i=4096');
        assert.ok(c?.expiresAt instanceof Date);
        assert.equal(await layer.authChallenges.consume('ch-1'), null);
      });

      test('unknown and expired challenges are null', async () => {
        assert.equal(await layer.authChallenges.consume('missing'), null);
        await layer.authChallenges.create(challenge('ch-2', -1000));
        assert.equal(await layer.authChallenges.consume('ch-2'), null);
      });

      test('concurrent consumes let exactly one caller win', async () => {
        await layer.authChallenges.create(challenge('ch-3', 60_000));
        const results = await Promise.all(
          Array.from({ length: 5 }, () => layer.authChallenges.consume('ch-3')),
        );
        assert.equal(results.filter(Boolean).length, 1);
      });
    });
  });
}
