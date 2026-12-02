// @ts-check
// Tests for verification helpers, the vector query pipelines and Atlas index polling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vectorsEqual, overlapCount } from '../src/verify.js';
import { nearestIdsPipeline } from '../src/vector-query.js';
import { ensureAtlasSearchIndex } from '../src/indexes.js';

test('vectorsEqual needs exactly the same numbers', () => {
  assert.equal(vectorsEqual([0.1, 0.2], [0.1, 0.2]), true);
  assert.equal(vectorsEqual([0.1, 0.2], [0.1, 0.2000000001]), false);
  assert.equal(vectorsEqual([0.1], [0.1, 0.2]), false);
  assert.equal(vectorsEqual(undefined, [0.1]), false);
});

test('overlapCount ignores order', () => {
  assert.equal(overlapCount(['a', 'b', 'c'], ['c', 'x', 'a']), 2);
  assert.equal(overlapCount([], ['a']), 0);
});

test('vector pipelines use each database own syntax with the same candidate setting', () => {
  const atlas = /** @type {any} */ (
    nearestIdsPipeline('mongodb', [0.5, 1.5], { limit: 10, candidates: 150 })
  );
  assert.deepEqual(atlas[0].$vectorSearch, {
    index: 'products_vector',
    path: 'embedding',
    queryVector: [0.5, 1.5],
    numCandidates: 150,
    limit: 10,
  });
  const docdb = /** @type {any} */ (
    nearestIdsPipeline('documentdb', [0.5, 1.5], { limit: 10, candidates: 150 })
  );
  assert.deepEqual(docdb[0].$search.vectorSearch, {
    vector: [0.5, 1.5],
    path: 'embedding',
    similarity: 'cosine',
    k: 10,
    efSearch: 150,
  });
});

/**
 * Fake collection whose index list plays back statuses, one per listSearchIndexes call.
 * @param {any[][]} statuses
 */
function fakeSearchCollection(statuses) {
  /** @type {object[]} */
  const created = [];
  return {
    created,
    listSearchIndexes: () => ({
      toArray: async () => (statuses.length > 1 ? statuses.shift() : statuses[0]) ?? [],
    }),
    createSearchIndex: async (/** @type {object} */ spec) => void created.push(spec),
  };
}
const spec = {
  name: 'products_vector',
  type: /** @type {const} */ ('vectorSearch'),
  definition: {},
};
const base = {
  dimension: 1024,
  m: 16,
  efConstruction: 64,
  candidates: 150,
  timeoutMs: 60_000,
  pollMs: 1,
  sleep: async () => {},
};

test('Atlas: creates a missing index and polls until queryable', async () => {
  const c = fakeSearchCollection([
    [],
    [],
    [{ status: 'BUILDING', queryable: false }],
    [{ status: 'READY', queryable: true }],
  ]);
  const r = await ensureAtlasSearchIndex(c, spec, base);
  assert.equal(c.created.length, 1);
  assert.equal(r.existed, false);
  assert.equal(r.queryable, true);
});

test('Atlas: an existing index is not recreated and is flagged as existing', async () => {
  const c = fakeSearchCollection([[{ status: 'READY', queryable: true }]]);
  const r = await ensureAtlasSearchIndex(c, spec, base);
  assert.equal(c.created.length, 0);
  assert.equal(r.existed, true);
});

test('Atlas: a failed build throws with the server detail', async () => {
  const c = fakeSearchCollection([[], [{ status: 'FAILED', statusDetail: 'bad definition' }]]);
  await assert.rejects(ensureAtlasSearchIndex(c, spec, base), /failed to build: bad definition/);
});

test('Atlas: gives up at the timeout', async () => {
  const c = fakeSearchCollection([[{ status: 'BUILDING', queryable: false }]]);
  await assert.rejects(
    ensureAtlasSearchIndex(c, spec, { ...base, timeoutMs: -1 }),
    /not queryable after/,
  );
});
