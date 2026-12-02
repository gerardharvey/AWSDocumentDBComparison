// @ts-check
// Builds the embedding report: subset, Voyage generation, per-target write and index times, verification. Facts only.
import { markdownTable } from '@poc/shared';

/** BSON stores each JavaScript number as an 8-byte double. */
const BYTES_PER_STORED_NUMBER = 8;

/**
 * Deviations and notes specific to the embedding phase, added to the common list.
 * @param {{ eligible: number, dimension: number, minRating: number, minReviews: number, hnswM: number, efConstruction: number }} s
 * @returns {string[]}
 */
export function embeddingDeviations(s) {
  const vectorGiB = (s.eligible * s.dimension * BYTES_PER_STORED_NUMBER) / 2 ** 30;
  return [
    `Vector search covers only the embedding subset (rating >= ${s.minRating} and >= ${s.minReviews} reviews, ${s.eligible.toLocaleString('en-GB')} products); text search and all non-vector scenarios cover every product.`,
    `Embeddings are stored as plain arrays of doubles on both targets (${BYTES_PER_STORED_NUMBER} bytes per number), about ${vectorGiB.toFixed(1)} GiB of vector data per database before index overhead.`,
    `HNSW m=${s.hnswM} and efConstruction=${s.efConstruction} are applied to DocumentDB; Atlas builds its HNSW index with its own defaults because it does not expose these settings in the index definition used here.`,
    'Voyage generation time does not depend on the database and is not credited to either one.',
  ];
}

/**
 * Assemble the machine-readable report.
 * @param {object} args
 * @param {Record<string, unknown>} args.metadata Output of buildReportMetadata.
 * @param {Record<string, unknown>} args.settings Tuning settings used.
 * @param {Record<string, unknown>} args.selection Subset and cache counts.
 * @param {Record<string, unknown> | null} args.generate Voyage generation result, or null when skipped.
 * @param {Record<string, any>} args.targets Per-target write and index results, keyed by target name.
 * @param {Record<string, unknown> | null} args.queries Benchmark query build result.
 * @param {Record<string, unknown> | null} args.productIds Exported id sample.
 * @param {Record<string, unknown> | null} args.verification
 * @param {Record<string, number>} args.stageMs Wall time of each stage in milliseconds.
 * @returns {Record<string, unknown>}
 */
export function buildEmbedderReport(args) {
  return { app: 'embedder', ...args };
}

/**
 * @param {number} n
 * @param {number} [digits]
 * @returns {string}
 */
const fmt = (n, digits = 0) =>
  n.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/**
 * Render the human-readable report.
 * @param {Record<string, any>} report Output of buildEmbedderReport.
 * @returns {string} Markdown.
 */
