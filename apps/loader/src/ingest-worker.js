// @ts-check
// Worker thread: owns one MongoClient, reads its share of the NDJSON cache and keeps several batches in flight.
import { parentPort, workerData } from 'node:worker_threads';
import { MongoClient, BSON } from 'mongodb';
import { startTimer } from '@poc/shared';
import { streamBatches } from './stream-batches.js';
import { insertBatchWithRetry } from './insert-batch.js';

/**
 * @typedef {object} WorkerInput
 * @property {string} uri Connection string. Never logged.
 * @property {Record<string, unknown>} clientOptions Driver options.
 * @property {string} dbName
 * @property {string} collection
 * @property {string} ndjsonPath
 * @property {number} batchSize
 * @property {number} concurrency Batches in flight at once.
 * @property {number} workerId
 * @property {number} workers
 * @property {number} maxRetries
 * @property {{ w: string | number }} writeConcern
 */

/**
 * @typedef {object} WorkerResult
 * @property {number} inserted
 * @property {number} failed
 * @property {number} alreadyPresent
 * @property {number} retries
 * @property {number} bytes BSON size of every document attempted.
 * @property {number} batches
 * @property {number[]} latenciesMs Per-batch latency including retries.
 * @property {string[]} errors
 */

/**
 * Wait for the parent's "go" message, so every worker starts together after connecting.
 * @param {import('node:worker_threads').MessagePort} port
 * @returns {Promise<void>}
 */
function waitForGo(port) {
  return new Promise((resolve) => {
    port.on('message', function onMessage(message) {
      if (message === 'go') {
        port.off('message', onMessage);
        resolve();
      }
    });
  });
}

/**
 * Stream this worker's batches into the collection.
 * @param {{ insertMany: (docs: unknown[], options: object) => Promise<unknown> }} collection
 * @param {WorkerInput} input
 * @param {import('node:worker_threads').MessagePort} port
 * @returns {Promise<WorkerResult>}
 */
async function ingest(collection, input, port) {
  /** @type {WorkerResult} */
  const result = {
    inserted: 0,
    failed: 0,
    alreadyPresent: 0,
    retries: 0,
    bytes: 0,
    batches: 0,
    latenciesMs: [],
    errors: [],
  };
  const progress = setInterval(() => {
    port.postMessage({
      type: 'progress',
      inserted: result.inserted,
      failed: result.failed,
      bytes: result.bytes,
    });
  }, 1000);

  /** @param {import('@poc/shared').Product[]} docs */
  const sendBatch = async (docs) => {
    let bytes = 0;
    for (const doc of docs) bytes += BSON.calculateObjectSize(doc);
    const timer = startTimer();
    const outcome = await insertBatchWithRetry(collection, docs, {
      maxRetries: input.maxRetries,
      writeConcern: input.writeConcern,
    });
    result.latenciesMs.push(timer.elapsedMs());
    result.bytes += bytes;
    result.batches++;
    result.inserted += outcome.inserted;
    result.failed += outcome.failed;
    result.alreadyPresent += outcome.alreadyPresent;
    result.retries += outcome.retries;
    for (const message of outcome.errors) {
      if (result.errors.length < 3 && !result.errors.includes(message)) result.errors.push(message);
    }
  };

  try {
    /** @type {Set<Promise<void>>} */
    const inflight = new Set();
    for await (const docs of streamBatches(input)) {
      while (inflight.size >= input.concurrency) await Promise.race(inflight);
      const pending = sendBatch(docs).finally(() => inflight.delete(pending));
      inflight.add(pending);
    }
    await Promise.all(inflight);
  } finally {
    clearInterval(progress);
  }
  return result;
}

/**
 * Worker entry point: connect, warm the pool, report ready, wait for "go", ingest, report done.
 * @param {WorkerInput} input
 * @param {import('node:worker_threads').MessagePort} port
 * @returns {Promise<void>}
 */
async function main(input, port) {
  const client = new MongoClient(input.uri, input.clientOptions);
  try {
    await client.connect();
    const db = client.db(input.dbName);
    // Open the connections now so connection setup is not counted in the timed ingest.
    await Promise.all(Array.from({ length: input.concurrency }, () => db.command({ ping: 1 })));
    port.postMessage({ type: 'ready' });
    await waitForGo(port);
    const result = await ingest(/** @type {any} */ (db.collection(input.collection)), input, port);
    port.postMessage({ type: 'done', result });
  } catch (err) {
    port.postMessage({ type: 'error', message: /** @type {Error} */ (err).message });
  } finally {
    await client.close();
  }
}

if (parentPort) {
  await main(/** @type {WorkerInput} */ (workerData), parentPort);
}
