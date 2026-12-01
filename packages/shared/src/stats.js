// @ts-check
// Small statistics helpers shared by the loader, embedder and load harness.

/**
 * Nearest-rank percentile of an ascending-sorted array.
 * @param {number[]} sorted Values sorted ascending.
 * @param {number} p Percentile from 0 to 100.
 * @returns {number} The percentile value, or 0 for an empty array.
 */
export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

/**
 * @typedef {object} LatencySummary
 * @property {number} count
 * @property {number} min
 * @property {number} mean
 * @property {number} p50
 * @property {number} p90
 * @property {number} p95
 * @property {number} p99
 * @property {number} max
 */

/**
 * Summarise a list of latencies. The input is not modified.
 * @param {number[]} values Latencies in any unit.
 * @returns {LatencySummary} Count, min, mean, percentiles and max (all zero for an empty list).
 */
export function summarizeLatencies(values) {
  if (values.length === 0) {
    return { count: 0, min: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((total, v) => total + v, 0);
  return {
    count: sorted.length,
    min: sorted[0],
    mean: sum / sorted.length,
    p50: percentile(sorted, 50),
    p90: percentile(sorted, 90),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1],
  };
}

/**
 * Events per second.
 * @param {number} count Number of events.
 * @param {number} elapsedMs Elapsed time in milliseconds.
 * @returns {number} Rate per second, or 0 when no time has elapsed.
 */
export function perSecond(count, elapsedMs) {
  return elapsedMs > 0 ? count / (elapsedMs / 1000) : 0;
}

/**
 * Convert bytes to mebibytes.
 * @param {number} bytes
 * @returns {number}
 */
export function bytesToMiB(bytes) {
  return bytes / (1024 * 1024);
}
