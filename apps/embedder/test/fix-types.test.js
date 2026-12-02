// @ts-check
// Tests for repairing Int32 vector elements with a server-side $merge: the pipeline, the pass logic (fake
// collection), and the real conversion on a throwaway database (live).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Int32, MongoClient } from 'mongodb';
import { fixVectorTypes, buildFixPipeline, INT_ELEMENT_FILTER } from '../src/fix-types.js';

test('the pipeline matches Int32 vectors, converts every element with $toDouble and merges by _id', () => {
  assert.deepEqual(buildFixPipeline('products'), [
    { $match: { embedding: { $elemMatch: { $type: 'int' } } } },
    { $project: { embedding: { $map: { input: '$embedding', in: { $toDouble: '$$this' } } } } },
    { $merge: { into: 'products', on: '_id', whenMatched: 'merge', whenNotMatched: 'discard' } },
  ]);
  assert.deepEqual(buildFixPipeline('products', 5)[1], { $limit: 5 });
});

/**
 * Fake collection: each aggregate() repairs up to `perPass` of the remaining broken products.
 * @param {number} broken
 * @param {number} perPass
 */
function fakeCollection(broken, perPass) {
  const pipelines = /** @type {any[][]} */ ([]);
  return {
    pipelines,
    collectionName: 'products',
    countDocuments: async (/** @type {any} */ filter) => {
      assert.deepEqual(filter, INT_ELEMENT_FILTER);
      return broken;
    },
    aggregate: (/** @type {any[]} */ pipeline) => {
      pipelines.push(pipeline);
      const limit = pipeline.find((s) => s.$limit)?.$limit ?? Infinity;
      broken -= Math.min(broken, perPass, limit);
      return { toArray: async () => [] };
    },
  };
}

test('runs one aggregation when it repairs everything', async () => {
  const c = fakeCollection(10, 100);
  const r = await fixVectorTypes(/** @type {any} */ (c));
  assert.deepEqual(
    { before: r.before, fixed: r.fixed, after: r.after, passes: r.passes },
    { before: 10, fixed: 10, after: 0, passes: 1 },
  );
});

test('repeats up to three passes when products still match, then reports what remains', async () => {
  const c = fakeCollection(10, 2);
  const r = await fixVectorTypes(/** @type {any} */ (c));
  assert.deepEqual(
    { before: r.before, fixed: r.fixed, after: r.after, passes: r.passes },
    { before: 10, fixed: 6, after: 4, passes: 3 },
  );
});

test('does nothing when no product is affected', async () => {
  const c = fakeCollection(0, 5);
  const r = await fixVectorTypes(/** @type {any} */ (c));
  assert.deepEqual(
    { before: r.before, after: r.after, passes: r.passes },
    { before: 0, after: 0, passes: 0 },
  );
  assert.equal(c.pipelines.length, 0);
});

test('a limit runs a single limited pass, for a trial', async () => {
  const c = fakeCollection(10, 100);
  const r = await fixVectorTypes(/** @type {any} */ (c), { limit: 3 });
  assert.equal(r.passes, 1);
  assert.equal(r.after, 7);
  assert.deepEqual(c.pipelines[0][1], { $limit: 3 });
});

const uri = process.env.TEST_MONGODB_URI;
const live = process.env.RUN_LIVE_TESTS === '1' && Boolean(uri);

test(
  'live: $merge converts Int32 elements to doubles in place without changing the numbers',
  { skip: !live },
  async () => {
    const dbName = `embedder_test_${randomBytes(4).toString('hex')}`;
    const client = new MongoClient(String(uri));
    try {
      await client.connect();
      const products = client.db(dbName).collection('products');
      await products.insertMany(
        /** @type {any[]} */ ([
          { _id: 'mixed', name: 'keep me', embedding: [0.25, new Int32(0), new Int32(-1), 0.5] },
          { _id: 'clean', embedding: [0.25, 0.5] },
          { _id: 'none', name: 'no vector' },
        ]),
      );
      const r = await fixVectorTypes(products);
      assert.deepEqual(
        { before: r.before, fixed: r.fixed, after: r.after },
        { before: 1, fixed: 1, after: 0 },
      );
      const raw = await products.findOne(
        { _id: /** @type {any} */ ('mixed') },
        { promoteValues: false },
      );
      const stored = /** @type {any[]} */ (raw ? raw.embedding : []);
      assert.deepEqual(
        stored.map((v) => v._bsontype),
        ['Double', 'Double', 'Double', 'Double'],
      );
      const after = await products.findOne({ _id: /** @type {any} */ ('mixed') });
      assert.deepEqual(after?.embedding, [0.25, 0, -1, 0.5]);
      assert.equal(after?.name, 'keep me', 'other fields are untouched');
      assert.equal(await products.countDocuments(), 3, 'no document was inserted or removed');
    } finally {
      await client.db(dbName).dropDatabase();
      await client.close();
    }
  },
);
