// @ts-check
// Worker thread: owns one MongoClient, reads its share of the embedding cache and keeps several bulkWrites in flight.
import { parentPort, workerData } from 'node:worker_threads';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { MongoClient } from 'mongodb';
import { startTimer, forEachConcurrent } from '@poc/shared';
import { writeEmbeddingBatch } from './write-batch.js';

/**
 * @typedef {object} WriteWorkerInput
 * @property {string} uri Connection string. Never logged.
 * @property {Record<string, unknown>} clientOptions
 * @property {string} dbName
 * @property {string} cachePath
 * @property {Uint8Array} keep Bitmap by cache line number: 1 means write this line.
 * @property {number} batchSize
 * @property {number} concurrency
 * @property {number} workerId
 * @property {number} workers
 * @property {string} model
 * @property {number} dimension
 * @property {{ w: string | number }} writeConcern
 */

/**
 * @typedef {object} WriteWorkerResult
 * @property {number} matched
 * @property {number} missing
 * @property {number} failed
 * @property {number} retries
 * @property {number} batches
 * @property {number[]} latenciesMs
 * @property {string[]} errors
 */

/**
 * Yield this worker's batches. Kept line number n (counting only kept lines) goes to batch floor(n / batchSize),
 * and batch b belongs to worker b % workers. Lines owned by other workers are skipped without parsing.
 * @param {WriteWorkerInput} input
 * @returns {AsyncGenerator<{ id: string, hash: string, embedding: number[] }[]>}
 */
export async function* ownBatches(input) {
  const rl = createInterface({ input: createReadStream(input.cachePath), crlfDelay: Infinity });
  let lineNo = 0;
  let kept = 0;
  /** @type {{ id: string, hash: string, embedding: number[] }[]} */
  let current = [];
  let currentBatch = 0;
  for await (const line of rl) {
    if (line === '') continue;
    const thisLine = lineNo++;
    if (!input.keep[thisLine]) continue;
    const batch = Math.floor(kept++ / input.batchSize);
    if (batch !== currentBatch) {
      if (current.length > 0) yield current;
      current = [];
      currentBatch = batch;
    }
    if (batch % input.workers === input.workerId) current.push(JSON.parse(line));
  }
  if (current.length > 0) yield current;
}

/**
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
 * Connect, warm the pool, report ready, wait for "go", write, report done.
 * @param {WriteWorkerInput} input
 * @param {import('node:worker_threads').MessagePort} port
 * @returns {Promise<void>}
 */
async function main(input, port) {
  const client = new MongoClient(input.uri, input.clientOptions);
  try {
    await client.connect();
    const db = client.db(input.dbName);
    await Promise.all(Array.from({ length: input.concurrency }, () => db.command({ ping: 1 })));
    port.postMessage({ type: 'ready' });
    await waitForGo(port);

    /** @type {WriteWorkerResult} */
    const result = {
      matched: 0,
      missing: 0,
      failed: 0,
      retries: 0,
      batches: 0,
      latenciesMs: [],
      errors: [],
    };
    const progress = setInterval(
      () => port.postMessage({ type: 'progress', written: result.matched, failed: result.failed }),
      1000,
    );
    const collection = /** @type {any} */ (db.collection('products'));
    try {
      await forEachConcurrent(ownBatches(input), input.concurrency, async (entries) => {
        const timer = startTimer();
        const r = await writeEmbeddingBatch(collection, entries, {
          model: input.model,
          dimension: input.dimension,
          writeConcern: input.writeConcern,
        });
        result.latenciesMs.push(timer.elapsedMs());
        result.batches++;
        result.matched += r.matched;
        result.missing += r.missing;
        result.failed += r.failed;
        result.retries += r.retries;
        for (const e of r.errors)
          if (result.errors.length < 3 && !result.errors.includes(e)) result.errors.push(e);
      });
    } finally {
      clearInterval(progress);
    }
    port.postMessage({ type: 'done', result });
  } catch (err) {
    port.postMessage({ type: 'error', message: /** @type {Error} */ (err).message });
  } finally {
    await client.close();
  }
}

if (parentPort) {
  await main(/** @type {WriteWorkerInput} */ (workerData), parentPort);
}
