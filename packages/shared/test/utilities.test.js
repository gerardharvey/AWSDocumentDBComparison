// @ts-check
// Tests for stats, timer, ui, mongo options, indexes and report helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  percentile,
  summarizeLatencies,
  perSecond,
  bytesToMiB,
  startTimer,
  timeAsync,
  createUi,
  getTargetSettings,
  parseWriteConcern,
  PRODUCT_INDEXES,
  reportTimestamp,
  markdownTable,
  assertNoSecrets,
  writeReport,
  buildReportMetadata,
} from '../src/index.js';

test('percentile uses nearest rank and handles empty input', () => {
  const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(percentile(sorted, 50), 5);
  assert.equal(percentile(sorted, 95), 10);
  assert.equal(percentile(sorted, 0), 1);
  assert.equal(percentile([], 99), 0);
});

test('summarizeLatencies does not mutate its input', () => {
  const input = [5, 1, 3];
  const s = summarizeLatencies(input);
  assert.deepEqual(input, [5, 1, 3]);
  assert.equal(s.count, 3);
  assert.equal(s.min, 1);
  assert.equal(s.max, 5);
  assert.equal(s.mean, 3);
  assert.equal(summarizeLatencies([]).p99, 0);
});

test('perSecond and bytesToMiB', () => {
  assert.equal(perSecond(500, 2000), 250);
  assert.equal(perSecond(5, 0), 0);
  assert.equal(bytesToMiB(1024 * 1024 * 3), 3);
});

test('timers measure elapsed time', async () => {
  const t = startTimer();
  const { result, ms } = await timeAsync(async () => {
    await new Promise((r) => setTimeout(r, 15));
    return 42;
  });
  assert.equal(result, 42);
  assert.ok(ms >= 10);
  assert.ok(t.elapsedMs() >= ms);
});

test('ui prints plain progress lines when not a TTY and aligned tables', () => {
  /** @type {string[]} */
  const out = [];
  const ui = createUi({
    out: { write: (s) => out.push(s), isTTY: false },
    err: { write: (s) => out.push(`E:${s}`) },
  });
  ui.progress('50%');
  ui.info('hello');
  ui.warn('careful');
  ui.table(['a', 'bb'], [['1', '2']]);
  assert.equal(out[0], '50%\n');
  assert.equal(out[1], 'hello\n');
  assert.equal(out[2], 'E:WARN careful\n');
  assert.match(out.join(''), /a {2}bb/);
});

test('ui rewrites the progress line in place on a TTY and ends it before other output', () => {
  /** @type {string[]} */
  const out = [];
  const ui = createUi({
    out: { write: (s) => out.push(s), isTTY: true },
    err: { write: () => {} },
  });
  ui.progress('10%');
  ui.info('done');
  assert.ok(out[0].startsWith('\r'));
  assert.equal(out[1], '\n');
  assert.equal(out[2], 'done\n');
});

const baseConfig = {
  MONGODB_URI: 'mongodb+srv://u:p@atlas.example.net/',
  MONGODB_DB: 'ecommerce_poc',
  DOCUMENTDB_URI: 'mongodb://u:p@localhost:27017/?tls=true',
  DOCUMENTDB_DB: 'ecommerce_poc',
  DOCUMENTDB_TLS_CA_FILE: './certs/global-bundle.pem',
  DB_MAX_POOL_SIZE: 25,
  DB_READ_PREFERENCE: 'primary',
  DB_WRITE_CONCERN: 'majority',
};

test('both targets share pool size, read preference and write concern', () => {
  const a = getTargetSettings(baseConfig, 'mongodb');
  const d = getTargetSettings(baseConfig, 'documentdb');
  for (const key of ['maxPoolSize', 'readPreference', 'writeConcern']) {
    assert.deepEqual(a.clientOptions[key], d.clientOptions[key]);
  }
  assert.equal(a.clientOptions.maxPoolSize, 25);
  assert.deepEqual(a.clientOptions.writeConcern, { w: 'majority' });
});

test('only DocumentDB gets the CA file and retryWrites=false', () => {
  const a = getTargetSettings(baseConfig, 'mongodb');
  const d = getTargetSettings(baseConfig, 'documentdb');
  assert.equal('tlsCAFile' in a.clientOptions, false);
  assert.equal('retryWrites' in a.clientOptions, false);
  assert.equal(d.clientOptions.tlsCAFile, './certs/global-bundle.pem');
  assert.equal(d.clientOptions.retryWrites, false);
});

test('connection options such as replicaSet are not injected, so the URI controls them', () => {
  const d = getTargetSettings(baseConfig, 'documentdb');
  assert.equal('replicaSet' in d.clientOptions, false);
  assert.equal('directConnection' in d.clientOptions, false);
});

test('getTargetSettings rejects an empty URI and parseWriteConcern handles numbers', () => {
  assert.throws(
    () => getTargetSettings({ ...baseConfig, DOCUMENTDB_URI: '' }, 'documentdb'),
    /DOCUMENTDB_URI/,
  );
  assert.equal(parseWriteConcern('1'), 1);
  assert.equal(parseWriteConcern('majority'), 'majority');
});

test('product indexes match the spec and are unique by name', () => {
  assert.equal(PRODUCT_INDEXES.length, 3);
  assert.equal(new Set(PRODUCT_INDEXES.map((i) => i.name)).size, 3);
  assert.deepEqual(PRODUCT_INDEXES[0].key, { categorySlug: 1, priceMinor: 1 });
});

test('reportTimestamp has no colons and markdownTable renders a header row', () => {
  assert.equal(reportTimestamp(new Date('2026-12-01T10:20:30.123Z')), '2026-12-01T10-20-30.123Z');
  assert.equal(markdownTable(['a', 'b'], [[1, 2]]), '| a | b |\n| --- | --- |\n| 1 | 2 |');
});

test('reports containing connection strings with credentials are refused', () => {
  assert.throws(() => assertNoSecrets('uri mongodb+srv://user:pass@host/db'), /connection string/);
  assert.throws(() => assertNoSecrets('mongodb://user:pass@localhost:27017/'), /connection string/);
  assert.doesNotThrow(() => assertNoSecrets('mongodb://localhost:27017/ has no credentials'));
});

test('writeReport writes matching .json and .md files', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'report-'));
  const paths = await writeReport({
    dir,
    app: 'loader',
    label: 'both',
    report: { ok: true },
    markdown: '# hi',
  });
  assert.deepEqual(JSON.parse(await readFile(paths.json, 'utf8')), { ok: true });
  assert.equal((await readFile(paths.markdown, 'utf8')).trim(), '# hi');
  assert.equal((await readdir(dir)).length, 2);
  await assert.rejects(
    writeReport({
      dir,
      app: 'loader',
      label: 'x',
      report: { u: 'mongodb://a:b@h/' },
      markdown: '',
    }),
    /connection string/,
  );
});

test('report metadata states the sizing note and the network path deviation', () => {
  const meta = buildReportMetadata({
    config: { REPORT_MONGODB_SPEC: 'm', REPORT_DOCUMENTDB_SPEC: 'd' },
    driverVersion: '6.22.0',
    serverVersions: { mongodb: '8.0.1' },
    deviations: ['extra'],
  });
  assert.equal(meta.driverVersion, '6.22.0');
  assert.match(String(meta.sizingParityNote), /twice the RAM/);
  assert.ok(Array.isArray(meta.deviations) && meta.deviations.length === 2);
});
