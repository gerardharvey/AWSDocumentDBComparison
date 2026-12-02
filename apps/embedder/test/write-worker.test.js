// @ts-check
// Tests that write workers split the cache between them with no overlap and no gaps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ownBatches } from '../src/write-worker.js';
import { formatCacheLine } from '../src/cache.js';

const H = 'c'.repeat(64);

test('workers get disjoint batches that together cover exactly the kept lines', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'embworker-'));
  try {
    const cachePath = path.join(dir, 'cache.ndjson');
    const lines = Array.from({ length: 23 }, (_, i) => formatCacheLine(`P${i}`, H, [i]));
    await writeFile(cachePath, `${lines.join('\n')}\n`);
    const keep = new Uint8Array(23).fill(1);
    keep[3] = 0; // superseded line
    keep[10] = 0;

    const workers = 3;
    /** @type {string[][]} */
    const idsByWorker = [];
    for (let workerId = 0; workerId < workers; workerId++) {
      const ids = [];
      for await (const batch of ownBatches(
        /** @type {any} */ ({ cachePath, keep, batchSize: 4, workerId, workers }),
      )) {
        assert.ok(batch.length <= 4);
        ids.push(...batch.map((e) => e.id));
      }
      idsByWorker.push(ids);
    }
    const all = idsByWorker.flat();
    assert.equal(new Set(all).size, all.length, 'no product is written twice');
    assert.deepEqual(
      all.sort(),
      lines
        .map((_, i) => `P${i}`)
        .filter((id) => id !== 'P3' && id !== 'P10')
        .sort(),
    );
    assert.ok(
      idsByWorker.every((ids) => ids.length > 0),
      'every worker has work',
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});
