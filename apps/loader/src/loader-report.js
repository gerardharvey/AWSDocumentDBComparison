// @ts-check
// Builds the ingestion report: one column per target and a ratio column. States facts only.
import { markdownTable } from '@poc/shared';

const TARGET_LABELS = { mongodb: 'MongoDB Atlas', documentdb: 'Amazon DocumentDB' };

/**
 * @typedef {object} LoaderSettings
 * @property {number} batchSize
 * @property {number} workers
 * @property {number} concurrency
 * @property {boolean} parallelTargets
 * @property {boolean} drop
 * @property {string} writeConcern
 * @property {number} poolSize
 * @property {string} readPreference
 */

/**
 * Assemble the machine-readable report.
 * @param {object} args
 * @param {Record<string, unknown>} args.metadata Output of buildReportMetadata.
 * @param {LoaderSettings} args.settings Loader tuning settings.
 * @param {import('./prepare.js').PrepareResult} args.prepare Prepare-step result.
 * @param {string} args.rejectsFile Name of the rejects file.
 * @param {import('./load-target.js').TargetResult[]} args.results One entry per loaded target.
 * @returns {Record<string, unknown>} JSON-safe report.
 */
export function buildLoaderReport({ metadata, settings, prepare, rejectsFile, results }) {
  return {
    app: 'loader',
    metadata,
    settings,
    prepare: {
      rows: prepare.rows,
      valid: prepare.valid,
      rejected: prepare.rejected,
      rejectReasons: prepare.rejectReasons,
      categories: prepare.categories.length,
      rejectsFile,
      ms: Math.round(prepare.ms),
    },
    targets: Object.fromEntries(results.map((r) => [r.target, r])),
  };
}

/**
 * Format a number for the report.
 * @param {number} n
 * @param {number} [digits]
 * @returns {string}
 */
const fmt = (n, digits = 0) =>
  n.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/**
 * Ratio of DocumentDB to Atlas as text, or an empty cell when either side is missing or zero.
 * @param {number | undefined} atlas
 * @param {number | undefined} docdb
 * @returns {string}
 */
function ratio(atlas, docdb) {
  if (atlas === undefined || docdb === undefined || atlas === 0) return '';
  return `${(docdb / atlas).toFixed(2)}x`;
}

/**
 * Render the human-readable report.
 * @param {Record<string, any>} report Output of buildLoaderReport.
 * @returns {string} Markdown.
 */
export function renderLoaderMarkdown(report) {
  const a = report.targets.mongodb;
  const d = report.targets.documentdb;
  const meta = report.metadata;
  const dash = '-';

  /**
   * One table row. A numeric pick adds a ratio; a text pick leaves the ratio blank.
   * @param {string} label
   * @param {(t: any) => number | string} pick
   * @param {number} [digits]
   */
  const row = (label, pick, digits = 0) => {
    const av = a ? pick(a) : undefined;
    const dv = d ? pick(d) : undefined;
    const show = (/** @type {number | string | undefined} */ v) =>
      v === undefined ? dash : typeof v === 'number' ? fmt(v, digits) : v;
    const numeric = typeof av === 'number' && typeof dv === 'number';
    return [label, show(av), show(dv), numeric ? ratio(av, dv) : ''];
  };

  const rows = [
    row('Server version', (t) => t.serverVersion),
    row('Documents expected', (t) => t.expected),
    row('Documents inserted', (t) => t.ingest.inserted),
    row('Documents failed', (t) => t.ingest.failed),
    row('Count after ingest', (t) => t.countAfter),
    row('Count matches expected', (t) => (t.countMatch ? 'yes' : 'NO')),
    row('Wall time (s)', (t) => t.ingest.wallMs / 1000, 2),
    row('Documents per second', (t) => t.ingest.docsPerSecond),
    row('BSON MiB per second', (t) => t.ingest.mibPerSecond, 2),
    row('Batch latency p50 (ms)', (t) => t.ingest.batchLatencyMs.p50, 1),
    row('Batch latency p95 (ms)', (t) => t.ingest.batchLatencyMs.p95, 1),
    row('Batch latency p99 (ms)', (t) => t.ingest.batchLatencyMs.p99, 1),
    row('Batch latency max (ms)', (t) => t.ingest.batchLatencyMs.max, 1),
    row('Retries', (t) => t.ingest.retries),
    row('Already present on retry', (t) => t.ingest.alreadyPresent),
    row('Index build time (s)', (t) => t.indexes.ms / 1000, 2),
  ];

  const s = report.settings;
  const p = report.prepare;
  const lines = [
    '# Loader report',
    '',
    `Generated ${meta.timestamp}. Git commit ${meta.gitCommit}. Node ${meta.nodeVersion}, mongodb driver ${meta.driverVersion}.`,
    '',
    '## Setup',
    '',
    `- MongoDB: ${meta.mongodbSpec}`,
    `- DocumentDB: ${meta.documentdbSpec}`,
    `- Client host: ${meta.clientHost.cpus} CPUs, ${meta.clientHost.memoryGiB} GiB RAM, ${meta.clientHost.platform}/${meta.clientHost.arch}`,
    `- Batch size ${s.batchSize}, ${s.workers} workers per target, ${s.concurrency} batches in flight per worker, pool size ${s.poolSize}`,
    `- Write concern ${s.writeConcern}, read preference ${s.readPreference}, targets loaded ${s.parallelTargets ? 'in parallel' : 'one after the other'}, collections dropped first: ${s.drop ? 'yes' : 'no'}`,
    `- ${meta.sizingParityNote}`,
    '',
    '## Deviations from parity',
    '',
    ...meta.deviations.map((/** @type {string} */ x) => `- ${x}`),
    '',
    '## Prepare (not part of ingest time)',
    '',
    `- CSV rows read: ${fmt(p.rows)}, valid products: ${fmt(p.valid)}, rejected: ${fmt(p.rejected)} (${
      Object.entries(p.rejectReasons)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ') || 'none'
    })`,
    `- Categories: ${fmt(p.categories)}. Prepare time: ${fmt(p.ms / 1000, 1)} s. Rejects file: ${p.rejectsFile}`,
    '',
    '## Ingest',
    '',
    markdownTable(['Metric', 'MongoDB Atlas', 'Amazon DocumentDB', 'DocumentDB / Atlas'], rows),
    '',
    'The timer starts just before the first batch is sent and stops when the last acknowledgement arrives. Reading the prepared file overlaps with sending and is included for both targets. Index build time is measured separately from ingest.',
  ];

  const errors = Object.values(report.targets).flatMap((t) =>
    /** @type {any} */ (t).ingest.errors.map(
      (/** @type {string} */ e) =>
        `${TARGET_LABELS[/** @type {'mongodb'} */ (/** @type {any} */ (t).target)]}: ${e}`,
    ),
  );
  if (errors.length > 0) lines.push('', '## Sample errors', '', ...errors.map((e) => `- ${e}`));
  return lines.join('\n');
}
