// @ts-check
// Aggregate per-second tick snapshots from all workers into a merged time series.
import { mergeAll, usToMs } from './histogram.js';

/**
 * @typedef {object} TickData
 * @property {boolean} warmup True while in the warmup window.
 * @property {import('./worker.js').Snapshot} snapshot
 */

/**
 * @typedef {object} TimeSeriesPoint
 * @property {number} t Second offset from run start.
 * @property {number} rps Requests per second in this window.
 * @property {number} mbRxPerSec Megabytes received per second.
 * @property {number} mbTxPerSec Megabytes sent per second.
 * @property {number} p50Ms Latency p50 in ms.
 * @property {number} p99Ms Latency p99 in ms.
 * @property {number} errors Total error count.
 * @property {number} cpuPercent Average CPU across workers.
 * @property {number} elMs Event-loop p99 delay in ms.
 * @property {boolean} warmup
 */

/**
 * @typedef {object} RunResult
 * @property {number} totalRequests
 * @property {number} totalSuccesses
 * @property {Record<string, number>} errorsByStatus
 * @property {number} durationMs Measured wall time (excluding warmup).
 * @property {number} meanRps
 * @property {number} peakRps
 * @property {number} mbRxTotal
 * @property {number} mbTxTotal
 * @property {number} latMinMs
 * @property {number} latMeanMs
 * @property {number} latP50Ms
 * @property {number} latP90Ms
 * @property {number} latP95Ms
 * @property {number} latP99Ms
 * @property {number} latP999Ms
 * @property {number} latMaxMs
 * @property {number} dbMeanMs
 * @property {number} dbP95Ms
 * @property {boolean} clientBound
 * @property {TimeSeriesPoint[]} timeSeries
 */

/** Merge one second's worth of snapshots (one per worker) into a single time-series point. */
function mergeTickSnapshots(t, snapshots, warmup) {
  let reqs = 0;
  let rx = 0;
  let tx = 0;
  let errors = 0;
  let cpuSum = 0;
  let elMax = 0;

  const latSnaps = snapshots.map((s) => s.latency);
  const h = mergeAll(latSnaps);

  for (const s of snapshots) {
    reqs += s.requests;
    rx += s.bytesRx;
    tx += s.bytesTx;
    errors += Object.values(s.errorsByStatus).reduce((a, b) => a + b, 0);
    cpuSum += s.cpuPercent;
    elMax = Math.max(elMax, s.eventLoopP99Us);
  }

  /** @type {TimeSeriesPoint} */
  return {
    t,
    rps: reqs,
    mbRxPerSec: rx / 1_048_576,
    mbTxPerSec: tx / 1_048_576,
    p50Ms: usToMs(h.percentile(50)),
    p99Ms: usToMs(h.percentile(99)),
    errors,
    cpuPercent: snapshots.length ? Math.round(cpuSum / snapshots.length) : 0,
    elMs: usToMs(elMax),
    warmup,
  };
}

/**
 * Merge final done snapshots from all workers into a RunResult.
 * @param {import('./worker.js').Snapshot[]} finalSnaps Per-worker final summaries.
 * @param {TimeSeriesPoint[]} timeSeries
 * @returns {RunResult}
 */
export function buildRunResult(finalSnaps, timeSeries) {
  let totalReqs = 0;
  let totalSuccesses = 0;
  /** @type {Record<string, number>} */
  const errorsByStatus = {};
  let totalRx = 0;
  let totalTx = 0;
  let maxElP99Us = 0;
  let maxCpu = 0;
  let durationMs = 0;

  for (const s of finalSnaps) {
    totalReqs += s.requests;
    totalSuccesses += s.successes;
    totalRx += s.bytesRx;
    totalTx += s.bytesTx;
    durationMs = Math.max(durationMs, s.elapsedMs);
    maxElP99Us = Math.max(maxElP99Us, s.eventLoopP99Us);
    maxCpu = Math.max(maxCpu, s.cpuPercent);
    for (const [k, v] of Object.entries(s.errorsByStatus)) {
      errorsByStatus[k] = (errorsByStatus[k] ?? 0) + v;
    }
  }

  const latH = mergeAll(finalSnaps.map((s) => s.latency));
  const dbH = mergeAll(finalSnaps.map((s) => s.dbLatency));

  const measuredPoints = timeSeries.filter((p) => !p.warmup);
  const peakRps = measuredPoints.reduce((m, p) => Math.max(m, p.rps), 0);

  const clientBound = maxCpu > 85 || maxElP99Us > 50_000;

  return {
    totalRequests: totalReqs,
    totalSuccesses,
    errorsByStatus,
    durationMs,
    meanRps: durationMs > 0 ? (totalReqs / durationMs) * 1000 : 0,
    peakRps,
    mbRxTotal: totalRx / 1_048_576,
    mbTxTotal: totalTx / 1_048_576,
    latMinMs: usToMs(latH.percentile(0)),
    latMeanMs: usToMs(latH.mean()),
    latP50Ms: usToMs(latH.percentile(50)),
    latP90Ms: usToMs(latH.percentile(90)),
    latP95Ms: usToMs(latH.percentile(95)),
    latP99Ms: usToMs(latH.percentile(99)),
    latP999Ms: usToMs(latH.percentile(99.9)),
    latMaxMs: usToMs(latH.percentile(100)),
    dbMeanMs: usToMs(dbH.mean()),
    dbP95Ms: usToMs(dbH.percentile(95)),
    clientBound,
    timeSeries,
  };
}

/**
 * Accumulates per-second ticks from multiple workers.
 * Call `addTick(workerId, tickData)` for each message, then
 * `flush(t)` once per second to get a merged time-series point.
 * @param {number} workerCount
 * @returns {{ addTick: (id: number, d: TickData) => void, flush: (t: number) => TimeSeriesPoint | null }}
 */
export function createTickAccumulator(_workerCount) {
  /** @type {Map<number, import('./worker.js').Snapshot>} */
  const pending = new Map();
  let currentWarmup = true;

  return {
    addTick(id, { warmup, snapshot }) {
      pending.set(id, snapshot);
      currentWarmup = warmup;
    },

    flush(t) {
      if (pending.size === 0) return null;
      const snaps = [...pending.values()];
      pending.clear();
      return mergeTickSnapshots(t, snaps, currentWarmup);
    },
  };
}
