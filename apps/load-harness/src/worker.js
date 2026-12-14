// @ts-check
// Worker thread: runs virtual users against the API, records latency into a histogram,
// and posts per-second snapshots to the main thread.
import { parentPort, workerData } from 'node:worker_threads';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { Pool } from 'undici';
import { createHistogram } from './histogram.js';
import { buildRequest, pickMixedScenario } from './scenarios.js';
import { mulberry32 } from './inputs.js';

/**
 * @typedef {object} WorkerInput
 * @property {number} workerId
 * @property {string} apiUrl
 * @property {string} scenario
 * @property {number} vuCount Virtual users for this worker.
 * @property {number} durationMs Measured run duration after warmup.
 * @property {number} warmupMs Warmup duration.
 * @property {number} seed PRNG seed.
 * @property {string | null} token JWT bearer token.
 * @property {import('./inputs.js').BenchInputs} inputs
 * @property {boolean} openLoop
 * @property {number} ratePerWorker Requests/s in open-loop mode.
 */

/**
 * @typedef {object} Snapshot
 * @property {number} requests
 * @property {number} successes
 * @property {Record<string, number>} errorsByStatus
 * @property {number} bytesRx
 * @property {number} bytesTx
 * @property {import('./histogram.js').SerializedHistogram} latency
 * @property {import('./histogram.js').SerializedHistogram} dbLatency
 * @property {number} elapsedMs
 * @property {number} eventLoopP99Us
 * @property {number} cpuPercent
 */

/** Parse `db;dur=X.XX` from a Server-Timing header. Returns milliseconds, or 0. */
function parseDbMs(serverTiming) {
  if (!serverTiming) return 0;
  const m = /db;dur=([\d.]+)/.exec(serverTiming);
  return m ? parseFloat(m[1]) : 0;
}

/** Drain a readable body, return the byte count. */
async function drainBody(body) {
  let bytes = 0;
  for await (const chunk of body) bytes += chunk.length;
  return bytes;
}

/**
 * Run the worker: set up pool and VUs, post ticks, post done when finished.
 * @param {WorkerInput} input
 * @param {import('node:worker_threads').MessagePort} port
 * @returns {Promise<void>}
 */
