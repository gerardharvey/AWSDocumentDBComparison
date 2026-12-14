// @ts-check
// Measures time spent in the database and in Voyage per request, without every route having to time its own calls.
// An AsyncLocalStorage store holds the running totals; wrapped functions add to it. The totals become the
// `Server-Timing` header, so the load harness can separate database time from API overhead.
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

/**
 * @typedef {{ dbMs: number, embedMs: number, embedCalled: boolean }} Timings
 */

/** @type {AsyncLocalStorage<Timings>} */
export const timingStorage = new AsyncLocalStorage();

/**
 * @returns {Timings} A fresh, zeroed store.
 */
export function newTimings() {
  return { dbMs: 0, embedMs: 0, embedCalled: false };
}

/**
 * Whether an object is a plain method namespace: a non-null, non-array object whose every own
 * enumerable value is a function. Only these are worth recursing into; arbitrary objects (MongoClient,
 * config records, etc.) must not be walked because they can have circular references or extreme depth.
 * @param {unknown} value
 * @returns {boolean}
 */
function isMethodNamespace(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([, v]) => typeof v === 'function');
}

/**
 * Wrap every async function in an object tree (one level of nesting) so its elapsed time is added to the current
 * request's timings under `bucket`. Only plain method-namespace objects are recursed into; arbitrary objects
 * (driver clients, config records, etc.) are copied through unchanged to avoid circular-reference stack overflows.
 * @template {object} T
 * @param {T} target
 * @param {'dbMs' | 'embedMs'} bucket
 * @returns {T}
 */
export function withTiming(target, bucket) {
  /** @type {Record<string, any>} */
  const out = {};
  // Collect own properties plus prototype methods so class-based data layers
  // expose all their methods (Object.entries only sees own enumerable properties).
  const keys = new Set([
    ...Object.keys(target),
    ...Object.getOwnPropertyNames(Object.getPrototypeOf(target)).filter((k) => k !== 'constructor'),
  ]);
  for (const key of keys) {
    const value = /** @type {any} */ (target)[key];
    if (typeof value === 'function') {
      out[key] = async (/** @type {unknown[]} */ ...args) => {
        const store = timingStorage.getStore();
        const start = performance.now();
        try {
          // Look the method up at call time, so a test that replaces a method after buildApp() takes effect.
          return await /** @type {any} */ (target)[key](...args);
        } finally {
          if (store) {
            store[bucket] += performance.now() - start;
            if (bucket === 'embedMs') store.embedCalled = true;
          }
        }
      };
    } else if (isMethodNamespace(value)) {
      out[key] = withTiming(value, bucket);
    } else {
      out[key] = value;
    }
  }
  return /** @type {T} */ (out);
}

/**
 * Format a Server-Timing header value.
 * @param {Timings} t
 * @returns {string} For example "db;dur=1.23" or "db;dur=1.23, embed;dur=45.6".
 */
export function serverTimingHeader(t) {
  const parts = [`db;dur=${t.dbMs.toFixed(2)}`];
  if (t.embedCalled) parts.push(`embed;dur=${t.embedMs.toFixed(2)}`);
  return parts.join(', ');
}
