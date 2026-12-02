// @ts-check
// Tests for the benchmark inputs: query parsing and embedding, id export, and staleness checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  parseQueryLines,
  buildBenchmarkQueries,
  loadExistingQueries,
  exportProductIds,
} from '../src/queries.js';

/** @returns {Promise<string>} */
const tempDir = () => mkdtemp(path.join(tmpdir(), 'embq-'));

test('parseQueryLines skips comments, blanks and duplicates, keeping file order', () => {
  assert.deepEqual(parseQueryLines('# header\n\nred shoes\n  blue hat  \nred shoes\r\n'), [
    'red shoes',
    'blue hat',
  ]);
});

test('the committed queries.txt has about 200 unique queries', async () => {
  const text = await readFile(
    new URL('../../../data/benchmark/queries.txt', import.meta.url),
    'utf8',
  );
  const queries = parseQueryLines(text);
  assert.ok(queries.length >= 180 && queries.length <= 260, `got ${queries.length}`);
});

test('buildBenchmarkQueries embeds as "query" in batches and writes [{ text, vector }]', async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, 'q.txt'), 'a\nb\nc\n');
    /** @type {{ texts: string[], type: string }[]} */
    const calls = [];
    const client = {
      embed: async (/** @type {string[]} */ texts, /** @type {'document' | 'query'} */ type) => {
        calls.push({ texts, type });
        return {
          embeddings: texts.map((t) => [t.charCodeAt(0)]),
          totalTokens: texts.length,
          retries: 0,
        };
      },
    };
    const out = path.join(dir, 'q.json');
    const r = await buildBenchmarkQueries({
      queriesTxt: path.join(dir, 'q.txt'),
      queriesJson: out,
      client,
      batchSize: 2,
    });
    assert.deepEqual(r, { count: 3, tokens: 3, retries: 0 });
    assert.deepEqual(
      calls.map((c) => c.type),
      ['query', 'query'],
    );
    assert.deepEqual(JSON.parse(await readFile(out, 'utf8')), [
      { text: 'a', vector: [97] },
      { text: 'b', vector: [98] },
      { text: 'c', vector: [99] },
    ]);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('loadExistingQueries accepts a current file and rejects a stale or missing one', async () => {
  const dir = await tempDir();
  try {
    const txt = path.join(dir, 'q.txt');
    const json = path.join(dir, 'q.json');
    await writeFile(txt, 'a\nb\n');
    await assert.rejects(
      loadExistingQueries({ queriesTxt: txt, queriesJson: json, dimension: 1 }),
      /does not exist/,
    );
    await writeFile(
      json,
      JSON.stringify([
        { text: 'a', vector: [1] },
        { text: 'b', vector: [2] },
      ]),
    );
    assert.equal(
      (await loadExistingQueries({ queriesTxt: txt, queriesJson: json, dimension: 1 })).length,
      2,
    );
    await assert.rejects(
      loadExistingQueries({ queriesTxt: txt, queriesJson: json, dimension: 2 }),
      /out of date/,
    );
    await writeFile(txt, 'a\nb\nc\n');
    await assert.rejects(
      loadExistingQueries({ queriesTxt: txt, queriesJson: json, dimension: 1 }),
      /out of date/,
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('exportProductIds samples evenly when there are more ids than the cap', async () => {
  const dir = await tempDir();
  try {
    const products = path.join(dir, 'products.ndjson');
    await writeFile(
      products,
      Array.from({ length: 10 }, (_, i) => JSON.stringify({ _id: `P${i}`, name: 'x' })).join('\n') +
        '\n',
    );
    const out = path.join(dir, 'ids.json');
    const r = await exportProductIds({
      productsPath: products,
      categories: [{ _id: 'toys', name: 'Toys', productCount: 10 }],
      outPath: out,
      maxIds: 5,
    });
    assert.deepEqual(r, { total: 10, exported: 5 });
    const file = JSON.parse(await readFile(out, 'utf8'));
    assert.deepEqual(file.ids, ['P0', 'P2', 'P4', 'P6', 'P8']);
    assert.deepEqual(file.categories, [{ slug: 'toys', name: 'Toys', productCount: 10 }]);
  } finally {
    await rm(dir, { recursive: true });
  }
});
