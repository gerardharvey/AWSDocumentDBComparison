// @ts-check
// Reads the NDJSON cache and yields only the batches that belong to one worker.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { reviveProduct } from '@poc/shared';

/**
 * Yield batches of products for one worker. Batch number n (counting from 0, batchSize lines each) goes to
 * worker n % workers, so the workers split the file between them without coordinating, and every batch
 * is the same whatever the worker count. Lines belonging to other workers are skipped without parsing.
 * @param {object} args
 * @param {string} args.ndjsonPath Path to products.ndjson.
 * @param {number} args.batchSize Documents per batch.
 * @param {number} args.workerId This worker's index, from 0.
 * @param {number} args.workers Total number of workers.
 * @returns {AsyncGenerator<import('@poc/shared').Product[]>} Batches of revived products.
 * @throws {Error} When the file cannot be read or a line is not valid JSON.
 */
export async function* streamBatches({ ndjsonPath, batchSize, workerId, workers }) {
  const lines = createInterface({
    input: createReadStream(ndjsonPath),
    crlfDelay: Infinity,
  });
  /** @type {string[]} */
  let current = [];
  let lineNo = 0;
  let currentBatch = 0;

  const flush = () => current.map((line) => reviveProduct(JSON.parse(line)));

  for await (const line of lines) {
    if (line === '') continue;
    const batch = Math.floor(lineNo / batchSize);
    if (batch !== currentBatch) {
      if (current.length > 0) yield flush();
      current = [];
      currentBatch = batch;
    }
    if (batch % workers === workerId) current.push(line);
    lineNo++;
  }
  if (current.length > 0) yield flush();
}
