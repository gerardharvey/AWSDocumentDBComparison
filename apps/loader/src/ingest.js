// @ts-check
// Runs the timed ingest for one target across worker threads.
import { Worker } from 'node:worker_threads';
import { startTimer, summarizeLatencies, perSecond, bytesToMiB } from '@poc/shared';

/**
 * @typedef {object} IngestOptions
 * @property {import('@poc/shared').TargetSettings} settings Connection settings for the target.
 * @property {string} ndjsonPath Prepared products file.
 * @property {number} batchSize Documents per insertMany.
 * @property {number} workers Worker threads, each with its own MongoClient.
 * @property {number} concurrency Batches in flight per worker.
 * @property {string} [collection] Defaults to "products".
 * @property {number} [maxRetries] Defaults to 3.
 * @property {(p: { inserted: number, failed: number, bytes: number, elapsedMs: number }) => void} [onProgress]
 */

/**
 * @typedef {object} IngestResult
 * @property {number} wallMs Time from the first batch being sent to the last acknowledgement.
 * @property {number} inserted
 * @property {number} failed
 * @property {number} alreadyPresent
 * @property {number} retries
 * @property {number} bytes BSON bytes attempted.
 * @property {number} batches
 * @property {number} docsPerSecond
 * @property {number} mibPerSecond
 * @property {import('@poc/shared').LatencySummary} batchLatencyMs
 * @property {string[]} errors
 */

/**
 * Start one worker and expose its lifecycle as promises.
 * @param {object} workerData Input for the worker.
 * @param {(m: { inserted: number, failed: number, bytes: number }) => void} onProgress
 */
function startWorker(workerData, onProgress) {
  const worker = new Worker(new URL('./ingest-worker.js', import.meta.url), { workerData });
  /** @type {(v?: unknown) => void} */
  let resolveReady = () => {};
  /** @type {(e: Error) => void} */
  let rejectReady = () => {};
  /** @type {(v: import('./ingest-worker.js').WorkerResult) => void} */
  let resolveDone = () => {};
  /** @type {(e: Error) => void} */
  let rejectDone = () => {};
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  /** @type {Promise<import('./ingest-worker.js').WorkerResult>} */
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  // Avoid unhandled rejections when a worker fails before anyone awaits these.
  ready.catch(() => {});
  done.catch(() => {});

  worker.on('message', (/** @type {any} */ message) => {
    if (message.type === 'ready') resolveReady();
    else if (message.type === 'progress') onProgress(message);
    else if (message.type === 'done') resolveDone(message.result);
    else if (message.type === 'error') {
      const error = new Error(message.message);
      rejectReady(error);
      rejectDone(error);
    }
  });
  worker.on('error', (error) => {
    rejectReady(error);
    rejectDone(error);
  });
  worker.on('exit', (code) => {
    const error = new Error(`Ingest worker exited with code ${code} before finishing`);
    rejectReady(error);
    rejectDone(error);
  });

  return {
    ready,
    done,
    go: () => worker.postMessage('go'),
    terminate: () => worker.terminate(),
  };
}

/**
 * Ingest the prepared products into one target. Every worker connects and warms its pool first; the timer
 * starts just before the workers are told to go and stops when the last worker's final batch is acknowledged.
 * @param {IngestOptions} options
 * @returns {Promise<IngestResult>} Totals and timing.
 * @throws {Error} When a worker cannot connect or fails unexpectedly.
 */
export async function runIngest(options) {
  const { settings, ndjsonPath, batchSize, workers, concurrency, onProgress } = options;
  const progressByWorker = new Array(workers)
    .fill(null)
    .map(() => ({ inserted: 0, failed: 0, bytes: 0 }));
  /** @type {ReturnType<typeof startTimer> | undefined} */
  let timer;

  const handles = Array.from({ length: workers }, (_, workerId) =>
    startWorker(
      {
        uri: settings.uri,
        clientOptions: settings.clientOptions,
        dbName: settings.dbName,
        collection: options.collection ?? 'products',
        ndjsonPath,
        batchSize,
        concurrency,
        workerId,
        workers,
        maxRetries: options.maxRetries ?? 3,
        writeConcern: settings.clientOptions.writeConcern,
      },
      (m) => {
        progressByWorker[workerId] = m;
        if (!onProgress || !timer) return;
        const total = progressByWorker.reduce(
          (sum, p) => ({
            inserted: sum.inserted + p.inserted,
            failed: sum.failed + p.failed,
            bytes: sum.bytes + p.bytes,
          }),
          { inserted: 0, failed: 0, bytes: 0 },
        );
        onProgress({ ...total, elapsedMs: timer.elapsedMs() });
      },
    ),
  );

  try {
    await Promise.all(handles.map((h) => h.ready));
    timer = startTimer();
    for (const h of handles) h.go();
    const results = await Promise.all(handles.map((h) => h.done));
    const wallMs = timer.elapsedMs();

    const sum = (/** @type {(r: import('./ingest-worker.js').WorkerResult) => number} */ pick) =>
      results.reduce((total, r) => total + pick(r), 0);
    const bytes = sum((r) => r.bytes);
    const inserted = sum((r) => r.inserted);
    return {
      wallMs,
      inserted,
      failed: sum((r) => r.failed),
      alreadyPresent: sum((r) => r.alreadyPresent),
      retries: sum((r) => r.retries),
      bytes,
      batches: sum((r) => r.batches),
      docsPerSecond: perSecond(inserted, wallMs),
      mibPerSecond: perSecond(bytesToMiB(bytes), wallMs),
      batchLatencyMs: summarizeLatencies(results.flatMap((r) => r.latenciesMs)),
      errors: [...new Set(results.flatMap((r) => r.errors))].slice(0, 3),
    };
  } finally {
    await Promise.allSettled(handles.map((h) => h.terminate()));
  }
}
