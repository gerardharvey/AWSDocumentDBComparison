// @ts-check
// Tests for the Voyage client and the batch planner, using a scripted fetch (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVoyageClient, parseRetryAfter, planBatches, VoyageError } from '../src/index.js';

const DIM = 3;
const vec = (/** @type {number} */ n) => [n, n + 0.5, n + 1];

/**
 * @param {(Response | Error)[]} script Responses played back in order.
 */
function scriptedFetch(script) {
  /** @type {{ url: string, init: any }[]} */
  const calls = [];
  const impl = async (/** @type {any} */ url, /** @type {any} */ init) => {
    calls.push({ url: String(url), init });
    const next = script.shift();
    if (next instanceof Error) throw next;
    return /** @type {Response} */ (next);
  };
  return { calls, impl: /** @type {typeof fetch} */ (impl) };
}

const ok = (/** @type {any} */ body) => new Response(JSON.stringify(body), { status: 200 });
const embedded = (/** @type {number[]} */ order, tokens = 10) =>
  ok({
    data: order.map((i) => ({ index: i, embedding: vec(i) })),
    usage: { total_tokens: tokens },
  });

/** @param {ReturnType<typeof scriptedFetch>} f */
const make = (f, extra = {}) =>
  createVoyageClient({
    apiKey: 'secret-key',
    baseUrl: 'https://ai.mongodb.com/v1/',
    model: 'voyage-4',
    dimension: DIM,
    fetchImpl: f.impl,
    sleep: async () => {},
    random: () => 1,
    ...extra,
  });

test('sends the documented request and returns vectors in input order', async () => {
  const f = scriptedFetch([embedded([1, 0])]);
  const r = await make(f).embed(['a', 'b'], 'document');
  assert.deepEqual(r.embeddings, [vec(0), vec(1)]);
  assert.equal(r.totalTokens, 10);
  assert.equal(f.calls[0].url, 'https://ai.mongodb.com/v1/embeddings');
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer secret-key');
  assert.deepEqual(JSON.parse(f.calls[0].init.body), {
    input: ['a', 'b'],
    model: 'voyage-4',
    input_type: 'document',
    output_dimension: DIM,
    output_dtype: 'float',
  });
});

test('retries 429 and 5xx, waits at least Retry-After, then succeeds', async () => {
  const f = scriptedFetch([
    new Response('slow down', { status: 429, headers: { 'retry-after': '7' } }),
    new Response('oops', { status: 503 }),
    embedded([0]),
  ]);
  /** @type {number[]} */
  const waits = [];
  const r = await make(f, { sleep: async (/** @type {number} */ ms) => void waits.push(ms) }).embed(
    ['a'],
    'query',
  );
  assert.equal(r.retries, 2);
  assert.equal(waits.length, 2);
  assert.ok(waits[0] >= 7000);
});

test('retries network errors', async () => {
  const f = scriptedFetch([new TypeError('fetch failed'), embedded([0])]);
  assert.equal((await make(f).embed(['a'], 'document')).retries, 1);
});

test('does not retry a 400 and keeps the API key out of the error', async () => {
  const f = scriptedFetch([new Response('bad input', { status: 400 })]);
  await assert.rejects(make(f).embed(['a'], 'document'), (err) => {
    assert.ok(err instanceof VoyageError);
    assert.equal(err.status, 400);
    assert.ok(!err.message.includes('secret-key'));
    return true;
  });
  assert.equal(f.calls.length, 1);
});

test('gives up after maxRetries', async () => {
  const f = scriptedFetch([500, 500, 500].map(() => new Response('x', { status: 500 })));
  await assert.rejects(make(f, { maxRetries: 2 }).embed(['a'], 'document'), /HTTP 500/);
  assert.equal(f.calls.length, 3);
});

test('rejects responses with the wrong count or vector length', async () => {
  await assert.rejects(
    make(scriptedFetch([embedded([0])])).embed(['a', 'b'], 'document'),
    /1 items for 2/,
  );
  const short = ok({ data: [{ index: 0, embedding: [1, 2] }], usage: {} });
  await assert.rejects(make(scriptedFetch([short])).embed(['a'], 'document'), /3-number vector/);
});

test('requires an API key', () => {
  assert.throws(
    () => createVoyageClient({ apiKey: '', baseUrl: 'https://x', model: 'm', dimension: 3 }),
    /VOYAGE_API_KEY/,
  );
});

test('parseRetryAfter reads seconds and dates', () => {
  assert.equal(parseRetryAfter('3'), 3000);
  assert.equal(parseRetryAfter(null), undefined);
  assert.equal(parseRetryAfter('nonsense'), undefined);
  assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 4_000), 6000);
});

test('planBatches respects the input and token limits', async () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ id: i, text: 'x'.repeat(40) })); // 10 tokens each
  const sizes = [];
  for await (const b of planBatches(items, { maxInputs: 4, maxTokens: 1000 })) sizes.push(b.length);
  assert.deepEqual(sizes, [4, 4, 2]);
  const byTokens = [];
  for await (const b of planBatches(items, { maxInputs: 100, maxTokens: 35 }))
    byTokens.push(b.length);
  assert.deepEqual(byTokens, [3, 3, 3, 1]);
  const huge = [];
  for await (const b of planBatches([{ text: 'x'.repeat(4000) }], { maxInputs: 5, maxTokens: 100 }))
    huge.push(b.length);
  assert.deepEqual(huge, [1]);
});

test('planBatches uses the corrected chars-per-token estimate', async () => {
  const items = Array.from({ length: 6 }, () => ({ text: 'x'.repeat(40) }));
  let ratio = 4;
  const sizes = [];
  for await (const b of planBatches(items, {
    maxInputs: 100,
    maxTokens: 40,
    charsPerToken: () => ratio,
  })) {
    sizes.push(b.length);
    ratio = 2; // usage showed text is denser: 20 tokens per item
  }
  assert.deepEqual(sizes, [4, 2]);
});
