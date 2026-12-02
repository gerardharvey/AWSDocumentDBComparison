// @ts-check
// A small bounded-concurrency pool for async work.

/**
 * Run an async function over a (possibly async) iterable with at most `limit` calls in flight.
 * Stops starting new work after the first failure and rejects with that error once running calls settle.
 * @template T
 * @param {AsyncIterable<T> | Iterable<T>} items Work items. Pulled lazily, so a generator is not read ahead.
 * @param {number} limit Maximum calls in flight, at least 1.
 * @param {(item: T) => Promise<void>} fn Work to do for one item.
 * @returns {Promise<void>}
 * @throws {Error} The first error thrown by fn.
 */
export async function forEachConcurrent(items, limit, fn) {
  /** @type {Set<Promise<void>>} */
  const inflight = new Set();
  /** @type {unknown} */
  let failure;
  let failed = false;
  for await (const item of items) {
    if (failed) break;
    while (inflight.size >= limit) await Promise.race(inflight);
    if (failed) break;
    const pending = fn(item)
      .catch((err) => {
        if (!failed) {
          failed = true;
          failure = err;
        }
      })
      .finally(() => inflight.delete(pending));
    inflight.add(pending);
  }
  await Promise.all(inflight);
  if (failed) throw failure;
}

/**
 * Wait for a delay.
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
