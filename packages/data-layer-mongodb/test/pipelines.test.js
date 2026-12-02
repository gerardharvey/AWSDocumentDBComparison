// @ts-check
// Unit tests for the Atlas search pipelines and the factory (no cluster).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTextPipeline, buildVectorPipeline, createDataLayer } from '../src/index.js';

test('text pipeline: one compound with a boosted clause per field, optional category filter, limit and score', () => {
  const [search, limit, project] = /** @type {any[]} */ (
    buildTextPipeline('red car', { limit: 7, category: 'toys' })
  );
  assert.equal(search.$search.index, 'products_text');
  const should = search.$search.compound.must[0].compound.should;
  assert.deepEqual(
    should.map((/** @type {any} */ c) => [c.text.path, c.text.score?.boost.value]),
    [
      ['name', 10],
      ['brand', 5],
      ['category', 3],
      ['description', undefined],
    ],
  );
  assert.ok(should.every((/** @type {any} */ c) => c.text.query === 'red car'));
  assert.deepEqual(search.$search.compound.filter, [
    { equals: { path: 'categorySlug', value: 'toys' } },
  ]);
  assert.deepEqual(limit, { $limit: 7 });
  assert.deepEqual(project.$project.score, { $meta: 'searchScore' });
  assert.equal('embedding' in project.$project, false, 'the vector is never projected');
  assert.equal(
    'filter' in /** @type {any} */ (buildTextPipeline('x', { limit: 1 })[0]).$search.compound,
    false,
  );
});

test('vector pipeline: $vectorSearch with numCandidates, limit, pre-filter and score', () => {
  const [stage, project] = /** @type {any[]} */ (
    buildVectorPipeline([0.5, 1.5], { limit: 5, category: 'toys', candidates: 150 })
  );
  assert.deepEqual(stage.$vectorSearch, {
    index: 'products_vector',
    path: 'embedding',
    queryVector: [0.5, 1.5],
    numCandidates: 150,
    limit: 5,
    filter: { categorySlug: 'toys' },
  });
  assert.deepEqual(project.$project.score, { $meta: 'vectorSearchScore' });
  assert.equal('embedding' in project.$project, false);
  const unfiltered = /** @type {any[]} */ (
    buildVectorPipeline([1], { limit: 200, candidates: 50 })
  );
  assert.equal(
    unfiltered[0].$vectorSearch.numCandidates,
    200,
    'numCandidates is never below limit',
  );
  assert.equal('filter' in unfiltered[0].$vectorSearch, false);
});

test('createDataLayer uses the Atlas URI, the shared driver options and a database override', () => {
  const layer = createDataLayer(
    {
      MONGODB_URI: 'mongodb://127.0.0.1:1/',
      MONGODB_DB: 'd',
      DOCUMENTDB_URI: '',
      DOCUMENTDB_DB: 'x',
      DOCUMENTDB_TLS_CA_FILE: '',
      DB_MAX_POOL_SIZE: 7,
      DB_READ_PREFERENCE: 'primary',
      DB_WRITE_CONCERN: 'majority',
      VECTOR_CANDIDATES: 99,
      VOYAGE_OUTPUT_DIMENSION: 1024,
    },
    { dbName: 'override' },
  );
  assert.equal(layer.settings.name, 'mongodb');
  assert.equal(layer.settings.dbName, 'override');
  assert.equal(layer.candidates, 99);
  assert.equal(layer.settings.clientOptions.maxPoolSize, 7);
  assert.equal('retryWrites' in layer.settings.clientOptions, false);
});
