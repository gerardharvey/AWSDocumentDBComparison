// @ts-check
// Tests that workers split the NDJSON file into disjoint, complete, deterministic batches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mapRow } from '@poc/shared';
import { streamBatches } from '../src/stream-batches.js';

/** Write n products as NDJSON and return the path. @param {number} n */
async function ndjson(n) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'batches-'));
  const file = path.join(dir, 'products.ndjson');
  const lines = Array.from({ length: n }, (_, i) =>
    JSON.stringify(
      mapRow({
        asin: `P${String(i).padStart(3, '0')}`,
        title: `Product ${i}`,
        imgUrl: 'u',
        productURL: 'p',
        stars: '4.0',
        reviews: '60',
        price: '9.99',
        isBestSeller: 'False',
        boughtInLastMonth: '0',
        categoryName: 'Toys',
      }),
    ),
  );
  await writeFile(file, `${lines.join('\n')}\n`);
  return file;
}

/** @param {AsyncGenerator<{ _id: string }[]>} gen */
async function collect(gen) {
  /** @type {string[][]} */
  const batches = [];
  for await (const batch of gen) batches.push(batch.map((p) => p._id));
  return batches;
}

test('a single worker gets every batch in order', async () => {
  const ndjsonPath = await ndjson(25);
  const batches = await collect(
    streamBatches({ ndjsonPath, batchSize: 10, workerId: 0, workers: 1 }),
  );
  assert.deepEqual(
    batches.map((b) => b.length),
    [10, 10, 5],
  );
  assert.equal(batches[0][0], 'P000');
  assert.equal(batches[2][4], 'P024');
});

test('workers receive alternating batches with no overlap and no gaps', async () => {
  const ndjsonPath = await ndjson(25);
  const w0 = await collect(streamBatches({ ndjsonPath, batchSize: 10, workerId: 0, workers: 2 }));
  const w1 = await collect(streamBatches({ ndjsonPath, batchSize: 10, workerId: 1, workers: 2 }));
  assert.deepEqual(
    w0.map((b) => b.length),
    [10, 5],
  );
  assert.deepEqual(
    w1.map((b) => b.length),
    [10],
  );
  const all = [...w0.flat(), ...w1.flat()].sort();
  assert.equal(all.length, 25);
  assert.equal(new Set(all).size, 25);
});

test('a worker beyond the number of batches gets nothing', async () => {
  const ndjsonPath = await ndjson(5);
  const batches = await collect(
    streamBatches({ ndjsonPath, batchSize: 10, workerId: 3, workers: 4 }),
  );
  assert.deepEqual(batches, []);
});

test('products come back with real Date objects', async () => {
  const ndjsonPath = await ndjson(2);
  for await (const batch of streamBatches({ ndjsonPath, batchSize: 10, workerId: 0, workers: 1 })) {
    assert.ok(batch[0].createdAt instanceof Date);
  }
});
