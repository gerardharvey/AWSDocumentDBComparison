// @ts-check
// Tests for the embedding subset rule, the embedded text, the hash and the concurrency pool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BSON } from 'mongodb';
import {
  isEmbeddable,
  buildEmbeddingText,
  computeEmbeddingHash,
  forEachConcurrent,
  documentDbVectorIndexCommand,
  atlasVectorIndexDefinition,
  documentDbTextIndex,
  asBsonDoubles,
} from '../src/index.js';

const rule = { minRating: 3, minReviews: 50 };
const base = {
  _id: 'B0001',
  name: 'Echo Dot',
  description: 'Echo Dot',
  category: 'Smart Speakers',
  rating: 4.5,
  attributes: {
    productUrl: 'https://x/dp/B0001',
    reviews: 120,
    isBestSeller: false,
    boughtInLastMonth: 7,
  },
};

test('isEmbeddable applies the rating and review floors', () => {
  assert.equal(isEmbeddable(base, rule), true);
  assert.equal(isEmbeddable({ ...base, rating: 3 }, rule), true);
  assert.equal(isEmbeddable({ ...base, rating: 2.9 }, rule), false);
  assert.equal(isEmbeddable({ ...base, attributes: { reviews: 49 } }, rule), false);
  assert.equal(isEmbeddable({ ...base, attributes: { reviews: 50 } }, rule), true);
});

test('isEmbeddable rejects products with no rating, even with a zero floor', () => {
  const unrated = /** @type {any} */ ({ ...base });
  delete unrated.rating;
  assert.equal(isEmbeddable(unrated, { minRating: 0, minReviews: 0 }), false);
});

test('buildEmbeddingText is deterministic, skips the duplicate description and the URL', () => {
  const text = buildEmbeddingText(base);
  assert.equal(
    text,
    'Name: Echo Dot\nCategory: Smart Speakers\nAttributes: boughtInLastMonth: 7; isBestSeller: false; reviews: 120',
  );
  assert.equal(buildEmbeddingText({ ...base }), text);
});

test('buildEmbeddingText includes brand, sub-category and a distinct description when present', () => {
  const text = buildEmbeddingText({
    ...base,
    brand: 'Amazon',
    subCategory: 'Alexa',
    description: 'Smart speaker with clock',
    attributes: {},
  });
  assert.equal(
    text,
    'Name: Echo Dot\nBrand: Amazon\nCategory: Smart Speakers > Alexa\nDescription: Smart speaker with clock',
  );
});

test('computeEmbeddingHash changes with model, dimension and text', () => {
  const h = computeEmbeddingHash('voyage-4', 1024, 'a');
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, computeEmbeddingHash('voyage-4', 1024, 'b'));
  assert.notEqual(h, computeEmbeddingHash('voyage-4', 512, 'a'));
  assert.notEqual(h, computeEmbeddingHash('voyage-3', 1024, 'a'));
});

test('forEachConcurrent never exceeds the limit and processes every item', async () => {
  let active = 0;
  let peak = 0;
  /** @type {number[]} */
  const seen = [];
  await forEachConcurrent([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    seen.push(n);
    active--;
  });
  assert.equal(peak, 3);
  assert.deepEqual(seen.sort(), [1, 2, 3, 4, 5, 6, 7]);
});

test('forEachConcurrent rejects with the first error and starts no more work', async () => {
  /** @type {number[]} */
  const started = [];
  await assert.rejects(
    forEachConcurrent([1, 2, 3, 4, 5, 6], 1, async (n) => {
      started.push(n);
      if (n === 2) throw new Error('boom');
    }),
    /boom/,
  );
  assert.deepEqual(started, [1, 2]);
});

test('DocumentDB vector index command carries the HNSW options and rejects efConstruction below 2m', () => {
  const cmd = documentDbVectorIndexCommand({
    collection: 'products',
    dimensions: 1024,
    m: 16,
    efConstruction: 64,
  });
  assert.deepEqual(/** @type {any} */ (cmd).indexes[0].vectorOptions, {
    type: 'hnsw',
    dimensions: 1024,
    similarity: 'cosine',
    m: 16,
    efConstruction: 64,
  });
  assert.throws(
    () =>
      documentDbVectorIndexCommand({
        collection: 'products',
        dimensions: 1024,
        m: 16,
        efConstruction: 31,
      }),
    /at least 2 x/,
  );
  assert.equal(/** @type {any} */ (atlasVectorIndexDefinition(1024)).fields[0].numDimensions, 1024);
});

test('DocumentDB text index weights at most three fields, leaving description at the default weight of 1', () => {
  const { key, options } = documentDbTextIndex();
  assert.deepEqual(Object.keys(key), ['name', 'description', 'brand', 'category']);
  assert.deepEqual(options.weights, { name: 10, brand: 5, category: 3 });
  assert.ok(Object.keys(options.weights).length <= 3);
});

test('asBsonDoubles stores whole-number elements as doubles, so the array is not mixed int/double', () => {
  const vector = [0.25, 0, -1, 1, 0.5];
  // Without the helper the driver writes 0, -1 and 1 as Int32: DocumentDB rejects that as "Invalid type for vector".
  const plain = BSON.deserialize(BSON.serialize({ v: vector }), { promoteValues: false });
  assert.deepEqual(
    /** @type {any[]} */ (plain.v).map((x) => x._bsontype),
    ['Double', 'Int32', 'Int32', 'Int32', 'Double'],
  );
  const fixed = BSON.deserialize(BSON.serialize({ v: asBsonDoubles(vector) }), {
    promoteValues: false,
  });
  assert.ok(/** @type {any[]} */ (fixed.v).every((x) => x._bsontype === 'Double'));
  assert.deepEqual(
    BSON.deserialize(BSON.serialize({ v: asBsonDoubles(vector) })).v,
    vector,
    'values are unchanged',
  );
});
