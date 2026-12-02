// @ts-check
// Tests for catching flags that npm swallowed (npm run x --flag, without the "--" separator).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findSwallowedNpmFlags, swallowedFlagsMessage } from '../src/index.js';

const flags = ['target', 'drop', 'skip-generate'];

test('nothing swallowed when the flags arrived or npm set nothing', () => {
  assert.deepEqual(findSwallowedNpmFlags(['--target', 'documentdb'], flags, {}), []);
  assert.deepEqual(findSwallowedNpmFlags([], flags, { npm_config_cache: '/x' }), []);
});

test('a flag npm kept for itself is reported, with dashes mapped to underscores', () => {
  assert.deepEqual(
    findSwallowedNpmFlags([], flags, { npm_config_target: 'documentdb', npm_config_drop: 'true' }),
    ['target', 'drop'],
  );
  assert.deepEqual(findSwallowedNpmFlags([], flags, { npm_config_skip_generate: 'true' }), [
    'skip-generate',
  ]);
});

test('a flag that arrived is not reported even if npm also has it (for example from .npmrc)', () => {
  assert.deepEqual(
    findSwallowedNpmFlags(['--target=mongodb'], flags, { npm_config_target: 'documentdb' }),
    [],
  );
  assert.deepEqual(
    findSwallowedNpmFlags(['--target', 'mongodb'], flags, { npm_config_target: 'documentdb' }),
    [],
  );
});

test('the message says how to fix it', () => {
  const m = swallowedFlagsMessage(['target'], 'embed');
  assert.match(m, /--target/);
  assert.match(m, /npm run embed -- --target/);
});
