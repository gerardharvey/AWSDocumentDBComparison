// @ts-check
// Monotonic timers, so wall-clock adjustments cannot distort benchmark timings.
import { performance } from 'node:perf_hooks';

/**
 * Start a timer.
 * @returns {{ elapsedMs: () => number }} Object whose elapsedMs() gives milliseconds since the call.
 */
export function startTimer() {
  const start = performance.now();
  return { elapsedMs: () => performance.now() - start };
}

/**
 * Time an async function.
 * @template T
 * @param {() => Promise<T>} fn Function to run.
 * @returns {Promise<{ result: T, ms: number }>} The function's result and how long it took.
 * @throws {Error} Whatever fn throws.
 */
export async function timeAsync(fn) {
  const timer = startTimer();
  const result = await fn();
  return { result, ms: timer.elapsedMs() };
}
