// @ts-check
// Runs the timed write of cached embeddings into one target, across worker threads.
import { startWorker, startTimer, summarizeLatencies, perSecond } from '@poc/shared';

/**
 * @typedef {object} WriteOptions
 * @property {import('@poc/shared').TargetSettings} settings
 * @property {string} cachePath
 * @property {Uint8Array} keep Bitmap of cache lines to write.
 * @property {number} count Lines marked in keep.
 * @property {number} batchSize
 * @property {number} workers
 * @property {number} concurrency Batches in flight per worker.
 * @property {string} model
 * @property {number} dimension
 * @property {(p: { written: number, failed: number, elapsedMs: number }) => void} [onProgress]
 */

/**
 * @typedef {object} WriteResult
 * @property {number} wallMs Time from "go" to the last acknowledgement.
 * @property {number} expected Products to write.
 * @property {number} written Products matched and updated.
 * @property {number} missing Products not found in the collection.
 * @property {number} failed
 * @property {number} retries
 * @property {number} batches
 * @property {number} productsPerSecond
 * @property {import('@poc/shared').LatencySummary} batchLatencyMs
 * @property {string[]} errors
 */

/**
 * Write the embeddings to one target. Workers connect first; the timer starts just before they are told to go
 * and stops when the last batch is acknowledged, so connection setup and cache parsing set-up are not counted
 * as database time (reading the cache overlaps with writing, identically for both targets).
 * @param {WriteOptions} options
 * @returns {Promise<WriteResult>}
 * @throws {Error} When a worker cannot connect or dies.
 */
export async function runWrite(options) {
  const { settings, workers, onProgress } = options;
  const progress = Array.from({ length: workers }, () => ({ written: 0, failed: 0 }));
  /** @type {ReturnType<typeof startTimer> | undefined} */
  let timer;

  const handles = Array.from({ length: workers }, (_, workerId) =>
    startWorker(
      new URL('./write-worker.js', import.meta.url),
      {
        uri: settings.uri,
        clientOptions: settings.clientOptions,
        dbName: settings.dbName,
        cachePath: options.cachePath,
        keep: options.keep,
        batchSize: options.batchSize,
        concurrency: options.concurrency,
        workerId,
        workers,
        model: options.model,
        dimension: options.dimension,
        writeConcern: settings.clientOptions.writeConcern,
      },
      (m) => {
        progress[workerId] = { written: m.written, failed: m.failed };
        if (!onProgress || !timer) return;
        onProgress({
          written: progress.reduce((s, p) => s + p.written, 0),
          failed: progress.reduce((s, p) => s + p.failed, 0),
          elapsedMs: timer.elapsedMs(),
        });
      },
    ),
  );

  try {
    await Promise.all(handles.map((h) => h.ready));
    timer = startTimer();
    for (const h of handles) h.go();
    /** @type {import('./write-worker.js').WriteWorkerResult[]} */
    const results = await Promise.all(handles.map((h) => h.done));
    const wallMs = timer.elapsedMs();
    const sum = (
      /** @type {(r: import('./write-worker.js').WriteWorkerResult) => number} */ pick,
    ) => results.reduce((total, r) => total + pick(r), 0);
    const written = sum((r) => r.matched);
    return {
      wallMs,
      expected: options.count,
      written,
      missing: sum((r) => r.missing),
      failed: sum((r) => r.failed),
      retries: sum((r) => r.retries),
      batches: sum((r) => r.batches),
      productsPerSecond: perSecond(written, wallMs),
      batchLatencyMs: summarizeLatencies(results.flatMap((r) => r.latenciesMs)),
      errors: [...new Set(results.flatMap((r) => r.errors))].slice(0, 3),
    };
  } finally {
    await Promise.allSettled(handles.map((h) => h.terminate()));
  }
}
