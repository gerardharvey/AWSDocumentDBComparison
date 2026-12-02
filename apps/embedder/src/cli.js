// @ts-check
// Embedder entry point: choose products -> embed with Voyage AI (cached) -> write identical vectors to each database
// -> build text and vector indexes -> verify -> write benchmark inputs and a report. Each stage is timed.
import { createRequire } from 'node:module';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { loadConfig } from '@poc/config';
import {
  createUi,
  getTargetSettings,
  buildReportMetadata,
  writeReport,
  timeAsync,
  findSwallowedNpmFlags,
  swallowedFlagsMessage,
} from '@poc/shared';
import { createVoyageClient } from '@poc/voyage-client';
import { parseCliArgs, USAGE } from './args.js';
import { cacheFileName, loadCacheIndex, openCacheAppender, planCacheWrite } from './cache.js';
import { selectFromNdjson, selectFromDatabase } from './source.js';
import { generateEmbeddings } from './generate.js';
import { runWrite } from './write.js';
import { ensureSearchIndexes } from './indexes.js';
import { buildBenchmarkQueries, loadExistingQueries, exportProductIds } from './queries.js';
import { verifyTargets } from './verify.js';
import { fixVectorTypesOnTarget } from './fix-types.js';
import {
  buildEmbedderReport,
  renderEmbedderMarkdown,
  embeddingDeviations,
} from './embed-report.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PROGRESS_INTERVAL_MS = 2000;
/** Flags that change what the app does; if npm swallowed one, refuse to run on the defaults. */
const NPM_CHECKED_FLAGS = [
  'target',
  'source',
  'refresh-stale',
  'skip-generate',
  'indexes-only',
  'fix-vector-types',
  'fix-limit',
  'min-rating',
  'min-reviews',
];

/**
 * Version of the mongodb driver in use, for the report.
 * @returns {string}
 */
function driverVersion() {
  try {
    return createRequire(import.meta.url)('mongodb/package.json').version;
  } catch {
    return 'unknown';
  }
}

/**
 * Server version of a target.
 * @param {import('@poc/shared').TargetSettings} settings
 * @returns {Promise<string>}
 * @throws {Error} When the target cannot be reached.
 */
async function describeTarget(settings) {
  const client = new MongoClient(settings.uri, settings.clientOptions);
  try {
    await client.connect();
    const info = await client.db(settings.dbName).admin().command({ buildInfo: 1 });
    return String(info.version);
  } finally {
    await client.close();
  }
}

/**
 * Wrap a progress callback so it runs at most once per interval.
 * @template {{ elapsedMs: number }} P
 * @param {(p: P) => void} fn
 * @returns {(p: P) => void}
 */
function throttle(fn) {
  let last = -Infinity;
  return (p) => {
    if (p.elapsedMs - last < PROGRESS_INTERVAL_MS) return;
    last = p.elapsedMs;
    fn(p);
  };
}

/**
 * Format seconds as h:mm:ss.
 * @param {number} seconds
 * @returns {string}
 */
