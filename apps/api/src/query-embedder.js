// @ts-check
// Embeds free-text vector-search queries with Voyage AI (input_type "query") and keeps recent results in an LRU cache,
// so repeated queries cost nothing and do not add Voyage latency to the database comparison.
import { createVoyageClient } from '@poc/voyage-client';

/**
 * @typedef {object} QueryEmbeddingClient
 * @property {(texts: string[], inputType: 'document' | 'query') => Promise<{ embeddings: number[][] }>} embed
 */

/**
 * Build a query embedder around an embeddings client.
 * Concurrent requests for the same text share one call. Failures are not cached.
 * @param {object} options
 * @param {QueryEmbeddingClient | null} options.client Embeddings client, or null when no API key is configured.
 * @param {number} options.cacheSize Maximum cached queries; 0 disables caching.
 * @returns {{ embedQuery: (text: string) => Promise<number[]>, cacheSize: () => number }}
 */
export function createQueryEmbedder({ client, cacheSize }) {
  /** @type {Map<string, number[]>} */
  const cache = new Map();
  /** @type {Map<string, Promise<number[]>>} */
  const inflight = new Map();

  return {
    /**
     * Vector for a search query.
     * @param {string} text
     * @returns {Promise<number[]>}
     * @throws {Error} When no client is configured or the embeddings call fails.
     */
    async embedQuery(text) {
      const hit = cache.get(text);
      if (hit) {
        // Re-insert so the Map's insertion order tracks recency.
        cache.delete(text);
        cache.set(text, hit);
        return hit;
      }
      if (!client)
        throw new Error('VOYAGE_API_KEY is not set, so free-text vector search is unavailable');
      let pending = inflight.get(text);
      if (!pending) {
        pending = client
          .embed([text], 'query')
          .then(({ embeddings }) => {
            const vector = embeddings[0];
            if (cacheSize > 0) {
              cache.set(text, vector);
              if (cache.size > cacheSize)
                cache.delete(/** @type {string} */ (cache.keys().next().value));
            }
            return vector;
          })
          .finally(() => inflight.delete(text));
        inflight.set(text, pending);
      }
      return pending;
    },
    cacheSize: () => cache.size,
  };
}

/**
 * Build the query embedder from configuration.
 * @param {Readonly<import('@poc/config').Config>} config
 * @returns {ReturnType<typeof createQueryEmbedder>} Works without an API key; embedding then fails with a clear error.
 */
export function createQueryEmbedderFromConfig(config) {
  const client = config.VOYAGE_API_KEY
    ? createVoyageClient({
        apiKey: config.VOYAGE_API_KEY,
        baseUrl: config.VOYAGE_BASE_URL,
        model: config.VOYAGE_MODEL,
        dimension: config.VOYAGE_OUTPUT_DIMENSION,
        maxRetries: config.VOYAGE_MAX_RETRIES,
      })
    : null;
  return createQueryEmbedder({ client, cacheSize: config.API_QUERY_EMBEDDING_CACHE_SIZE });
}
