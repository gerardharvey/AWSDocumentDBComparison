// @ts-check
// Tests for writing a batch of embeddings with retries, using a scripted fake collection (no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeEmbeddingBatch, buildEmbeddingUpdate } from '../src/write-batch.js';

const entries = [
  { id: 'A', hash: 'h1', embedding: [0.5, 1.5] },
  { id: 'B', hash: 'h2', embedding: [3, 4] },
];
const opts = {
  model: 'voyage-4',
  dimension: 2,
  writeConcern: { w: 'majority' },
  sleep: async () => {},
  random: () => 1,
};

/** @param {(Error | { matchedCount: number })[]} script */
function fakeCollection(script) {
  /** @type {{ ops: any[], options: any }[]} */
  const calls = [];
  return {
    calls,
    bulkWrite: async (/** @type {any[]} */ ops, /** @type {any} */ options) => {
      calls.push({ ops, options });
      const next = script.shift();
      if (next instanceof Error) throw next;
      return /** @type {{ matchedCount: number }} */ (next);
    },
  };
}

test('buildEmbeddingUpdate sets the vector, model, dimension, hash and clears the stale flag', () => {
  assert.deepEqual(buildEmbeddingUpdate(entries[0], { model: 'voyage-4', dimension: 2 }), {
    updateOne: {
      filter: { _id: 'A' },
      update: {
        $set: {
          embedding: [0.5, 1.5],
          embeddingModel: 'voyage-4',
          embeddingDim: 2,
          embeddingHash: 'h1',
          embeddingStale: false,
        },
      },
    },
  });
});

test('writes unordered with the given write concern and counts matches', async () => {
  const c = fakeCollection([{ matchedCount: 2 }]);
  const r = await writeEmbeddingBatch(c, entries, opts);
  assert.deepEqual(r, { matched: 2, missing: 0, failed: 0, retries: 0, errors: [] });
  assert.deepEqual(c.calls[0].options, { ordered: false, writeConcern: { w: 'majority' } });
  assert.equal(c.calls[0].ops.length, 2);
});

test('reports products that are not in the collection', async () => {
  const r = await writeEmbeddingBatch(fakeCollection([{ matchedCount: 1 }]), entries, opts);
  assert.equal(r.matched, 1);
  assert.equal(r.missing, 1);
});

test('retries transient errors and then succeeds', async () => {
  const transient = Object.assign(new Error('socket closed'), { name: 'MongoNetworkError' });
  const c = fakeCollection([transient, transient, { matchedCount: 2 }]);
  const r = await writeEmbeddingBatch(c, entries, opts);
  assert.equal(r.retries, 2);
  assert.equal(r.matched, 2);
  assert.equal(c.calls.length, 3);
});

test('gives up after maxRetries and marks the batch failed without throwing', async () => {
  const transient = Object.assign(new Error('socket closed'), { name: 'MongoNetworkError' });
  const c = fakeCollection([transient, transient, transient]);
  const r = await writeEmbeddingBatch(c, entries, { ...opts, maxRetries: 2 });
  assert.equal(r.failed, 2);
  assert.equal(r.retries, 2);
  assert.match(r.errors[0], /socket closed/);
});

test('does not retry a non-transient error', async () => {
  const c = fakeCollection([new Error('bad update')]);
  const r = await writeEmbeddingBatch(c, entries, opts);
  assert.equal(r.failed, 2);
  assert.equal(r.retries, 0);
  assert.equal(c.calls.length, 1);
});
