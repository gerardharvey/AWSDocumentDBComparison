// @ts-check
// Tests for Voyage generation: batching, caching each batch, progress, failure and resume.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateEmbeddings } from '../src/generate.js';

const todo = Array.from({ length: 10 }, (_, i) => ({
  id: `P${i}`,
  text: `text ${i}`,
  hash: `h${i}`,
}));

/** @param {{ failOnCall?: number }} [options] */
function fakeClient({ failOnCall } = {}) {
  /** @type {string[][]} */
  const requests = [];
  return {
    requests,
    embed: async (/** @type {string[]} */ texts) => {
      requests.push(texts);
      if (failOnCall === requests.length) throw new Error('HTTP 400: bad input');
      return {
        embeddings: texts.map((t) => [t.length]),
        totalTokens: texts.length * 3,
        retries: 1,
      };
    },
  };
}

function fakeCache() {
  /** @type {{ id: string, hash: string, embedding: number[] }[]} */
  const saved = [];
  return {
    saved,
    append: async (/** @type {typeof saved} */ entries) => void saved.push(...entries),
  };
}

test('embeds every product in batches and caches each vector with its hash', async () => {
  const client = fakeClient();
  const cache = fakeCache();
  /** @type {number[]} */
  const progress = [];
  const r = await generateEmbeddings({
    todo,
    client,
    cache,
    batchSize: 4,
    concurrency: 2,
    onProgress: (p) => progress.push(p.done),
  });
  assert.deepEqual(
    client.requests.map((b) => b.length),
    [4, 4, 2],
  );
  assert.equal(cache.saved.length, 10);
  assert.deepEqual(cache.saved[0], { id: 'P0', hash: 'h0', embedding: [6] });
  assert.equal(r.embedded, 10);
  assert.equal(r.tokens, 30);
  assert.equal(r.retries, 3);
  assert.equal(r.requests, 3);
  assert.equal(progress.at(-1), 10);
});

test('on failure keeps what was cached and says how to resume', async () => {
  const cache = fakeCache();
  await assert.rejects(
    generateEmbeddings({
      todo,
      client: fakeClient({ failOnCall: 2 }),
      cache,
      batchSize: 4,
      concurrency: 1,
    }),
    /bad input.*4 of 10 products were embedded and saved; run again to resume/,
  );
  assert.equal(cache.saved.length, 4);
});

test('does nothing for an empty list', async () => {
  const client = fakeClient();
  const r = await generateEmbeddings({
    todo: [],
    client,
    cache: fakeCache(),
    batchSize: 4,
    concurrency: 2,
  });
  assert.equal(r.embedded, 0);
  assert.equal(client.requests.length, 0);
});
