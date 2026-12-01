// @ts-check
// Inserts one batch with bounded retries, treating "already inserted" as success on a retry.

const DUPLICATE_KEY = 11000;
// Interrupted, primary stepped down, shutdown in progress, not writable primary, and similar.
const TRANSIENT_CODES = new Set([91, 189, 262, 9001, 10107, 11600, 11602, 13435, 13436]);
const TRANSIENT_NAMES = new Set([
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoServerSelectionError',
  'MongoPoolClearedError',
  'MongoWaitQueueTimeoutError',
]);

/**
 * @typedef {object} InsertResult
 * @property {number} inserted Documents now present in the collection because of this call (includes alreadyPresent).
 * @property {number} failed Documents that could not be inserted.
 * @property {number} alreadyPresent Documents found already stored when retrying after a partial success.
 * @property {number} retries Retries used.
 * @property {string[]} errors Up to three distinct error messages.
 */

/**
 * @typedef {object} InsertOptions
 * @property {number} [maxRetries] Retries after the first attempt. Default 3.
 * @property {number} [baseDelayMs] Backoff base. Default 200.
 * @property {number} [maxDelayMs] Backoff cap. Default 5000.
 * @property {{ w: string | number }} [writeConcern] Default { w: "majority" }.
 * @property {(ms: number) => Promise<void>} [sleep] Replaceable for tests.
 * @property {() => number} [random] Replaceable for tests.
 */

/**
 * @param {unknown} err
 * @returns {{ writeErrors: { code?: number, errmsg?: string }[], isBulk: boolean, transient: boolean, message: string }}
 */
function classify(err) {
  const e = /** @type {any} */ (err) ?? {};
  const raw = e.writeErrors;
  const writeErrors = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const isBulk = e.name === 'MongoBulkWriteError' || writeErrors.length > 0;
  const hasWriteConcernError =
    Boolean(e.writeConcernError) || Boolean(e.result?.hasWriteConcernError?.());
  const labelled = typeof e.hasErrorLabel === 'function' && e.hasErrorLabel('RetryableWriteError');
  const transient =
    TRANSIENT_NAMES.has(e.name) || TRANSIENT_CODES.has(e.code) || labelled || hasWriteConcernError;
  return { writeErrors, isBulk, transient, message: String(e.message ?? err) };
}

/**
 * Insert a batch with `insertMany(docs, { ordered: false, writeConcern })` and retry transient failures with
 * exponential backoff and full jitter. A duplicate-key error on the first attempt is a failure (the document
 * existed before the load); on a retry it means an earlier attempt already stored it, so it is not a failure.
 * @param {{ insertMany: (docs: unknown[], options: object) => Promise<unknown> }} collection Target collection.
 * @param {unknown[]} docs Documents to insert.
 * @param {InsertOptions} [options] Retry and write-concern settings.
 * @returns {Promise<InsertResult>} What happened to the batch. Never throws for database errors.
 */
export async function insertBatchWithRetry(collection, docs, options = {}) {
  const {
    maxRetries = 3,
    baseDelayMs = 200,
    maxDelayMs = 5000,
    writeConcern = { w: 'majority' },
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = Math.random,
  } = options;
  /** @type {Set<string>} */
  const errors = new Set();
  let retries = 0;

  for (let attempt = 0; ; attempt++) {
    try {
      await collection.insertMany(docs, { ordered: false, writeConcern });
      return { inserted: docs.length, failed: 0, alreadyPresent: 0, retries, errors: [...errors] };
    } catch (err) {
      const info = classify(err);
      if (errors.size < 3) errors.add(info.message.slice(0, 200));

      if (info.transient && attempt < maxRetries) {
        retries++;
        await sleep(Math.min(maxDelayMs, random() * baseDelayMs * 2 ** attempt));
        continue;
      }

      if (info.isBulk) {
        const duplicates = info.writeErrors.filter((w) => w.code === DUPLICATE_KEY).length;
        const others = info.writeErrors.length - duplicates;
        const alreadyPresent = attempt > 0 ? duplicates : 0;
        const failed = Math.min(docs.length, others + (attempt > 0 ? 0 : duplicates));
        return {
          inserted: docs.length - failed,
          failed,
          alreadyPresent,
          retries,
          errors: [...errors],
        };
      }

      return { inserted: 0, failed: docs.length, alreadyPresent: 0, retries, errors: [...errors] };
    }
  }
}