function clock(seconds) {
  if (!Number.isFinite(seconds)) return '-';
  const s = Math.round(seconds);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Run the embedder.
 * @param {string[]} argv Arguments after the script name.
 * @returns {Promise<number>} Exit code: 0 on success, 1 on a failed stage or verification, 2 on bad usage.
 */
export async function run(argv) {
  const ui = createUi();
  // `npm run embed --target documentdb` (no "--") hands this app nothing and would default to both databases.
  const swallowed = findSwallowedNpmFlags(argv, NPM_CHECKED_FLAGS);
  if (swallowed.length > 0) {
    ui.error(swallowedFlagsMessage(swallowed, 'embed'));
    return 2;
  }
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    ui.error(/** @type {Error} */ (err).message);
    ui.info(USAGE);
    return 2;
  }
  if (args.help) {
    ui.info(USAGE);
    return 0;
  }

  /** @type {Record<string, number>} */
  const stageMs = {};
  /** @type {<T>(name: string, fn: () => Promise<T>) => Promise<T>} */
  const stage = async (name, fn) => {
    const { result, ms } = await timeAsync(fn);
    stageMs[name] = ms;
    return result;
  };
  const num = (/** @type {number} */ n) => n.toLocaleString('en-GB');

  try {
    const config = loadConfig(args.overrides);
    /** @type {('mongodb' | 'documentdb')[]} */
    const targetNames = args.target === 'both' ? ['mongodb', 'documentdb'] : [args.target];
    const settingsList = targetNames.map((t) => getTargetSettings(config, t));
    const rule = {
      minRating: config.EMBED_MIN_RATING,
      minReviews: config.EMBED_MIN_REVIEWS,
      model: config.VOYAGE_MODEL,
      dimension: config.VOYAGE_OUTPUT_DIMENSION,
    };
    const cacheDir = path.join(ROOT, 'data', 'cache');
    const benchDir = path.join(ROOT, 'data', 'benchmark');
    const cachePath = path.join(cacheDir, cacheFileName(rule.model, rule.dimension));
    const productsPath = path.join(cacheDir, 'products.ndjson');
    ui.info(
      `Embedding subset: rating >= ${rule.minRating} and reviews >= ${rule.minReviews}; model ${rule.model}, ${rule.dimension} dimensions`,
    );

    if (args.fixVectorTypes) {
      let ok = true;
      for (const settings of settingsList) {
        ui.info(`Repairing vector element types on ${settings.name}...`);
        ui.progress(`  [${settings.name}] running the $merge aggregation on the server...`);
        const r = await fixVectorTypesOnTarget(settings, { limit: args.fixLimit });
        ui.endProgress();
        ui.info(
          `  ${settings.name}: ${num(r.before)} with an Int32 element, ${num(r.fixed)} repaired, ${num(r.after)} remaining (${(r.ms / 1000).toFixed(1)} s, ${r.passes} pass(es))`,
        );
        if (r.after > 0 && !args.fixLimit) ok = false;
      }
      return ok ? 0 : 1;
    }

    ui.info('Checking connections...');
    /** @type {Record<string, string>} */
    const serverVersions = {};
    for (const s of settingsList) {
      serverVersions[s.name] = await describeTarget(s);
      ui.info(`  ${s.name}: server ${serverVersions[s.name]}`);
    }

    const needsVoyage = !args.skipGenerate && !args.indexesOnly;
    const voyage = config.VOYAGE_API_KEY
      ? createVoyageClient({
          apiKey: config.VOYAGE_API_KEY,
          baseUrl: config.VOYAGE_BASE_URL,
          model: config.VOYAGE_MODEL,
          dimension: config.VOYAGE_OUTPUT_DIMENSION,
          maxRetries: config.VOYAGE_MAX_RETRIES,
          onRetry: ({ status, attempt, delayMs }) =>
            ui.warn(
              `Voyage retry ${attempt} after ${status ?? 'network error'}, waiting ${Math.round(delayMs)} ms`,
            ),
        })
      : null;
    if (needsVoyage && !voyage) throw new Error('VOYAGE_API_KEY is not set');

    // 1. Choose products. The cache index is read first so the choice can skip products already embedded.
    // --indexes-only needs no vectors, so it skips the multi-gigabyte cache and only counts the subset.
    /** @type {import('./cache.js').CacheIndex} */
    let cacheIndex = { latest: new Map(), lines: 0, incomplete: 0 };
    if (!args.indexesOnly) {
      ui.info('Reading the embedding cache...');
      cacheIndex = await stage('cache index', () => loadCacheIndex(cachePath));
      ui.info(
        `  ${num(cacheIndex.latest.size)} cached vectors${cacheIndex.incomplete > 0 ? `, ${cacheIndex.incomplete} incomplete line(s) ignored` : ''}`,
      );
    }
    ui.info(
      args.source === 'cache'
        ? 'Selecting products from data/cache/products.ndjson...'
        : `Selecting stale or unembedded products from ${args.source}...`,
    );
    const selection = await stage('select products', () =>
      args.source === 'cache'
        ? selectFromNdjson({
            productsPath,
            rule,
            cacheIndex,
            countOnly: args.indexesOnly,
            onProgress: (n) => ui.progress(`  scanned ${num(n)} products`),
          })
        : selectFromDatabase({
            settings: getTargetSettings(config, args.source),
            rule,
            cacheIndex,
            countOnly: args.indexesOnly,
          }),
    );
    ui.endProgress();
    ui.info(
      `  ${num(selection.eligible)} in the subset; ${num(selection.cacheHits)} already cached, ${num(selection.todo.length)} to embed`,
    );

    // 2. Generate with Voyage AI (not database time).
    /** @type {Awaited<ReturnType<typeof generateEmbeddings>> | null} */
    let generated = null;
    if (!args.indexesOnly && selection.todo.length > 0) {
      if (args.skipGenerate) {
        throw new Error(
          `${num(selection.todo.length)} products have no cached embedding; run without --skip-generate`,
        );
      }
      ui.info('Generating embeddings with Voyage AI...');
      const appender = await openCacheAppender(cachePath);
      const total = selection.todo.length;
      const cache = {
        // Keep the in-memory index current so the write plan does not have to re-read a multi-gigabyte file.
        async append(/** @type {{ id: string, hash: string, embedding: number[] }[]} */ entries) {
          await appender.append(entries);
          for (const e of entries)
            cacheIndex.latest.set(e.id, { hash: e.hash, line: cacheIndex.lines++ });
        },
      };
      try {
        generated = await stage('voyage generation', () =>
          generateEmbeddings({
            todo: selection.todo,
            client: /** @type {NonNullable<typeof voyage>} */ (voyage),
            cache,
            batchSize: config.VOYAGE_BATCH_SIZE,
            concurrency: config.VOYAGE_CONCURRENCY,
            onProgress: throttle((p) => {
              const rate = p.elapsedMs > 0 ? p.done / (p.elapsedMs / 1000) : 0;
              const eta = rate > 0 ? (total - p.done) / rate : Infinity;
              ui.progress(
                `  ${num(p.done)}/${num(total)} (${((p.done / total) * 100).toFixed(1)}%) ${rate.toFixed(0)} products/s ${num(Math.round(p.tokens / (p.elapsedMs / 1000)))} tokens/s ETA ${clock(eta)} retries ${p.retries}`,
              );
            }),
          }),
        );
      } finally {
        ui.endProgress();
        await appender.close();
      }
      ui.info(
        `  embedded ${num(generated.embedded)} products, ${num(generated.tokens)} tokens in ${(generated.wallMs / 1000).toFixed(1)} s`,
      );
    }

    // 3. Write the cached vectors to each database, one target at a time so they do not share client CPU or network.
    /** @type {Record<string, any>} */
    const targets = Object.fromEntries(
      settingsList.map((s) => [
        s.name,
        { serverVersion: serverVersions[s.name], write: null, indexes: null },
      ]),
    );
    if (!args.indexesOnly) {
      const plan = planCacheWrite(cacheIndex, selection.wanted);
      if (plan.missing.length > 0) {
        throw new Error(
          `No usable cached vector for products such as ${plan.missing.slice(0, 5).join(', ')}`,
        );
      }
      for (const settings of settingsList) {
        ui.info(`Writing ${num(plan.count)} embeddings to ${settings.name}...`);
        const write = await stage(`write ${settings.name}`, () =>
          runWrite({
            settings,
            cachePath,
            keep: plan.keep,
            count: plan.count,
            batchSize: config.EMBED_WRITE_BATCH_SIZE,
            workers: config.EMBED_WRITE_WORKERS,
            concurrency: config.EMBED_WRITE_CONCURRENCY,
            model: rule.model,
            dimension: rule.dimension,
            onProgress: throttle((p) => {
              const rate = p.elapsedMs > 0 ? p.written / (p.elapsedMs / 1000) : 0;
              ui.progress(
                `  [${settings.name}] ${num(p.written)}/${num(plan.count)} written, ${p.failed} failed, ${num(Math.round(rate))} products/s`,
              );
            }),
          }),
        );
        ui.endProgress();
        targets[settings.name].write = write;
      }
    }

    // 4. Text and vector indexes, timed until each can be queried.
    for (const settings of settingsList) {
      ui.info(`Building search indexes on ${settings.name}...`);
      targets[settings.name].indexes = await stage(`indexes ${settings.name}`, () =>
        ensureSearchIndexes(settings, {
          dimension: rule.dimension,
          m: config.HNSW_M,
          efConstruction: config.HNSW_EF_CONSTRUCTION,
          candidates: config.VECTOR_CANDIDATES,
          timeoutMs: config.EMBED_INDEX_TIMEOUT_MINUTES * 60_000,
          onStatus: (m) => ui.progress(`  [${settings.name}] ${m}`),
        }),
      );
      ui.endProgress();
    }

    // 5. Benchmark inputs, before verification so the overlap check can use the query vectors.
    const queriesTxt = path.join(benchDir, 'queries.txt');
    const queriesJson = path.join(benchDir, 'queries.json');
    /** @type {Record<string, number> | null} */
    let queryBuild = null;
    /** @type {{ text: string, vector: number[] }[]} */
    let queries;
    if (voyage && !args.skipGenerate) {
      ui.info('Embedding benchmark queries...');
      queryBuild = await stage('benchmark queries', () =>
        buildBenchmarkQueries({
          queriesTxt,
          queriesJson,
          client: voyage,
          batchSize: config.VOYAGE_BATCH_SIZE,
        }),
      );
      queries = JSON.parse(await readFile(queriesJson, 'utf8'));
    } else {
      queries = await loadExistingQueries({ queriesTxt, queriesJson, dimension: rule.dimension });
    }
    /** @type {{ total: number, exported: number } | null} */
    let productIds = null;
    try {
      const meta = JSON.parse(await readFile(path.join(cacheDir, 'products.meta.json'), 'utf8'));
      productIds = await stage('export product ids', () =>
        exportProductIds({
          productsPath,
          categories: meta.categories,
          outPath: path.join(benchDir, 'product-ids.json'),
        }),
      );
    } catch (err) {
      ui.warn(`Could not export product-ids.json: ${/** @type {Error} */ (err).message}`);
    }

    // 6. Verify.
    ui.info('Verifying...');
    const verification = await stage('verify', () =>
      verifyTargets({
        targets: settingsList,
        expected: selection.eligible,
        dimension: rule.dimension,
        queryVectors: queries.map((q) => q.vector),
        candidates: config.VECTOR_CANDIDATES,
        onStatus: (m) => ui.progress(`  ${m}`),
      }),
    );
    ui.endProgress();

    // 7. Report.
    const report = buildEmbedderReport({
      metadata: buildReportMetadata({
        config,
        driverVersion: driverVersion(),
        serverVersions,
        deviations: embeddingDeviations({
          eligible: selection.eligible,
          dimension: rule.dimension,
          minRating: rule.minRating,
          minReviews: rule.minReviews,
          hnswM: config.HNSW_M,
          efConstruction: config.HNSW_EF_CONSTRUCTION,
        }),
      }),
      settings: {
        minRating: rule.minRating,
        minReviews: rule.minReviews,
        source: args.source,
        indexesOnly: args.indexesOnly,
        skipGenerate: args.skipGenerate,
        voyage: {
          model: rule.model,
          dimension: rule.dimension,
          batchSize: config.VOYAGE_BATCH_SIZE,
          concurrency: config.VOYAGE_CONCURRENCY,
          maxRetries: config.VOYAGE_MAX_RETRIES,
          baseUrl: config.VOYAGE_BASE_URL,
        },
        write: {
          batchSize: config.EMBED_WRITE_BATCH_SIZE,
          workers: config.EMBED_WRITE_WORKERS,
          concurrency: config.EMBED_WRITE_CONCURRENCY,
        },
        vector: {
          candidates: config.VECTOR_CANDIDATES,
          m: config.HNSW_M,
          efConstruction: config.HNSW_EF_CONSTRUCTION,
        },
        writeConcern: config.DB_WRITE_CONCERN,
      },
      selection: {
        scanned: selection.scanned,
        eligible: selection.eligible,
        cacheHits: selection.cacheHits,
        toEmbed: selection.todo.length,
      },
      generate: generated,
      targets,
      queries: queryBuild,
      productIds,
      verification,
      stageMs: Object.fromEntries(Object.entries(stageMs).map(([k, v]) => [k, Math.round(v)])),
    });
    const paths = await writeReport({
      dir: path.join(ROOT, 'reports'),
      app: 'embedder',
      label: args.target,
      report,
      markdown: renderEmbedderMarkdown(report),
    });

    ui.info('');
    ui.table(
      [
        'Target',
        'Written',
        'Write time (s)',
        'Products/s',
        'Text index (s)',
        'Vector index (s)',
        'Verified',
      ],
      verification.targets.map((v) => {
        const t = targets[v.target];
        return [
          v.target,
          t.write ? num(t.write.written) : '-',
          t.write ? (t.write.wallMs / 1000).toFixed(1) : '-',
          t.write ? num(Math.round(t.write.productsPerSecond)) : '-',
          (t.indexes.text.ms / 1000).toFixed(1),
          (t.indexes.vector.ms / 1000).toFixed(1),
          v.ok ? 'yes' : 'NO',
        ];
      }),
    );
    ui.info(`\nReport: ${path.relative(ROOT, paths.markdown)}`);
    const failed = Object.values(targets).some(
      (t) => t.write && (t.write.failed > 0 || t.write.missing > 0),
    );
    return verification.ok && !failed ? 0 : 1;
  } catch (err) {
    ui.endProgress();
    ui.error(/** @type {Error} */ (err).message);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  // Exit quietly when output is piped to something that closes early, such as `| head`.
  process.stdout.on('error', (err) => {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'EPIPE') process.exit(0);
    throw err;
  });
  process.exitCode = await run(process.argv.slice(2));
}
