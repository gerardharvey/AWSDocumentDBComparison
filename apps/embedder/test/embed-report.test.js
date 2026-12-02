// @ts-check
// Tests that the embedding report renders every section and never leaks a connection string.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEmbedderReport,
  renderEmbedderMarkdown,
  embeddingDeviations,
} from '../src/embed-report.js';
import { assertNoSecrets } from '@poc/shared';

const write = (/** @type {number} */ ms) => ({
  expected: 538370,
  written: 538370,
  missing: 0,
  failed: 0,
  retries: 2,
  wallMs: ms,
  productsPerSecond: 538370 / (ms / 1000),
  batchLatencyMs: { p50: 10, p95: 20, p99: 30, max: 40 },
  errors: [],
});
const indexes = { text: { existed: false, ms: 5000 }, vector: { existed: true, ms: 60000 } };

const report = buildEmbedderReport({
  metadata: {
    timestamp: 'T',
    gitCommit: 'abc',
    nodeVersion: 'v24',
    driverVersion: '6.22.0',
    mongodbSpec: 'M30',
    documentdbSpec: 'r6g',
    sizingParityNote: 'parity note',
    clientHost: { cpus: 8, memoryGiB: 16, platform: 'linux', arch: 'x64' },
    deviations: embeddingDeviations({
      eligible: 538370,
      dimension: 1024,
      minRating: 3,
      minReviews: 50,
      hnswM: 16,
      efConstruction: 64,
    }),
  },
  settings: {
    minRating: 3,
    minReviews: 50,
    source: 'cache',
    voyage: {
      model: 'voyage-4',
      dimension: 1024,
      batchSize: 128,
      concurrency: 4,
      maxRetries: 6,
      baseUrl: 'https://ai.mongodb.com/v1',
    },
    write: { batchSize: 500, workers: 4, concurrency: 2 },
    vector: { candidates: 150, m: 16, efConstruction: 64 },
    writeConcern: 'majority',
  },
  selection: { scanned: 2222724, eligible: 538370, cacheHits: 0, toEmbed: 538370 },
  generate: {
    embedded: 538370,
    tokens: 30000000,
    requests: 4200,
    retries: 3,
    wallMs: 900000,
    productsPerSecond: 598,
    tokensPerSecond: 33333,
  },
  targets: {
    mongodb: { serverVersion: '8.0.4', write: write(100000), indexes },
    documentdb: { serverVersion: '5.0.0', write: write(200000), indexes },
  },
  queries: { count: 223, tokens: 1500, retries: 0 },
  productIds: { total: 2222724, exported: 200000 },
  verification: {
    ok: true,
    targets: [
      {
        target: 'mongodb',
        expected: 538370,
        withEmbedding: 538370,
        correctLength: 538370,
        ok: true,
      },
      {
        target: 'documentdb',
        expected: 538370,
        withEmbedding: 538370,
        correctLength: 538370,
        ok: true,
      },
    ],
    identicalVectors: { sampled: 200, identical: 200, different: [] },
    topKOverlap: { queries: 20, k: 10, meanOverlap: 8.4, minOverlap: 6 },
  },
  stageMs: { 'voyage generation': 900000 },
});

test('renders subset, generation, per-target table with ratio, verification and caveats', () => {
  const md = renderEmbedderMarkdown(report);
  for (const expected of [
    '# Embedding report',
    'rating >= 3 and reviews >= 50',
    'Products in the embedding subset | 538,370',
    'Tokens used | 30,000,000',
    '| Write wall time (s) | 100.00 | 200.00 | 2.00x |',
    '60.00 (index already existed)',
    '200 of 200 sampled products are exactly equal',
    'Top-10 overlap on 20 identical vector queries (information only): mean 8.40, minimum 6',
    'plain arrays of doubles',
    'Overall: pass',
  ]) {
    assert.ok(md.includes(expected), `missing: ${expected}`);
  }
  assert.doesNotThrow(() => assertNoSecrets(md));
  assert.doesNotThrow(() => assertNoSecrets(JSON.stringify(report)));
});

test('renders when generation, writes and verification were skipped', () => {
  const md = renderEmbedderMarkdown({
    ...report,
    generate: null,
    verification: null,
    targets: { mongodb: { serverVersion: '8', write: null, indexes: null } },
  });
  assert.ok(md.includes('Skipped'));
  assert.ok(md.includes('Not run.'));
});
