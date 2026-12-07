// @ts-check
// CLI argument parsing for bench, bench:compare, and bench:reset sub-commands.
import { parseArgs } from 'node:util';
import os from 'node:os';

/**
 * @typedef {object} BenchArgs
 * @property {string} command 'bench' | 'compare' | 'reset'
 * @property {string} apiUrl
 * @property {string} mongodbUrl
 * @property {string} documentdbUrl
 * @property {string} scenario
 * @property {string[]} scenarios
 * @property {number} concurrency
 * @property {number} workers
 * @property {number} durationSeconds
 * @property {number} warmupSeconds
 * @property {number} seed
 * @property {boolean} openLoop
 * @property {number | undefined} rateRps
 * @property {string} label
 * @property {number} runs
 * @property {string} email
 * @property {string} password
 */

/**
 * Parse CLI arguments for the bench sub-command.
 * @param {string[]} argv process.argv.slice(2)
 * @param {Record<string, string | number | boolean>} env Environment values (from config).
 * @returns {BenchArgs}
 */
export function parseCliArgs(argv, env) {
  const { values } = parseArgs({
    args: argv,
    strict: false,
    options: {
      // bench
      'api-url': { type: 'string' },
      scenario: { type: 'string' },
      concurrency: { type: 'string' },
      workers: { type: 'string' },
      duration: { type: 'string' },
      warmup: { type: 'string' },
      seed: { type: 'string' },
      rate: { type: 'string' },
      label: { type: 'string' },
      // compare
      'mongodb-url': { type: 'string' },
      'documentdb-url': { type: 'string' },
      scenarios: { type: 'string' },
      runs: { type: 'string' },
      // reset
      // (uses api-url, email, password)
      // shared auth
      email: { type: 'string' },
      password: { type: 'string' },
    },
  });

  const cores = os.availableParallelism();
  const benchWorkers = Number(env.BENCH_WORKERS ?? 0) || cores;
  const benchConcurrency = Number(env.BENCH_CONCURRENCY ?? 1000);
  const benchDuration = Number(env.BENCH_DURATION_SECONDS ?? 60);
  const benchWarmup = Number(env.BENCH_WARMUP_SECONDS ?? 15);
  const benchApiUrl = String(env.BENCH_API_URL ?? 'http://localhost:3000');

  const rateStr = values.rate ? String(values.rate) : undefined;

  return {
    command: argv[0] ?? 'bench',
    apiUrl: values['api-url'] ? String(values['api-url']) : benchApiUrl,
    mongodbUrl: values['mongodb-url'] ? String(values['mongodb-url']) : benchApiUrl,
    documentdbUrl: values['documentdb-url'] ? String(values['documentdb-url']) : benchApiUrl,
    scenario: values.scenario ? String(values.scenario) : 'mixed',
    scenarios: values.scenarios ? String(values.scenarios).split(',') : ['all'],
    concurrency: values.concurrency ? Number(values.concurrency) : benchConcurrency,
    workers: values.workers ? Number(values.workers) : benchWorkers,
    durationSeconds: values.duration ? Number(values.duration) : benchDuration,
    warmupSeconds: values.warmup ? Number(values.warmup) : benchWarmup,
    seed: values.seed ? Number(values.seed) : 42,
    openLoop: !!rateStr,
    rateRps: rateStr ? Number(rateStr) : undefined,
    label: values.label ? String(values.label) : '',
    runs: values.runs ? Number(values.runs) : 3,
    email: values.email ? String(values.email) : String(env.BENCH_USER_EMAIL ?? ''),
    password: values.password ? String(values.password) : String(env.BENCH_USER_PASSWORD ?? ''),
  };
}
