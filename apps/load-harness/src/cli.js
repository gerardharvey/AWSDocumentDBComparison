// @ts-check
// Entry point: routes bench | compare | reset sub-commands based on the first CLI argument.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

import { parseCliArgs } from './args.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');
const REPORTS_DIR = path.join(ROOT, 'reports');

const USAGE = `\
Usage: npm run bench -- [command] [options]

Commands:
  (default)  bench    Run a load scenario against one API target
  compare             Run all scenarios against both targets and compare
  reset               Delete BENCH- products and undo update-many side-effects

Bench options:
  --api-url <url>         API base URL (default: BENCH_API_URL or http://localhost:3000)
  --scenario <name>       Scenario to run (default: mixed)
                          One of: read-by-id, list-category, text-search, vector-search,
                                  vector-search-filtered, update-one, update-many, create, mixed
  --concurrency <n>       Total virtual users across all workers (default: BENCH_CONCURRENCY or 1000)
  --workers <n>           Worker threads (default: BENCH_WORKERS or core count)
  --duration <s>          Measured run duration in seconds (default: BENCH_DURATION_SECONDS or 60)
  --warmup <s>            Warmup window in seconds (default: BENCH_WARMUP_SECONDS or 15)
  --seed <n>              PRNG seed for reproducible request sequences (default: 42)
  --rate <rps>            Enable open-loop mode at this requests/s target
  --label <str>           Label printed in the report
  --email <email>         Bench user email (for auth scenarios)
  --password <pass>       Bench user password

Compare options:
  --mongodb-url <url>     MongoDB Atlas API URL
  --documentdb-url <url>  DocumentDB API URL
  --scenarios <list>      Comma-separated scenario names, or 'all' (default: all)
  --runs <n>              Runs per scenario per target (default: 3)

Environment variables:
  BENCH_API_URL, BENCH_WORKERS, BENCH_CONCURRENCY, BENCH_DURATION_SECONDS,
  BENCH_WARMUP_SECONDS, BENCH_USER_EMAIL, BENCH_USER_PASSWORD,
  REPORT_MONGODB_SPEC, REPORT_DOCUMENTDB_SPEC

Prerequisites: run \`npm run embed -- --target both\` first to generate benchmark input files.
`;

async function main() {
  dotenv.config();
  const argv = process.argv.slice(2);

  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  const command = argv[0];

  const rawEnv = {
    BENCH_API_URL: process.env.BENCH_API_URL ?? 'http://localhost:3000',
    BENCH_WORKERS: process.env.BENCH_WORKERS ?? '0',
    BENCH_CONCURRENCY: process.env.BENCH_CONCURRENCY ?? '1000',
    BENCH_DURATION_SECONDS: process.env.BENCH_DURATION_SECONDS ?? '60',
    BENCH_WARMUP_SECONDS: process.env.BENCH_WARMUP_SECONDS ?? '15',
    BENCH_USER_EMAIL: process.env.BENCH_USER_EMAIL ?? '',
    BENCH_USER_PASSWORD: process.env.BENCH_USER_PASSWORD ?? '',
    REPORT_MONGODB_SPEC: process.env.REPORT_MONGODB_SPEC ?? 'MongoDB Atlas M30',
    REPORT_DOCUMENTDB_SPEC: process.env.REPORT_DOCUMENTDB_SPEC ?? 'Amazon DocumentDB 8.0',
  };

  const isSubcommand = command === 'compare' || command === 'reset';
  const args = parseCliArgs(isSubcommand ? argv.slice(1) : argv, rawEnv);
  const mongodbSpec = String(rawEnv.REPORT_MONGODB_SPEC);
  const documentdbSpec = String(rawEnv.REPORT_DOCUMENTDB_SPEC);

  if (command === 'compare') {
    const { runCompare } = await import('./compare.js');
    await runCompare({
      mongodbUrl: args.mongodbUrl,
      documentdbUrl: args.documentdbUrl,
      scenarios: args.scenarios,
      runs: args.runs,
      concurrency: args.concurrency,
      workers: args.workers,
      durationSeconds: args.durationSeconds,
      warmupSeconds: args.warmupSeconds,
      seed: args.seed,
      email: args.email,
      password: args.password,
      reportsDir: REPORTS_DIR,
      dataDir: ROOT,
      mongodbSpec,
      documentdbSpec,
    });
  } else if (command === 'reset') {
    const { runReset } = await import('./reset.js');
    await runReset({
      apiUrl: args.apiUrl,
      email: args.email,
      password: args.password,
    });
  } else {
    // Default: bench
    const { runBench } = await import('./bench.js');
    await runBench({
      apiUrl: args.apiUrl,
      scenario: args.scenario,
      concurrency: args.concurrency,
      workers: args.workers,
      durationSeconds: args.durationSeconds,
      warmupSeconds: args.warmupSeconds,
      seed: args.seed,
      openLoop: args.openLoop,
      rateRps: args.rateRps,
      label: args.label,
      email: args.email,
      password: args.password,
      reportsDir: REPORTS_DIR,
      dataDir: ROOT,
      mongodbSpec,
      documentdbSpec,
    });
  }
}

main().catch((err) => {
  console.error(err.message ?? String(err));
  process.exit(1);
});
