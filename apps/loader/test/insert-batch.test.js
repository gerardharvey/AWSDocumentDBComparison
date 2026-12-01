// @ts-check
// Tests for batch insertion with retries, using a scripted fake collection (no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insertBatchWithRetry } from '../src/insert-batch.js';

/**
 * A collection whose insertMany plays back a script: an Error is thrown, anything else resolves.
 * @param {(Error | undefined)[]} script
 */
function fakeCollection(script) {
  const calls = /** @type {{ docs: unknown[], options: any }[]} */ ([]);
  return {
    calls,
    insertMany: async (/** @type {unknown[]} */ docs, /** @type {any} */ options) => {
      calls.push({ docs, options });
      const next = script.shift();
      if (next) throw next;
      return {};
    },
  };
}

/** @param {number[]} codes */
const bulkError = (codes) =>
  Object.assign(new Error('bulk write failed'), {
    name: 'MongoBulkWriteError',
    writeErrors: codes.map((code) => ({ code, errmsg: `code ${code}` })),
  });
const networkError = () => Object.assign(new Error('socket closed'), { name: 'MongoNetworkError' });

const docs = Array.from({ length: 10 }, (_, i) => ({ _id: `D${i}` }));
const fast = { sleep: async () => {}, random: () => 1 };

test('inserts unordered with majority write concern and reports success', async () => {
  const c = fakeCollection([]);
  const r = await insertBatchWithRetry(c, docs, fast);
  assert.deepEqual(r, { inserted: 10, failed: 0, alreadyPresent: 0, retries: 0, errors: [] });
  assert.deepEqual(c.calls[0].options, { ordered: false, writeConcern: { w: 'majority' } });
});

test('retries a transient failure and then succeeds', async () => {
  const c = fakeCollection([networkError(), networkError(), undefined]);
  const r = await insertBatchWithRetry(c, docs, fast);
  assert.equal(r.retries, 2);
  assert.equal(r.failed, 0);
  assert.equal(r.inserted, 10);
  assert.equal(c.calls.length, 3);
});

test('uses exponential backoff with jitter capped at the maximum', async () => {
  const delays = /** @type {number[]} */ ([]);
  const c = fakeCollection([networkError(), networkError(), networkError(), undefined]);
  await insertBatchWithRetry(c, docs, {
    baseDelayMs: 100,
    maxDelayMs: 350,
    random: () => 1,
    sleep: async (ms) => {
      delays.push(ms);
    },
  });
  assert.deepEqual(delays, [100, 200, 350]);
});

test('gives up after the maximum retries and reports the whole batch as failed', async () => {
  const c = fakeCollection([networkError(), networkError(), networkError(), networkError()]);
  const r = await insertBatchWithRetry(c, docs, { ...fast, maxRetries: 3 });
  assert.equal(r.retries, 3);
  assert.equal(r.failed, 10);
  assert.equal(r.inserted, 0);
  assert.equal(c.calls.length, 4);
  assert.match(r.errors[0], /socket closed/);
});

test('duplicate keys on the first attempt are failures', async () => {
  const c = fakeCollection([bulkError([11000, 11000, 11000])]);
  const r = await insertBatchWithRetry(c, docs, fast);
  assert.equal(r.failed, 3);
  assert.equal(r.inserted, 7);
  assert.equal(r.alreadyPresent, 0);
  assert.equal(r.retries, 0);
});

test('duplicate keys on a retry mean the document is already there, not a failure', async () => {
  const c = fakeCollection([networkError(), bulkError([11000, 11000, 11000, 11000])]);
  const r = await insertBatchWithRetry(c, docs, fast);
  assert.equal(r.failed, 0);
  assert.equal(r.alreadyPresent, 4);
  assert.equal(r.inserted, 10);
  assert.equal(r.retries, 1);
});

test('non-duplicate write errors are failures even on a retry', async () => {
  const c = fakeCollection([networkError(), bulkError([11000, 121, 121])]);
  const r = await insertBatchWithRetry(c, docs, fast);
  assert.equal(r.failed, 2);
  assert.equal(r.alreadyPresent, 1);
  assert.equal(r.inserted, 8);
});

test('copes with a single write error that is not wrapped in an array', async () => {
  const err = Object.assign(new Error('one'), {
    name: 'MongoBulkWriteError',
    writeErrors: { code: 11000 },
  });
  const r = await insertBatchWithRetry(fakeCollection([err]), docs, fast);
  assert.equal(r.failed, 1);
  assert.equal(r.inserted, 9);
});

test('does not retry errors that are not transient', async () => {
  const c = fakeCollection([Object.assign(new Error('not authorized'), { code: 13 })]);
  const r = await insertBatchWithRetry(c, docs, fast);
  assert.equal(r.retries, 0);
  assert.equal(r.failed, 10);
  assert.equal(c.calls.length, 1);
});

test('retries a write concern error', async () => {
  const wc = Object.assign(new Error('wc timeout'), {
    name: 'MongoBulkWriteError',
    writeConcernError: { code: 64 },
    writeErrors: [],
  });
  const c = fakeCollection([wc, undefined]);
  const r = await insertBatchWithRetry(c, docs, fast);
  assert.equal(r.retries, 1);
  assert.equal(r.failed, 0);
});

test('honours a custom write concern', async () => {
  const c = fakeCollection([]);
  await insertBatchWithRetry(c, docs, { ...fast, writeConcern: { w: 1 } });
  assert.deepEqual(c.calls[0].options.writeConcern, { w: 1 });
});
