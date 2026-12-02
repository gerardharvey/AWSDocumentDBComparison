// @ts-check
// Loader entry point: CSV -> neutral NDJSON cache -> timed bulk ingest into one or both databases -> report.
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '@poc/config';
import {
  createUi,
  getTargetSettings,
  buildReportMetadata,
  reportTimestamp,
  writeReport,
  findSwallowedNpmFlags,
  swallowedFlagsMessage,
} from '@poc/shared';
import { parseCliArgs, USAGE } from './args.js';
import { prepareProducts, loadPreparedProducts } from './prepare.js';
import { loadTarget, describeTarget } from './load-target.js';
import { buildLoaderReport, renderLoaderMarkdown } from './loader-report.js';

/** Flags that change what the app does; if npm swallowed one, refuse to run on the defaults. */
const NPM_CHECKED_FLAGS = ['target', 'drop', 'parallel-targets', 'skip-prepare'];

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Ask the user to confirm dropping collections. Refuses when there is no terminal to ask on.
 * @param {string[]} descriptions Human-readable target names with database names.
 * @returns {Promise<boolean>} True when the user typed "drop".
 * @throws {Error} When stdin is not a terminal.
 */
async function confirmDrop(descriptions) {
  if (!process.stdin.isTTY) {
    throw new Error('--drop needs confirmation; pass --yes when running without a terminal');
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(
    `This drops "products" and "categories" in: ${descriptions.join(', ')}.\nType "drop" to continue: `,
  );
  rl.close();
  return answer.trim().toLowerCase() === 'drop';
}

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
 * Run the loader.
 * @param {string[]} argv Arguments after the script name.
 * @returns {Promise<number>} Process exit code: 0 on success, 1 on load failures, 2 on bad usage.
 */
export async function run(argv) {
  const ui = createUi();
  // `npm run load --drop` (no "--") hands this app nothing: the drop would be skipped and both databases targeted.
  const swallowed = findSwallowedNpmFlags(argv, NPM_CHECKED_FLAGS);
  if (swallowed.length > 0) {
    ui.error(swallowedFlagsMessage(swallowed, 'load'));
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

  try {
    const config = loadConfig(args.overrides);
    /** @type {('mongodb' | 'documentdb')[]} */
    const targets = args.target === 'both' ? ['mongodb', 'documentdb'] : [args.target];
    const settingsList = targets.map((t) => getTargetSettings(config, t));

    ui.info('Checking connections...');
    /** @type {Record<string, string>} */
    const serverVersions = {};
    for (const s of settingsList) {
      serverVersions[s.name] = await describeTarget(s);
      ui.info(`  ${s.name}: server ${serverVersions[s.name]}`);
    }

    const cacheDir = path.join(ROOT, 'data', 'cache');
    const stamp = reportTimestamp();
    const rejectsFile = `loader-rejects-${stamp}.ndjson`;
    ui.info(
      args.skipPrepare
        ? 'Reusing the prepared cache...'
        : 'Preparing products from the CSV (not timed as ingest)...',
    );
    const prepared = args.skipPrepare
      ? await loadPreparedProducts(cacheDir)
      : await prepareProducts({
          csvPath: path.resolve(ROOT, config.LOAD_CSV_PATH),
          cacheDir,
          rejectsPath: path.join(ROOT, 'reports', rejectsFile),
          onProgress: (rows) => ui.progress(`  read ${rows.toLocaleString('en-GB')} CSV rows`),
        });
    ui.info(
      `  ${prepared.valid.toLocaleString('en-GB')} valid products, ${prepared.rejected.toLocaleString('en-GB')} rejected, ${prepared.categories.length} categories`,
    );

    if (args.drop && !args.yes) {
      const ok = await confirmDrop(settingsList.map((s) => `${s.name} (database ${s.dbName})`));
      if (!ok) {
        ui.info('Cancelled. Nothing was dropped.');
        return 1;
      }
    }

    let lastPrint = 0;
    /** @param {string} name */
    const progressFor =
      (name) => (/** @type {{ inserted: number, failed: number, elapsedMs: number }} */ p) => {
        if (p.elapsedMs - lastPrint < 2000) return;
        lastPrint = p.elapsedMs;
        const rate = p.elapsedMs > 0 ? Math.round(p.inserted / (p.elapsedMs / 1000)) : 0;
        ui.progress(
          `  [${name}] ${p.inserted.toLocaleString('en-GB')} inserted, ${p.failed} failed, ${rate.toLocaleString('en-GB')} docs/s`,
        );
      };
    const loadOne = async (/** @type {import('@poc/shared').TargetSettings} */ settings) => {
      ui.info(`Loading ${settings.name}...`);
      const result = await loadTarget({
        settings,
        prepared,
        options: {
          batchSize: config.LOAD_BATCH_SIZE,
          workers: config.LOAD_WORKERS,
          concurrency: config.LOAD_CONCURRENCY,
          drop: args.drop,
          onProgress: progressFor(settings.name),
        },
      });
      ui.endProgress();
      return result;
    };

    const results = args.parallelTargets
      ? await Promise.all(settingsList.map(loadOne))
      : await settingsList.reduce(
          async (done, s) => [...(await done), await loadOne(s)],
          /** @type {Promise<import('./load-target.js').TargetResult[]>} */ (Promise.resolve([])),
        );

    const report = buildLoaderReport({
      metadata: buildReportMetadata({ config, driverVersion: driverVersion(), serverVersions }),
      settings: {
        batchSize: config.LOAD_BATCH_SIZE,
        workers: config.LOAD_WORKERS,
        concurrency: config.LOAD_CONCURRENCY,
        parallelTargets: args.parallelTargets,
        drop: args.drop,
        writeConcern: config.DB_WRITE_CONCERN,
        poolSize: config.DB_MAX_POOL_SIZE,
        readPreference: config.DB_READ_PREFERENCE,
      },
      prepare: prepared,
      rejectsFile,
      results,
    });
    const paths = await writeReport({
      dir: path.join(ROOT, 'reports'),
      app: 'loader',
      label: args.target,
      report,
      markdown: renderLoaderMarkdown(report),
    });

    ui.info('');
    ui.table(
      ['Target', 'Inserted', 'Failed', 'Wall time (s)', 'Docs/s', 'Index build (s)', 'Count OK'],
      results.map((r) => [
        r.target,
        r.ingest.inserted.toLocaleString('en-GB'),
        String(r.ingest.failed),
        (r.ingest.wallMs / 1000).toFixed(2),
        Math.round(r.ingest.docsPerSecond).toLocaleString('en-GB'),
        (r.indexes.ms / 1000).toFixed(2),
        r.countMatch ? 'yes' : 'NO',
      ]),
    );
    ui.info(`\nReport: ${path.relative(ROOT, paths.markdown)}`);
    return results.every((r) => r.ingest.failed === 0 && r.countMatch) ? 0 : 1;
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
