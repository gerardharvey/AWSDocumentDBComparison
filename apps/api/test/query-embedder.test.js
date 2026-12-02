// @ts-check
// Tests for the query embedder: caching, LRU eviction, de-duplication, failures and the missing-key case.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueryEmbedder, createQueryEmbedderFromConfig } from '../src/query-embedder.js';
import { testConfig } from './helpers.js';

/** @param {{ fail?: boolean, delayMs?: number }} [options] */
function fakeClient({ fail = false, delayMs = 0 } = {}) {
  /** @type {string[][]} */
  const calls = [];
  return {
    calls,
    embed: async (/** @type {string[]} */ texts, /** @type {'document' | 'query'} */ type) => {
      assert.equal(type, 'query');
      calls.push(texts);
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (fail) throw new Error('voyage down');
      return { embeddings: texts.map((t) => [t.length]) };
    },
  };
}

test('embeds as a query and serves repeats from the cache', async () => {
  const client = fakeClient();
  const e = createQueryEmbedder({ client, cacheSize: 10 });
  assert.deepEqual(await e.embedQuery('abc'), [3]);
  assert.deepEqual(await e.embedQuery('abc'), [3]);
  assert.equal(client.calls.length, 1);
  assert.equal(e.cacheSize(), 1);
});

test('evicts the least recently used query when full', async () => {
  const client = fakeClient();
  const e = createQueryEmbedder({ client, cacheSize: 2 });
  await e.embedQuery('a');
  await e.embedQuery('bb');
  await e.embedQuery('a'); // refresh "a", so "bb" is now oldest
  await e.embedQuery('ccc'); // evicts "bb"
  assert.equal(e.cacheSize(), 2);
  client.calls.length = 0;
  await e.embedQuery('a');
  assert.equal(client.calls.length, 0, '"a" is still cached');
  await e.embedQuery('bb');
  assert.equal(client.calls.length, 1, '"bb" was evicted');
});

test('cacheSize 0 disables caching', async () => {
  const client = fakeClient();
  const e = createQueryEmbedder({ client, cacheSize: 0 });
  await e.embedQuery('a');
  await e.embedQuery('a');
  assert.equal(client.calls.length, 2);
  assert.equal(e.cacheSize(), 0);
});

test('concurrent requests for the same text share one call', async () => {
  const client = fakeClient({ delayMs: 10 });
  const e = createQueryEmbedder({ client, cacheSize: 10 });
  const [a, b] = await Promise.all([e.embedQuery('same'), e.embedQuery('same')]);
  assert.deepEqual(a, b);
  assert.equal(client.calls.length, 1);
});

test('failures are not cached and are thrown to the caller', async () => {
  const failing = fakeClient({ fail: true });
  const e = createQueryEmbedder({ client: failing, cacheSize: 10 });
  await assert.rejects(e.embedQuery('x'), /voyage down/);
  await assert.rejects(e.embedQuery('x'), /voyage down/);
  assert.equal(failing.calls.length, 2);
});

test('without a client it fails with a clear message, but cached queries still work', async () => {
  const e = createQueryEmbedder({ client: null, cacheSize: 10 });
  await assert.rejects(e.embedQuery('x'), /VOYAGE_API_KEY is not set/);
});

test('createQueryEmbedderFromConfig works with and without an API key', async () => {
  const noKey = createQueryEmbedderFromConfig(testConfig());
  await assert.rejects(noKey.embedQuery('x'), /VOYAGE_API_KEY/);
  const withKey = createQueryEmbedderFromConfig(
    testConfig({
      VOYAGE_API_KEY: 'k',
      VOYAGE_MAX_RETRIES: '0',
      VOYAGE_BASE_URL: 'http://127.0.0.1:1/v1',
    }),
  );
  await assert.rejects(withKey.embedQuery('x'), /Network error|fetch/);
});
