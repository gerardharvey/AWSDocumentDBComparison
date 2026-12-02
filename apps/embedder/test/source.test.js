// @ts-check
// Tests for choosing which products to embed from products.ndjson.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildEmbeddingText, computeEmbeddingHash } from '@poc/shared';
import { selectFromNdjson, partitionByCache, eligibleFilter } from '../src/source.js';

/** @param {string} id @param {number | undefined} rating @param {number} reviews */
const product = (id, rating, reviews) => ({
  _id: id,
  name: `Product ${id}`,
  description: `Product ${id}`,
  category: 'Toys',
  categorySlug: 'toys',
  ...(rating === undefined ? {} : { rating }),
  attributes: { productUrl: 'u', reviews },
});
const rule = { minRating: 3, minReviews: 50, model: 'voyage-4', dimension: 1024 };

test('selects only the subset and splits it into cache hits and work to do', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'embsrc-'));
  try {
    const file = path.join(dir, 'products.ndjson');
    const rows = [
      product('A', 4.5, 100), // eligible, cached
      product('B', 3, 50), // eligible, not cached
      product('C', 2.9, 500), // rating too low
      product('D', 5, 49), // too few reviews
      product('E', undefined, 0), // unrated
    ];
    await writeFile(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const hashA = computeEmbeddingHash('voyage-4', 1024, buildEmbeddingText(rows[0]));
    const cacheIndex = {
      latest: new Map([['A', { hash: hashA, line: 0 }]]),
      lines: 1,
      incomplete: 0,
    };

    const s = await selectFromNdjson({ productsPath: file, rule, cacheIndex });
    assert.equal(s.scanned, 5);
    assert.equal(s.eligible, 2);
    assert.equal(s.cacheHits, 1);
    assert.deepEqual(
      s.wanted.map((w) => w.id),
      ['A', 'B'],
    );
    assert.deepEqual(
      s.todo.map((t) => t.id),
      ['B'],
    );
    assert.equal(s.todo[0].text, 'Name: Product B\nCategory: Toys\nAttributes: reviews: 50');
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('a cached vector whose text hash no longer matches is embedded again', () => {
  const cacheIndex = {
    latest: new Map([['A', { hash: 'old', line: 0 }]]),
    lines: 1,
    incomplete: 0,
  };
  const r = partitionByCache([product('A', 4, 60)], rule, cacheIndex);
  assert.equal(r.cacheHits, 0);
  assert.equal(r.todo.length, 1);
});

test('eligibleFilter expresses the subset as a database filter', () => {
  assert.deepEqual(eligibleFilter({ minRating: 3, minReviews: 50 }), {
    rating: { $gte: 3 },
    'attributes.reviews': { $gte: 50 },
  });
});

test('countOnly counts the subset without building texts, hashes or work lists', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'embsrc-'));
  try {
    const file = path.join(dir, 'products.ndjson');
    await writeFile(
      file,
      [product('A', 4.5, 100), product('B', 2, 100), product('C', 5, 500)]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n',
    );
    const empty = { latest: new Map(), lines: 0, incomplete: 0 };
    const s = await selectFromNdjson({
      productsPath: file,
      rule,
      cacheIndex: empty,
      countOnly: true,
    });
    assert.deepEqual({ scanned: s.scanned, eligible: s.eligible }, { scanned: 3, eligible: 2 });
    assert.deepEqual([s.wanted, s.todo], [[], []]);
  } finally {
    await rm(dir, { recursive: true });
  }
});
