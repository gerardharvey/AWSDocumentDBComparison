// @ts-check
// Unit tests for the DocumentDB pipelines and the factory (no cluster).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTextPipeline, buildVectorPipeline, createDataLayer } from '../src/index.js';

test('text pipeline: $match $text (+category), sort and project by textScore, limit', () => {
  const stages = /** @type {any[]} */ (
    buildTextPipeline('red car', { limit: 7, category: 'toys' })
  );
  assert.deepEqual(stages[0], { $match: { $text: { $search: 'red car' }, categorySlug: 'toys' } });
  assert.deepEqual(stages[1], { $sort: { score: { $meta: 'textScore' } } });
  assert.deepEqual(stages[2], { $limit: 7 });
  assert.deepEqual(stages[3].$project.score, { $meta: 'textScore' });
  assert.equal('embedding' in stages[3].$project, false);
  assert.deepEqual(/** @type {any[]} */ (buildTextPipeline('x', { limit: 1 }))[0], {
    $match: { $text: { $search: 'x' } },
  });
});

test('vector pipeline: $search.vectorSearch with cosine and efSearch, no score', () => {
  const stages = /** @type {any[]} */ (
    buildVectorPipeline([0.5, 1.5], { limit: 5, candidates: 150 })
  );
  assert.deepEqual(stages[0].$search.vectorSearch, {
    vector: [0.5, 1.5],
    path: 'embedding',
    similarity: 'cosine',
    k: 5,
    efSearch: 150,
  });
  assert.deepEqual(stages[1], { $limit: 5 });
  assert.equal('score' in stages[2].$project, false);
  assert.equal('embedding' in stages[2].$project, false);
});

test('vector pipeline with a category oversamples k x4, post-filters, then limits', () => {
  const stages = /** @type {any[]} */ (
    buildVectorPipeline([1], { limit: 5, category: 'toys', candidates: 10 })
  );
  assert.equal(stages[0].$search.vectorSearch.k, 20);
  assert.equal(stages[0].$search.vectorSearch.efSearch, 20, 'efSearch is never below k');
  assert.deepEqual(stages[1], { $match: { categorySlug: 'toys' } });
  assert.deepEqual(stages[2], { $limit: 5 });
  assert.equal(
    /** @type {any[]} */ (buildVectorPipeline([1], { limit: 500, candidates: 1 }))[0].$search
      .vectorSearch.efSearch,
    500,
  );
  assert.equal(
    /** @type {any[]} */ (buildVectorPipeline([1], { limit: 300, category: 'a', candidates: 1 }))[0]
      .$search.vectorSearch.efSearch,
    1000,
    'efSearch is capped at 1000',
  );
});

test('createDataLayer uses the DocumentDB URI and options (retryWrites off, CA file) and keeps URI options out of code', () => {
  const layer = createDataLayer(
    {
      MONGODB_URI: '',
      MONGODB_DB: 'm',
      DOCUMENTDB_URI: 'mongodb://127.0.0.1:1/?directConnection=true&tlsAllowInvalidHostnames=true',
      DOCUMENTDB_DB: 'd',
      DOCUMENTDB_TLS_CA_FILE: '/opt/poc/certs/global-bundle.pem',
      DB_MAX_POOL_SIZE: 7,
      DB_READ_PREFERENCE: 'primary',
      DB_WRITE_CONCERN: 'majority',
      VECTOR_CANDIDATES: 150,
      VOYAGE_OUTPUT_DIMENSION: 1024,
      HNSW_M: 16,
      HNSW_EF_CONSTRUCTION: 64,
    },
    { dbName: 'override' },
  );
  assert.equal(layer.settings.name, 'documentdb');
  assert.equal(layer.settings.dbName, 'override');
  assert.equal(layer.settings.clientOptions.retryWrites, false);
  assert.equal(layer.settings.clientOptions.tlsCAFile, '/opt/poc/certs/global-bundle.pem');
  assert.equal('directConnection' in layer.settings.clientOptions, false);
  assert.deepEqual(layer.hnsw, { m: 16, efConstruction: 64 });
});
