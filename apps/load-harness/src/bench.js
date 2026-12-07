// @ts-check
// Main orchestrator: spawns worker threads, drives the run, prints live stats, writes report.
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { loadInputs } from './inputs.js';
import { authenticate } from './auth.js';
import { requiresAuth } from './scenarios.js';
import { createTickAccumulator, buildRunResult } from './metrics.js';
import { writeReport, printSummary } from './reporter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.join(__dirname, 'worker.js');

/**
 * @typedef {object} BenchOptions
 * @property {string} apiUrl
 * @property {string} scenario
 * @property {number} concurrency Total virtual users across all workers.
 * @property {number} workers Number of worker threads.
 * @property {number} durationSeconds
 * @property {number} warmupSeconds
 * @property {number} seed
 * @property {boolean} openLoop
 * @property {number} [rateRps] Required in open-loop mode.
 * @property {string} [label]
 * @property {string} email Bench user email.
 * @property {string} password Bench user password.
 * @property {string} reportsDir Absolute path where reports are written.
 * @property {string} dataDir Root of the repo (for loading inputs).
 * @property {string} mongodbSpec
 * @property {string} documentdbSpec
 */

/** Safe git commit hash, or 'unknown' if not in a repo. */
function gitCommit() {
  try {
    return execSync('git rev-parse --short HEAD', {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

/** Driver version from the installed mongodb package. */
async function driverVersion(dataDir) {
  try {
    const pkgPath = path.join(dataDir, 'node_modules', 'mongodb', 'package.json');
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    return req(pkgPath).version;
  } catch {
    return 'unknown';
  }
}

/** Probe the API for its data-layer name and server version via /api/health. */
async function probeApi(apiUrl) {
  try {
    const res = await fetch(`${apiUrl}/api/health`);
    if (!res.ok) return { dataLayer: 'unknown', serverVersion: 'unknown' };
    const data = /** @type {any} */ (await res.json());
    return {
      dataLayer: data.dataLayer ?? 'unknown',
      serverVersion: data.serverVersion ?? 'unknown',
    };
  } catch {
    return { dataLayer: 'unknown', serverVersion: 'unknown' };
  }
}

/**
 * Run a single benchmark and return the report.
 * @param {BenchOptions} opts
 * @returns {Promise<import('./reporter.js').Report>}
 */
export async function runBench(opts) {
  const {
    apiUrl,
    scenario,
    concurrency,
    workers: workerCount,
    durationSeconds,
    warmupSeconds,
    seed,
    openLoop,
    rateRps,
    label = '',
    email,
    password,
    reportsDir,
    dataDir,
    mongodbSpec,
    documentdbSpec,
  } = opts;

  // Load inputs (product IDs, queries)
  const inputs = await loadInputs(dataDir);
  if (inputs.productIds.length === 0) throw new Error('product-ids.json is empty');
  if (inputs.queries.length === 0) throw new Error('queries.json is empty');

  // Authenticate if needed
  let token = null;
  if (requiresAuth(scenario)) {
    process.stdout.write('Authenticating... ');
    token = await authenticate(apiUrl, email, password);
    console.log('OK');
  }

  // Probe the API
  const { dataLayer, serverVersion } = await probeApi(apiUrl);

  const vuPerWorker = Math.max(1, Math.ceil(concurrency / workerCount));
  const ratePerWorker = openLoop && rateRps ? Math.ceil(rateRps / workerCount) : 0;

  const acc = createTickAccumulator(workerCount);
  const timeSeries = /** @type {import('./metrics.js').TimeSeriesPoint[]} */ ([]);
  /** @type {import('./worker.js').Snapshot[]} */
  const finalSnaps = [];
  let doneCount = 0;
  const startMs = performance.now();
  let t = 0;

  /** @type {Worker[]} */
  const workers = [];

  const doneProm = new Promise((resolve, reject) => {
    for (let i = 0; i < workerCount; i++) {
      /** @type {import('./worker.js').WorkerInput} */
      const workerData = {
        workerId: i,
        apiUrl,
        scenario,
        vuCount: vuPerWorker,
        durationMs: durationSeconds * 1000,
        warmupMs: warmupSeconds * 1000,
        seed,
        token,
        inputs,
        openLoop,
        ratePerWorker,
      };

      const w = new Worker(WORKER_PATH, { workerData });
      workers.push(w);

      w.on('message', (msg) => {
        if (msg.type === 'ready') {
          w.postMessage('go');
        } else if (msg.type === 'tick') {
          acc.addTick(i, msg.data);
        } else if (msg.type === 'done') {
          finalSnaps.push(msg.result);
          doneCount++;
          if (doneCount === workerCount) resolve(undefined);
        } else if (msg.type === 'error') {
          reject(new Error(`Worker ${i} error: ${msg.message}`));
        }
      });

      w.on('error', reject);
      w.on('exit', (code) => {
        if (code !== 0 && doneCount < workerCount) {
          reject(new Error(`Worker ${i} exited with code ${code}`));
        }
      });
    }
  });

  // Live ticker — print one line per second
  const isTTY = process.stdout.isTTY;
  const ticker = setInterval(() => {
    t++;
    const point = acc.flush(t);
    if (point) {
      timeSeries.push(point);
      const elapsed = ((performance.now() - startMs) / 1000).toFixed(0);
      const inWarmup = point.warmup ? ' [warmup]' : '';
      const line = `t=${elapsed}s rps=${point.rps.toLocaleString()} MB/s↓=${point.mbRxPerSec.toFixed(2)} p50=${point.p50Ms}ms p99=${point.p99Ms}ms err=${point.errors}${inWarmup}`;
      if (isTTY) {
        process.stdout.write(`\r${line.padEnd(80)}`);
      } else {
        console.log(line);
      }
    }
  }, 1000);

  await doneProm;
  clearInterval(ticker);
  if (isTTY) process.stdout.write('\n');

  const result = buildRunResult(finalSnaps, timeSeries);

  const [dv] = await Promise.all([driverVersion(dataDir)]);

  /** @type {import('./reporter.js').RunMeta} */
  const meta = {
    gitCommit: gitCommit(),
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    driverVersion: dv,
    apiUrl,
    scenario,
    concurrency,
    workers: workerCount,
    durationSeconds,
    warmupSeconds,
    seed,
    openLoop,
    rateRps: rateRps ?? null,
    label,
    dataLayer,
    serverVersion,
    region: process.env.AWS_REGION ?? 'eu-west-1',
    mongodbSpec,
    documentdbSpec,
  };

  const report = { meta, result };
  const { jsonPath, mdPath } = await writeReport(report, reportsDir);
  printSummary(report);
  console.log(`Report written:\n  ${jsonPath}\n  ${mdPath}`);

  return report;
}
