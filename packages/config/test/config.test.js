// @ts-check
// Unit tests for config parsing and validation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, loadConfig, requireApiSecrets, requireTarget } from '../src/index.js';

test('defaults are applied and the object is frozen', () => {
  const config = parseConfig({});
  assert.equal(config.DATA_LAYER, 'mongodb');
  assert.equal(config.VOYAGE_OUTPUT_DIMENSION, 1024);
  assert.equal(config.TEXT_SEARCH_FUZZY, false);
  assert.equal(config.EMBED_MIN_RATING, 3);
  assert.equal(config.EMBED_MIN_REVIEWS, 50);
  assert.ok(Object.isFrozen(config));
});

test('values are coerced from strings', () => {
  const config = parseConfig({ API_PORT: '4000', TEXT_SEARCH_FUZZY: 'true' });
  assert.equal(config.API_PORT, 4000);
  assert.equal(config.TEXT_SEARCH_FUZZY, true);
});

test('invalid values fail fast and name the key', () => {
  assert.throws(() => parseConfig({ DATA_LAYER: 'oracle' }), /DATA_LAYER/);
  assert.throws(() => parseConfig({ VOYAGE_BATCH_SIZE: '5000' }), /VOYAGE_BATCH_SIZE/);
});

test('loadConfig applies overrides over the environment', () => {
  const config = loadConfig(
    { LOAD_BATCH_SIZE: 250, LOAD_WORKERS: undefined },
    { env: { LOAD_BATCH_SIZE: '1000', LOAD_WORKERS: '2' }, envFile: '/nonexistent/.env' },
  );
  assert.equal(config.LOAD_BATCH_SIZE, 250);
  assert.equal(config.LOAD_WORKERS, 2);
});

test('requireTarget and requireApiSecrets reject empty settings', () => {
  const config = parseConfig({});
  assert.throws(() => requireTarget(config, 'documentdb'), /DOCUMENTDB_URI/);
  assert.throws(() => requireApiSecrets(config), /JWT_SECRET/);
  const ok = parseConfig({ MONGODB_URI: 'mongodb://x', JWT_SECRET: 'x'.repeat(32) });
  assert.doesNotThrow(() => requireTarget(ok, 'mongodb'));
  assert.doesNotThrow(() => requireApiSecrets(ok));
});
