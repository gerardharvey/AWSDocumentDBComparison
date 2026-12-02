// @ts-check
// Writes one batch of embeddings with bulkWrite updateOne operations and retries transient failures.
// updateOne with $set is idempotent, so any retry is safe.
import { asBsonDoubles } from '@poc/shared';

const TRANSIENT_CODES = new Set([91, 189, 262, 9001, 10107, 11600, 11602, 13435, 13436]);
const TRANSIENT_NAMES = new Set([
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoServerSelectionError',
  'MongoPoolClearedError',
  'MongoWaitQueueTimeoutError',
]);

/**
 * @typedef {object} EmbeddingEntry
 * @property {string} id Product _id.
 * @property {string} hash Hash of model, dimension and text.
 * @property {number[]} embedding
 */

/**
 * @typedef {object} WriteBatchResult
 * @property {number} matched Products found and updated (or already identical).
 * @property {number} missing Products in the batch that do not exist in the collection.
 * @property {number} failed Products whose write failed after all retries.
 * @property {number} retries
 * @property {string[]} errors Up to three distinct messages.
 */

/**
 * Build the update for one product.
 * @param {EmbeddingEntry} entry
 * @param {{ model: string, dimension: number }} meta
 * @returns {{ updateOne: { filter: { _id: string }, update: { $set: Record<string, unknown> } } }}
 */
export function buildEmbeddingUpdate(entry, { model, dimension }) {
  return {
    updateOne: {
      filter: { _id: entry.id },
      update: {
        $set: {
          embedding: asBsonDoubles(entry.embedding),
          embeddingModel: model,
          embeddingDim: dimension,
          embeddingHash: entry.hash,
          embeddingStale: false,
        },
      },
    },
  };
}

/**
 * @param {any} err
 * @returns {boolean}
 */
function isTransient(err) {
  return (
    TRANSIENT_NAMES.has(err?.name) ||
    TRANSIENT_CODES.has(err?.code) ||
    Boolean(err?.writeConcernError) ||
    (typeof err?.hasErrorLabel === 'function' && err.hasErrorLabel('RetryableWriteError'))
  );
}

/**
 * Write a batch, retrying transient errors with exponential backoff and full jitter.
 * @param {{ bulkWrite: (ops: object[], options: object) => Promise<{ matchedCount: number }> }} collection
 * @param {EmbeddingEntry[]} entries
 * @param {object} options
 * @param {string} options.model
 * @param {number} options.dimension
 * @param {{ w: string | number }} options.writeConcern
 * @param {number} [options.maxRetries] Default 3.
 * @param {number} [options.baseDelayMs] Default 200.
 * @param {number} [options.maxDelayMs] Default 5000.
 * @param {(ms: number) => Promise<void>} [options.sleep] Replaceable for tests.
 * @param {() => number} [options.random] Replaceable for tests.
 * @returns {Promise<WriteBatchResult>} Never throws for database errors.
 */
export async function writeEmbeddingBatch(collection, entries, options) {
  const {
    model,
    dimension,
    writeConcern,
    maxRetries = 3,
    baseDelayMs = 200,
    maxDelayMs = 5000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = Math.random,
  } = options;
  const ops = entries.map((e) => buildEmbeddingUpdate(e, { model, dimension }));
  /** @type {Set<string>} */
  const errors = new Set();
  let retries = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await collection.bulkWrite(ops, { ordered: false, writeConcern });
      const matched = result.matchedCount;
      return {
        matched,
        missing: entries.length - matched,
        failed: 0,
        retries,
        errors: [...errors],
      };
    } catch (err) {
      if (errors.size < 3)
        errors.add(String(/** @type {Error} */ (err)?.message ?? err).slice(0, 200));
      if (isTransient(err) && attempt < maxRetries) {
        retries++;
        await sleep(Math.min(maxDelayMs, random() * baseDelayMs * 2 ** attempt));
        continue;
      }
      return { matched: 0, missing: 0, failed: entries.length, retries, errors: [...errors] };
    }
  }
}
