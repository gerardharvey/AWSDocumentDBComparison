// @ts-check
// Tests for loader command-line parsing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCliArgs } from '../src/args.js';

test('defaults to both targets with no overrides', () => {
  const args = parseCliArgs([]);
  assert.equal(args.target, 'both');
  assert.deepEqual(args.overrides, {});
  assert.equal(args.drop, false);
  assert.equal(args.yes, false);
  assert.equal(args.parallelTargets, false);
  assert.equal(args.skipPrepare, false);
});

test('maps flags to config overrides', () => {
  const args = parseCliArgs([
    '--target',
    'documentdb',
    '--batch-size',
    '500',
    '--workers',
    '8',
    '--concurrency',
    '2',
    '--drop',
    '--yes',
    '--parallel-targets',
    '--skip-prepare',
  ]);
  assert.equal(args.target, 'documentdb');
  assert.deepEqual(args.overrides, { LOAD_BATCH_SIZE: 500, LOAD_WORKERS: 8, LOAD_CONCURRENCY: 2 });
  assert.ok(args.drop && args.yes && args.parallelTargets && args.skipPrepare);
});

test('rejects unknown targets, bad numbers and unknown flags', () => {
  assert.throws(() => parseCliArgs(['--target', 'oracle']), /--target/);
  assert.throws(() => parseCliArgs(['--workers', '0']), /--workers/);
  assert.throws(() => parseCliArgs(['--batch-size', 'many']), /--batch-size/);
  assert.throws(() => parseCliArgs(['--bogus']), /bogus/);
  assert.throws(() => parseCliArgs(['extra']), /./);
});
