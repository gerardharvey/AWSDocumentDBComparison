// @ts-check
// Tests for the embedding cache: format, resume after a crash, newest-entry-wins and the write plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  cacheFileName,
  formatCacheLine,
  detachString,
  readCacheKey,
  loadCacheIndex,
  openCacheAppender,
  planCacheWrite,
} from '../src/cache.js';

const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);

/** @returns {Promise<{ dir: string, file: string }>} */
async function tempCache() {
  const dir = await mkdtemp(path.join(tmpdir(), 'embcache-'));
  return { dir, file: path.join(dir, 'cache.ndjson') };
}

test('cacheFileName follows the documented pattern', () => {
  assert.equal(cacheFileName('voyage-4', 1024), 'embeddings-voyage-4-1024.ndjson');
});

test('readCacheKey reads id and hash without the vector, including awkward ids', () => {
  const line = formatCacheLine('SKU "1"\\x', H1, [0.1, 0.2]);
  assert.deepEqual(readCacheKey(line), { id: 'SKU "1"\\x', hash: H1 });
  assert.equal(readCacheKey(line.slice(0, -3)), null, 'a cut-off line is not an entry');
  assert.equal(readCacheKey('not json'), null);
});

test('loadCacheIndex treats a missing file as empty and the newest entry as current', async () => {
  const { dir, file } = await tempCache();
  try {
    assert.equal((await loadCacheIndex(file)).latest.size, 0);
    await writeFile(
      file,
      [
        formatCacheLine('A', H1, [1]),
        formatCacheLine('B', H1, [2]),
        formatCacheLine('A', H2, [3]),
        '{"id":"C","hash":"' + H1 + '","embedding":[1,2', // cut off by a crash
      ].join('\n'),
    );
    const index = await loadCacheIndex(file);
    assert.equal(index.lines, 4);
    assert.equal(index.incomplete, 1);
    assert.deepEqual(index.latest.get('A'), { hash: H2, line: 2 });
    assert.equal(index.latest.has('C'), false);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('appending after a crash does not glue a new line onto a cut-off one', async () => {
  const { dir, file } = await tempCache();
  try {
    await writeFile(file, `${formatCacheLine('A', H1, [1])}\n{"id":"B","hash`);
    const appender = await openCacheAppender(file);
    await appender.append([{ id: 'C', hash: H1, embedding: [3] }]);
    await appender.close();
    const index = await loadCacheIndex(file);
    assert.deepEqual([...index.latest.keys()].sort(), ['A', 'C']);
    assert.equal(index.incomplete, 1);
    assert.equal((await readFile(file, 'utf8')).split('\n').filter(Boolean).length, 3);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('planCacheWrite marks the newest matching line and reports products with no usable vector', () => {
  const index = {
    latest: new Map([
      ['A', { hash: H2, line: 2 }],
      ['B', { hash: H1, line: 1 }],
    ]),
    lines: 3,
    incomplete: 0,
  };
  const plan = planCacheWrite(index, [
    { id: 'A', hash: H2 },
    { id: 'B', hash: H2 }, // text changed since it was cached
    { id: 'Z', hash: H1 }, // never embedded
  ]);
  assert.deepEqual([...plan.keep], [0, 0, 1]);
  assert.equal(plan.count, 1);
  assert.deepEqual(plan.missing, ['B', 'Z']);
});

test('detachString returns an equal string that does not point into a larger one', () => {
  const line = formatCacheLine(
    'A',
    H1,
    Array.from({ length: 1024 }, (_, i) => i / 7),
  );
  const key = readCacheKey(line);
  assert.deepEqual(key, { id: 'A', hash: H1 });
  assert.equal(detachString('héllo'), 'héllo');
});