async function main(input, port) {
  const url = new URL(input.apiUrl);
  const pool = new Pool(url.origin, {
    connections: Math.max(1, input.vuCount),
    pipelining: 1,
    keepAliveTimeout: 30_000,
  });

  const eld = monitorEventLoopDelay({ resolution: 10 });
  eld.enable();

  let running = true;
  let warmup = true;
  const startTime = performance.now();

  // Per-tick accumulators (reset each second)
  let tickReqs = 0;
  let tickSuccesses = 0;
  /** @type {Record<string, number>} */
  let tickErrors = {};
  let tickRx = 0;
  let tickTx = 0;
  let tickLatency = createHistogram();
  let tickDbLatency = createHistogram();

  // Full-run accumulators
  let totalReqs = 0;
  let totalSuccesses = 0;
  /** @type {Record<string, number>} */
  const totalErrors = {};
  let totalRx = 0;
  let totalTx = 0;
  const runLatency = createHistogram();
  const runDbLatency = createHistogram();

  // Seed per-worker with an offset so workers don't produce the same sequence
  const rng = mulberry32(input.seed + input.workerId * 0x9e3779b9);

  /** Send one scenario (one or more HTTP steps) and record metrics for the first step. */
  async function sendOne() {
    const scenario = input.scenario === 'mixed' ? pickMixedScenario(rng) : input.scenario;
    const reqOrSteps = buildRequest(scenario, input.inputs, rng, input.token);
    const steps = Array.isArray(reqOrSteps) ? reqOrSteps : [reqOrSteps];
    const first = steps[0];

    const bodyBytes = first.body ? Buffer.byteLength(first.body) : 0;
    const intendedStart = performance.now();

    let statusCode = 0;
    let rxBytes = 0;
    let dbMs = 0;

    try {
      const res = await pool.request({
        method: first.method,
        path: first.path,
        headers: first.headers,
        body: first.body,
      });
      statusCode = res.statusCode;
      dbMs = parseDbMs(/** @type {string} */ (res.headers['server-timing']));
      rxBytes = await drainBody(res.body);

      // Execute cleanup steps only when the main step succeeded.
      if (statusCode >= 200 && statusCode < 300) {
        for (let i = 1; i < steps.length; i++) {
          const step = steps[i];
          try {
            const r = await pool.request({ method: step.method, path: step.path, headers: step.headers, body: step.body });
            await drainBody(r.body);
          } catch {
            // Cleanup failures are silent — the main operation already succeeded.
          }
        }
      }
    } catch {
      statusCode = 0;
    }

    const latUs = (performance.now() - intendedStart) * 1000;
    const dbUs = dbMs * 1000;

    // Accumulate
    tickReqs++;
    totalReqs++;
    tickRx += rxBytes;
    totalRx += rxBytes;
    tickTx += bodyBytes;
    totalTx += bodyBytes;
    tickLatency.record(latUs);
    runLatency.record(latUs);
    if (dbMs > 0) {
      tickDbLatency.record(dbUs);
      runDbLatency.record(dbUs);
    }

    if (statusCode >= 200 && statusCode < 300) {
      tickSuccesses++;
      totalSuccesses++;
    } else {
      const key = String(statusCode || 'network');
      tickErrors[key] = (tickErrors[key] ?? 0) + 1;
      totalErrors[key] = (totalErrors[key] ?? 0) + 1;
    }
  }

  // Closed-loop virtual users
  async function runVu() {
    while (running) {
      await sendOne();
    }
  }

  // Open-loop: schedule requests at a fixed rate
  function runOpenLoop() {
    if (!running) return;
    sendOne().catch(() => {});
    const delay = 1000 / input.ratePerWorker;
    setTimeout(runOpenLoop, delay);
  }

  port.postMessage({ type: 'ready' });

  await new Promise((resolve) => {
    port.on('message', function onMsg(msg) {
      if (msg === 'go') {
        port.off('message', onMsg);
        resolve(undefined);
      }
    });
  });

  // Start VUs or open-loop scheduler
  /** @type {Promise<void>[]} */
  let vuPromises = [];
  if (input.openLoop) {
    for (let i = 0; i < input.vuCount; i++) runOpenLoop();
  } else {
    vuPromises = Array.from({ length: input.vuCount }, () => runVu());
  }

  let prevCpuUsage = process.cpuUsage();
  let prevTime = performance.now();

  const ticker = setInterval(() => {
    const now = performance.now();
    const elapsed = now - startTime;

    if (elapsed >= input.warmupMs) warmup = false;

    const wallMs = now - prevTime;
    const cpu = process.cpuUsage(prevCpuUsage);
    const cpuPercent = wallMs > 0 ? ((cpu.user + cpu.system) / 1000 / wallMs) * 100 : 0;
    prevCpuUsage = process.cpuUsage();
    prevTime = now;

    /** @type {Snapshot} */
    const snapshot = {
      requests: tickReqs,
      successes: tickSuccesses,
      errorsByStatus: { ...tickErrors },
      bytesRx: tickRx,
      bytesTx: tickTx,
      latency: tickLatency.toJSON(),
      dbLatency: tickDbLatency.toJSON(),
      elapsedMs: elapsed,
      eventLoopP99Us: eld.percentile(99),
      cpuPercent: Math.round(cpuPercent),
    };

    port.postMessage({ type: 'tick', data: { warmup, snapshot } });

    // Reset tick accumulators
    tickReqs = 0;
    tickSuccesses = 0;
    tickErrors = {};
    tickRx = 0;
    tickTx = 0;
    tickLatency = createHistogram();
    tickDbLatency = createHistogram();

    if (elapsed >= input.warmupMs + input.durationMs) {
      running = false;
      clearInterval(ticker);
    }
  }, 1000);

  // Wait for VUs to finish (closed-loop) or for the stop time (open-loop)
  if (input.openLoop) {
    await new Promise((resolve) => setTimeout(resolve, input.warmupMs + input.durationMs + 1000));
    running = false;
  } else {
    await Promise.all(vuPromises);
  }

  eld.disable();
  await pool.destroy();

  /** @type {Snapshot} */
  const finalSnapshot = {
    requests: totalReqs,
    successes: totalSuccesses,
    errorsByStatus: totalErrors,
    bytesRx: totalRx,
    bytesTx: totalTx,
    latency: runLatency.toJSON(),
    dbLatency: runDbLatency.toJSON(),
    elapsedMs: performance.now() - startTime - input.warmupMs,
    eventLoopP99Us: eld.percentile(99),
    cpuPercent: 0,
  };

  port.postMessage({ type: 'done', result: finalSnapshot });
}

if (parentPort) {
  main(/** @type {WorkerInput} */ (workerData), parentPort).catch((err) => {
    parentPort?.postMessage({ type: 'error', message: /** @type {Error} */ (err).message });
  });
}
