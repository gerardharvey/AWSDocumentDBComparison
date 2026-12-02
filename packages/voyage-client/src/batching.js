// @ts-check
// Splits texts into embedding requests that respect both the per-request input limit and the token limit.

/** Rough characters per token for English product text, used until real usage numbers are known. */
export const DEFAULT_CHARS_PER_TOKEN = 4;

/**
 * @typedef {object} BatchLimits
 * @property {number} maxInputs Inputs per request (voyage-4 allows 1,000).
 * @property {number} maxTokens Tokens per request (voyage-4 allows 320,000). Pass a value with some headroom.
 * @property {() => number} [charsPerToken] Current estimate, read for every item so it can be corrected from usage.
 */

/**
 * Group items into batches without exceeding either limit. A single item that alone exceeds the token budget
 * still gets its own batch, so the API reports the problem instead of this function hiding it.
 * @template {{ text: string }} T
 * @param {Iterable<T> | AsyncIterable<T>} items Items in the order they should be embedded.
 * @param {BatchLimits} limits
 * @returns {AsyncGenerator<T[]>} Batches in input order.
 * @throws {Error} When a limit is not a positive number.
 */
export async function* planBatches(items, limits) {
  const { maxInputs, maxTokens, charsPerToken = () => DEFAULT_CHARS_PER_TOKEN } = limits;
  if (!(maxInputs >= 1) || !(maxTokens >= 1)) throw new Error('Batch limits must be positive');
  /** @type {T[]} */
  let batch = [];
  let tokens = 0;
  for await (const item of items) {
    const estimate = Math.max(1, Math.ceil(item.text.length / charsPerToken()));
    if (batch.length > 0 && (batch.length >= maxInputs || tokens + estimate > maxTokens)) {
      yield batch;
      batch = [];
      tokens = 0;
    }
    batch.push(item);
    tokens += estimate;
  }
  if (batch.length > 0) yield batch;
}