export function renderEmbedderMarkdown(report) {
  const meta = report.metadata;
  const s = report.settings;
  const sel = report.selection;
  const g = report.generate;
  const a = report.targets.mongodb;
  const d = report.targets.documentdb;

  /** @param {number | undefined} x @param {number | undefined} y */
  const ratio = (x, y) =>
    x === undefined || y === undefined || x === 0 ? '' : `${(y / x).toFixed(2)}x`;
  /**
   * @param {string} label
   * @param {(t: any) => number | string | undefined} pick
   * @param {number} [digits]
   */
  const row = (label, pick, digits = 0) => {
    const av = a ? pick(a) : undefined;
    const dv = d ? pick(d) : undefined;
    const show = (/** @type {number | string | undefined} */ v) =>
      v === undefined ? '-' : typeof v === 'number' ? fmt(v, digits) : v;
    return [
      label,
      show(av),
      show(dv),
      typeof av === 'number' && typeof dv === 'number' ? ratio(av, dv) : '',
    ];
  };
  /** @param {any} t @param {'text' | 'vector'} which */
  const indexCell = (t, which) => {
    const i = t.indexes?.[which];
    if (!i) return undefined;
    return i.existed ? `${fmt(i.ms / 1000, 2)} (index already existed)` : i.ms / 1000;
  };

  const lines = [
    '# Embedding report',
    '',
    `Generated ${meta.timestamp}. Git commit ${meta.gitCommit}. Node ${meta.nodeVersion}, mongodb driver ${meta.driverVersion}.`,
    '',
    '## Setup',
    '',
    `- MongoDB: ${meta.mongodbSpec}`,
    `- DocumentDB: ${meta.documentdbSpec}`,
    `- Client host: ${meta.clientHost.cpus} CPUs, ${meta.clientHost.memoryGiB} GiB RAM, ${meta.clientHost.platform}/${meta.clientHost.arch}`,
    `- Embedding subset: rating >= ${s.minRating} and reviews >= ${s.minReviews}`,
    `- Voyage: model ${s.voyage.model}, ${s.voyage.dimension} dimensions, batch size ${s.voyage.batchSize}, ${s.voyage.concurrency} requests in flight, max ${s.voyage.maxRetries} retries, endpoint ${s.voyage.baseUrl}`,
    `- Database write: ${s.write.batchSize} products per bulkWrite, ${s.write.workers} workers per target, ${s.write.concurrency} bulkWrites in flight per worker, write concern ${s.writeConcern}`,
    `- Vector search settings: candidates (numCandidates / efSearch) ${s.vector.candidates}, DocumentDB m ${s.vector.m}, efConstruction ${s.vector.efConstruction}`,
    `- Source: ${s.source}. Targets written one after the other.`,
    `- ${meta.sizingParityNote}`,
    '',
    '## Deviations from parity and notes',
    '',
    ...meta.deviations.map((/** @type {string} */ x) => `- ${x}`),
    '',
    '## Products',
    '',
    markdownTable(
      ['Metric', 'Value'],
      [
        ['Products scanned', fmt(sel.scanned)],
        ['Products in the embedding subset', fmt(sel.eligible)],
        ['Cache hits (vector already cached)', fmt(sel.cacheHits)],
        ['Products to embed this run', fmt(sel.toEmbed)],
      ],
    ),
  ];

  lines.push('', '## Voyage AI generation', '');
  if (g) {
    lines.push(
      markdownTable(
        ['Metric', 'Value'],
        [
          ['Products embedded', fmt(g.embedded)],
          ['Tokens used', fmt(g.tokens)],
          ['Requests', fmt(g.requests)],
          ['Retries', fmt(g.retries)],
          ['Wall time (s)', fmt(g.wallMs / 1000, 1)],
          ['Products per second', fmt(g.productsPerSecond, 1)],
          ['Tokens per second', fmt(g.tokensPerSecond, 0)],
        ],
      ),
    );
  } else {
    lines.push('Skipped: nothing needed embedding, or --skip-generate / --indexes-only was given.');
  }

  lines.push('', '## Database write and indexes', '');
  const written = [
    row('Server version', (t) => t.serverVersion),
    row('Products to write', (t) => t.write?.expected),
    row('Products written', (t) => t.write?.written),
    row('Products not found', (t) => t.write?.missing),
    row('Products failed', (t) => t.write?.failed),
    row('Write wall time (s)', (t) => (t.write ? t.write.wallMs / 1000 : undefined), 2),
    row('Products per second', (t) => t.write?.productsPerSecond),
    row('Batch latency p50 (ms)', (t) => t.write?.batchLatencyMs.p50, 1),
    row('Batch latency p95 (ms)', (t) => t.write?.batchLatencyMs.p95, 1),
    row('Batch latency p99 (ms)', (t) => t.write?.batchLatencyMs.p99, 1),
    row('Batch latency max (ms)', (t) => t.write?.batchLatencyMs.max, 1),
    row('Retries', (t) => t.write?.retries),
    row('Text index until queryable (s)', (t) => indexCell(t, 'text'), 2),
    row('Vector index until queryable (s)', (t) => indexCell(t, 'vector'), 2),
  ];
  lines.push(
    markdownTable(['Metric', 'MongoDB Atlas', 'Amazon DocumentDB', 'DocumentDB / Atlas'], written),
  );
  lines.push(
    '',
    'The write timer starts just before the workers are told to go and stops at the last acknowledgement. Index time runs from the create call until a query succeeds (Atlas: the index reports queryable; DocumentDB: a probe query returns).',
  );

  const v = report.verification;
  lines.push('', '## Verification', '');
  if (v) {
    lines.push(
      markdownTable(
        ['Target', 'Expected', 'With embedding', 'Correct length', 'Result'],
        v.targets.map((/** @type {any} */ t) => [
          t.target,
          fmt(t.expected),
          fmt(t.withEmbedding),
          fmt(t.correctLength),
          t.ok ? 'pass' : 'FAIL',
        ]),
      ),
    );
    if (v.identicalVectors) {
      lines.push(
        '',
        `- Identical vectors: ${v.identicalVectors.identical} of ${v.identicalVectors.sampled} sampled products are exactly equal on both targets${v.identicalVectors.different.length > 0 ? ` (different: ${v.identicalVectors.different.join(', ')})` : ''}.`,
      );
    }
    if (v.topKOverlap) {
      lines.push(
        `- Top-${v.topKOverlap.k} overlap on ${v.topKOverlap.queries} identical vector queries (information only): mean ${v.topKOverlap.meanOverlap.toFixed(2)}, minimum ${v.topKOverlap.minOverlap}.`,
      );
    }
    lines.push(`- Overall: ${v.ok ? 'pass' : 'FAIL'}`);
  } else {
    lines.push('Not run.');
  }

  lines.push('', '## Benchmark inputs', '');
  lines.push(
    report.queries
      ? `- Queries embedded: ${report.queries.count} (${fmt(report.queries.tokens)} tokens) into data/benchmark/queries.json.`
      : '- Queries: not regenerated.',
  );
  if (report.productIds) {
    lines.push(
      `- Product ids exported: ${fmt(report.productIds.exported)} of ${fmt(report.productIds.total)} into data/benchmark/product-ids.json.`,
    );
  }

  lines.push(
    '',
    '## Stage times',
    '',
    markdownTable(
      ['Stage', 'Seconds'],
      Object.entries(/** @type {Record<string, number>} */ (report.stageMs)).map(([k, ms]) => [
        k,
        fmt(ms / 1000, 1),
      ]),
    ),
  );
  const errors = Object.entries(report.targets).flatMap(([name, t]) =>
    (t.write?.errors ?? []).map((/** @type {string} */ e) => `${name}: ${e}`),
  );
  if (errors.length > 0) lines.push('', '## Sample errors', '', ...errors.map((e) => `- ${e}`));
  return lines.join('\n');
}
