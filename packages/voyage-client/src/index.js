// @ts-check
// Voyage AI embeddings client: one request per call, with retry and backoff on rate limits and server errors.
import { planBatches, DEFAULT_CHARS_PER_TOKEN } from './batching.js';

export { planBatches, DEFAULT_CHARS_PER_TOKEN };

/** HTTP statuses worth retrying: rate limit, request timeout and server-side failures. */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * Error from the embeddings API or the network.
 */
export class VoyageError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, retryable?: boolean }} [details]
   */
  constructor(message, { status, retryable = false } = {}) {
    super(message);
    this.name = 'VoyageError';
    /** HTTP status, or undefined for a network failure. */
    this.status = status;
    this.retryable = retryable;
  }
}

/**
 * @typedef {object} VoyageClientOptions
 * @property {string} apiKey Bearer token. Never logged or put in an error message.
 * @property {string} baseUrl For example https://ai.mongodb.com/v1.
 * @property {string} model For example voyage-4.
 * @property {number} dimension Output dimension, for example 1024.
 * @property {number} [maxRetries] Retries after the first attempt. Default 6.
 * @property {number} [baseDelayMs] Backoff base. Default 500.
 * @property {number} [maxDelayMs] Backoff cap. Default 60,000.
 * @property {typeof fetch} [fetchImpl] Replaceable for tests.
 * @property {(ms: number) => Promise<void>} [sleep] Replaceable for tests.
 * @property {() => number} [random] Replaceable for tests.
 * @property {(event: { status?: number, attempt: number, delayMs: number }) => void} [onRetry] Called before each wait.
 */

/**
 * @typedef {object} EmbedResult
 * @property {number[][]} embeddings One vector per input, in input order.
 * @property {number} totalTokens Tokens the API billed for the request.
 * @property {number} retries Retries used.
 */

/**
 * Read a Retry-After header as milliseconds. Accepts seconds or an HTTP date.
 * @param {string | null} value Header value.
 * @param {number} [now] Current time in ms, for tests.
 * @returns {number | undefined} Milliseconds to wait, or undefined when absent or unparseable.
 */
export function parseRetryAfter(value, now = Date.now()) {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/**
 * Check the API response and put vectors in input order.
 * @param {any} body Parsed JSON response.
 * @param {number} expected Number of inputs sent.
 * @param {number} dimension Expected vector length.
 * @returns {{ embeddings: number[][], totalTokens: number }}
 * @throws {VoyageError} When the response is not the shape and size requested.
 */
function readResponse(body, expected, dimension) {
  const data = body?.data;
  if (!Array.isArray(data) || data.length !== expected) {
    throw new VoyageError(
      `Embeddings response has ${Array.isArray(data) ? data.length : 'no'} items for ${expected} inputs`,
    );
  }
  /** @type {number[][]} */
  const embeddings = new Array(expected);
  data.forEach((item, position) => {
    const at = Number.isInteger(item?.index) ? item.index : position;
    const vector = item?.embedding;
    if (!Array.isArray(vector) || vector.length !== dimension || at < 0 || at >= expected) {
      throw new VoyageError(
        `Embeddings response item ${position} is not a ${dimension}-number vector`,
      );
    }
    embeddings[at] = vector;
  });
  if (embeddings.some((v) => v === undefined)) {
    throw new VoyageError('Embeddings response indexes are not a permutation of the inputs');
  }
  return { embeddings, totalTokens: Number(body?.usage?.total_tokens ?? 0) };
}

/**
 * Create a client for the embeddings endpoint.
 * @param {VoyageClientOptions} options
 * @returns {{ embed: (texts: string[], inputType: 'document' | 'query') => Promise<EmbedResult> }}
 * @throws {Error} When the API key is empty.
 */
export function createVoyageClient(options) {
  const {
    apiKey,
    baseUrl,
    model,
    dimension,
    maxRetries = 6,
    baseDelayMs = 500,
    maxDelayMs = 60_000,
    fetchImpl = fetch,
    sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = Math.random,
    onRetry,
  } = options;
  if (!apiKey) throw new Error('VOYAGE_API_KEY is not set');
  const url = `${baseUrl.replace(/\/+$/, '')}/embeddings`;

  /**
   * One HTTP attempt.
   * @param {string[]} texts
   * @param {string} inputType
   * @returns {Promise<{ embeddings: number[][], totalTokens: number }>}
   */
  async function attempt(texts, inputType) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          input: texts,
          model,
          input_type: inputType,
          output_dimension: dimension,
          output_dtype: 'float',
        }),
      });
    } catch (err) {
      throw new VoyageError(
        `Network error calling embeddings: ${/** @type {Error} */ (err).message}`,
        {
          retryable: true,
        },
      );
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300);
      const error = new VoyageError(
        `Embeddings request failed with HTTP ${response.status}: ${detail}`,
        {
          status: response.status,
          retryable: RETRYABLE_STATUS.has(response.status),
        },
      );
      /** @type {any} */ (error).retryAfterMs = parseRetryAfter(
        response.headers.get('retry-after'),
      );
      throw error;
    }
    return readResponse(await response.json(), texts.length, dimension);
  }

  return {
    /**
     * Embed texts. Retries 429 and 5xx responses and network errors with exponential backoff and full
     * jitter, waiting at least as long as Retry-After says.
     * @param {string[]} texts At most the API's per-request limit.
     * @param {'document' | 'query'} inputType
     * @returns {Promise<EmbedResult>}
     * @throws {VoyageError} On a non-retryable failure or when retries run out.
     */
    async embed(texts, inputType) {
      for (let tries = 0; ; tries++) {
        try {
          return { ...(await attempt(texts, inputType)), retries: tries };
        } catch (err) {
          if (!(err instanceof VoyageError) || !err.retryable || tries >= maxRetries) throw err;
          const backoff = random() * Math.min(maxDelayMs, baseDelayMs * 2 ** tries);
          const delayMs = Math.max(backoff, /** @type {any} */ (err).retryAfterMs ?? 0);
          onRetry?.({ status: err.status, attempt: tries + 1, delayMs });
          await sleep(delayMs);
        }
      }
    },
  };
}
