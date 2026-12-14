// @ts-check
// Database-neutral error type. Data layers map driver errors to this so callers never see driver internals.

/**
 * Error codes callers can rely on.
 * - NOT_FOUND: the record does not exist.
 * - CONFLICT: a unique key already exists (duplicate email or product id).
 * - VALIDATION: the input is not acceptable (unknown field, key starting with "$", bad type).
 * - INSUFFICIENT_STOCK: checkout found items short of stock; `details.itemIds` lists them.
 * - UNAVAILABLE: the database cannot be reached or timed out. Safe to retry.
 * - INTERNAL: anything else.
 * @typedef {'NOT_FOUND' | 'CONFLICT' | 'VALIDATION' | 'INSUFFICIENT_STOCK' | 'UNAVAILABLE' | 'INTERNAL'} DataLayerErrorCode
 */

export class DataLayerError extends Error {
  /**
   * @param {DataLayerErrorCode} code
   * @param {string} message Safe to show to a client: never includes connection strings or driver text.
   * @param {Record<string, unknown>} [details] Extra structured facts, for example `{ itemIds: [...] }`.
   * @param {{ cause?: unknown }} [options]
   */
  constructor(code, message, details = {}, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'DataLayerError';
    this.code = code;
    this.details = details;
  }
}

const DUPLICATE_KEY = 11000;
const TRANSIENT_NAMES = new Set([
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoServerSelectionError',
  'MongoPoolClearedError',
  'MongoWaitQueueTimeoutError',
  'MongoTopologyClosedError',
  'MongoNotConnectedError',
  // Thrown when the driver ends an implicit session on a recycled connection under pool pressure.
  'MongoExpiredSessionError',
]);

/**
 * Turn any thrown value into a DataLayerError. A DataLayerError passes through unchanged.
 * Driver messages are not copied into the new error, because they can contain hostnames.
 * @param {unknown} err
 * @param {string} [what] Short description of the operation, for the message.
 * @returns {DataLayerError}
 */
export function mapDriverError(err, what = 'database operation') {
  if (err instanceof DataLayerError) return err;
  const e = /** @type {any} */ (err) ?? {};
  if (e.code === DUPLICATE_KEY)
    return new DataLayerError('CONFLICT', `${what}: record already exists`, {}, { cause: err });
  if (TRANSIENT_NAMES.has(e.name) || e.code === 50 /* MaxTimeMSExpired */) {
    return new DataLayerError('UNAVAILABLE', `${what}: database unavailable`, {}, { cause: err });
  }
  return new DataLayerError('INTERNAL', `${what} failed`, {}, { cause: err });
}
