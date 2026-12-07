// @ts-check
// Mergeable, serialisable log-scale bucket histogram for latency tracking in microseconds.
// 128 buckets: bucket 0 covers [0, 1) µs, bucket i (i>=1) covers [2^((i-1)/4), 2^(i/4)) µs,
// giving ~0.3% precision across the range 1 µs – 32 s.

const BUCKETS = 128;

/**
 * Index of the bucket that holds a given microsecond value.
 * @param {number} us Latency in microseconds (non-negative).
 * @returns {number} Bucket index 0–127.
 */
function bucketFor(us) {
  if (us < 1) return 0;
  return Math.min(BUCKETS - 1, Math.floor(Math.log2(us) * 4) + 1);
}

/**
 * Lower bound of bucket i in microseconds.
 * @param {number} i Bucket index.
 * @returns {number}
 */
function bucketMin(i) {
  if (i === 0) return 0;
  return Math.pow(2, (i - 1) / 4);
}

/**
 * @typedef {object} Histogram
 * @property {(us: number) => void} record Record one latency in microseconds.
 * @property {(p: number) => number} percentile Percentile in µs (p = 0–100). Returns 0 when empty.
 * @property {() => number} count Total observations recorded.
 * @property {() => number} mean Mean latency in µs. Returns 0 when empty.
 * @property {(other: SerializedHistogram) => void} merge Add another histogram's counts into this one.
 * @property {() => SerializedHistogram} toJSON Serialisable snapshot (safe to postMessage).
 */

/**
 * @typedef {object} SerializedHistogram
 * @property {number[]} counts Bucket counts, length 128.
 * @property {number} total Total observations.
 * @property {number} sum Approximate sum of all recorded values in µs.
 */

/**
 * Create an empty histogram.
 * @returns {Histogram}
 */
export function createHistogram() {
  /** @type {number[]} */
  const counts = new Array(BUCKETS).fill(0);
  let total = 0;
  let sum = 0;

  return {
    record(us) {
      counts[bucketFor(us)]++;
      total++;
      sum += us;
    },

    percentile(p) {
      if (total === 0) return 0;
      const target = Math.ceil((p / 100) * total);
      let seen = 0;
      for (let i = 0; i < BUCKETS; i++) {
        seen += counts[i];
        if (seen >= target) return bucketMin(i);
      }
      return bucketMin(BUCKETS - 1);
    },

    count() {
      return total;
    },

    mean() {
      return total === 0 ? 0 : sum / total;
    },

    merge(other) {
      for (let i = 0; i < BUCKETS; i++) counts[i] += other.counts[i];
      total += other.total;
      sum += other.sum;
    },

    toJSON() {
      return { counts: counts.slice(), total, sum };
    },
  };
}

/**
 * Restore a histogram from a serialised snapshot so it can be used for reads (percentile, count, mean).
 * @param {SerializedHistogram} snap
 * @returns {Histogram}
 */
export function fromJSON(snap) {
  const h = createHistogram();
  h.merge(snap);
  return h;
}

/**
 * Merge an array of serialised histogram snapshots into one new histogram.
 * @param {SerializedHistogram[]} snaps
 * @returns {Histogram}
 */
export function mergeAll(snaps) {
  const h = createHistogram();
  for (const s of snaps) h.merge(s);
  return h;
}

/**
 * Convert microseconds to milliseconds, rounded to 2 dp.
 * @param {number} us
 * @returns {number}
 */
export function usToMs(us) {
  return Math.round(us / 10) / 100;
}
