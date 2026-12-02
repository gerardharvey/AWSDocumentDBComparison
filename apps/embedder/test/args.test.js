// @ts-check
// Tests for embedder command-line parsing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCliArgs } from '../src/args.js';

test('defaults', () => {
  assert.deepEqual(parseCliArgs([]), {
    target: 'both',
    source: 'cache',
    skipGenerate: false,
    indexesOnly: false,
    overrides: {},
    help: false,
  });
});

test('flags become config overrides', () => {
  const a = parseCliArgs([
    '--target',
    'mongodb',
    '--min-rating',
    '3.5',
    '--min-reviews',
    '100',
    '--batch-size',
    '64',
    '--concurrency',
    '8',
    '--write-batch-size',
    '250',
    '--write-workers',
    '2',
    '--write-concurrency',
    '3',
  ]);
  assert.equal(a.target, 'mongodb');
  assert.deepEqual(a.overrides, {
    EMBED_MIN_RATING: 3.5,
    EMBED_MIN_REVIEWS: 100,
    VOYAGE_BATCH_SIZE: 64,
    VOYAGE_CONCURRENCY: 8,
    EMBED_WRITE_BATCH_SIZE: 250,
    EMBED_WRITE_WORKERS: 2,
    EMBED_WRITE_CONCURRENCY: 3,
  });
});

test('--refresh-stale reads from a database, but an explicit --source wins', () => {
  assert.equal(parseCliArgs(['--refresh-stale']).source, 'mongodb');
  assert.equal(parseCliArgs(['--refresh-stale', '--target', 'documentdb']).source, 'documentdb');
  assert.equal(parseCliArgs(['--refresh-stale', '--source', 'documentdb']).source, 'documentdb');
});

test('rejects bad values and conflicting flags', () => {
  assert.throws(() => parseCliArgs(['--target', 'redis']), /--target/);
  assert.throws(() => parseCliArgs(['--source', 'csv']), /--source/);
  assert.throws(() => parseCliArgs(['--min-rating', '6']), /--min-rating/);
  assert.throws(() => parseCliArgs(['--batch-size', '1001']), /--batch-size/);
  assert.throws(() => parseCliArgs(['--write-workers', '0']), /--write-workers/);
  assert.throws(() => parseCliArgs(['--skip-generate', '--indexes-only']), /cannot be combined/);
  assert.throws(() => parseCliArgs(['--nope']));
});
