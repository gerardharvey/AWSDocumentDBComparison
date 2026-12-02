// @ts-check
// Tests for the loader report: structure, ratio column and absence of secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReportMetadata, assertNoSecrets, summarizeLatencies } from '@poc/shared';
import { buildLoaderReport, renderLoaderMarkdown } from '../src/loader-report.js';

/** @param {'mongodb' | 'documentdb'} target @param {number} wallMs */
const result = (target, wallMs) => ({
  target,
  serverVersion: target === 'mongodb' ? '8.0.4' : '8.0.3',
  dbName: 'ecommerce_poc',
  dropped: true,
  expected: 1000,
  countAfter: 1000,
  countMatch: true,
  ingest: {
    wallMs,
    inserted: 1000,
    failed: 0,
    alreadyPresent: 0,
    retries: 2,
    bytes: 5 * 1024 * 1024,
    batches: 10,
    docsPerSecond: 1000 / (wallMs / 1000),
    mibPerSecond: 5 / (wallMs / 1000),
    batchLatencyMs: summarizeLatencies([10, 20, 30]),
    errors: [],
  },
  categories: { expected: 2, written: 2 },
  indexes: { ms: 3000, names: ['_id_', 'brand_1'] },
});

const prepare = {
  rows: 1001,
  valid: 1000,
  rejected: 1,
  rejectReasons: { 'price not positive': 1 },
  categories: [
    { _id: 'a', name: 'A', productCount: 600 },
    { _id: 'b', name: 'B', productCount: 400 },
  ],
  ms: 1500,
};

const settings = {
  batchSize: 1000,
  workers: 4,
  concurrency: 4,
  parallelTargets: false,
  drop: true,
  writeConcern: 'majority',
  poolSize: 100,
  readPreference: 'primary',
};

const metadata = buildReportMetadata({
  config: { REPORT_MONGODB_SPEC: 'Atlas M30', REPORT_DOCUMENTDB_SPEC: 'DocDB r6g.large' },
  driverVersion: '6.22.0',
  serverVersions: { mongodb: '8.0.4', documentdb: '8.0.3' },
});

test('report has one entry per target and a prepare summary', () => {
  const report = /** @type {any} */ (
    buildLoaderReport({
      metadata,
      settings,
      prepare,
      rejectsFile: 'rejects.ndjson',
      results: [result('mongodb', 2000), result('documentdb', 4000)],
    })
  );
  assert.deepEqual(Object.keys(report.targets), ['mongodb', 'documentdb']);
  assert.equal(report.prepare.categories, 2);
  assert.equal(report.prepare.rejected, 1);
});

test('markdown shows both targets with a DocumentDB / Atlas ratio column', () => {
  const report = buildLoaderReport({
    metadata,
    settings,
    prepare,
    rejectsFile: 'rejects.ndjson',
    results: [result('mongodb', 2000), result('documentdb', 4000)],
  });
  const md = renderLoaderMarkdown(report);
  assert.match(md, /\| Metric \| MongoDB Atlas \| Amazon DocumentDB \| DocumentDB \/ Atlas \|/);
  assert.match(md, /\| Wall time \(s\) \| 2\.00 \| 4\.00 \| 2\.00x \|/);
  assert.match(md, /\| Count matches expected \| yes \| yes \| {2}\|/);
  assert.match(md, /twice the RAM/);
  assert.match(md, /different|differ/);
});

test('markdown with one target leaves the other column empty and has no ratio', () => {
  const report = buildLoaderReport({
    metadata,
    settings,
    prepare,
    rejectsFile: 'r.ndjson',
    results: [result('mongodb', 2000)],
  });
  const md = renderLoaderMarkdown(report);
  assert.match(md, /\| Wall time \(s\) \| 2\.00 \| - \| {2}\|/);
});

test('a count mismatch is shown loudly', () => {
  const bad = { ...result('mongodb', 2000), countAfter: 990, countMatch: false };
  const md = renderLoaderMarkdown(
    buildLoaderReport({ metadata, settings, prepare, rejectsFile: 'r', results: [bad] }),
  );
  assert.match(md, /\| Count matches expected \| NO \|/);
});

test('the report contains no connection string with credentials', () => {
  const report = buildLoaderReport({
    metadata,
    settings,
    prepare,
    rejectsFile: 'r',
    results: [result('mongodb', 2000)],
  });
  assert.doesNotThrow(() => assertNoSecrets(JSON.stringify(report)));
  assert.doesNotThrow(() => assertNoSecrets(renderLoaderMarkdown(report)));
});
