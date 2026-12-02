// @ts-check
// MongoDB Atlas data layer: the shared Mongo-API behaviour plus Atlas Search and Atlas Vector Search.
import { MongoApiDataLayer } from '@poc/data-layer-core';
import {
  TEXT_INDEX_NAME,
  VECTOR_INDEX_NAME,
  atlasTextIndexDefinition,
  atlasVectorIndexDefinition,
  getTargetSettings,
  startTimer,
  sleep,
} from '@poc/shared';
import { buildTextPipeline, buildVectorPipeline } from './pipelines.js';

export { buildTextPipeline, buildVectorPipeline };

/** Data layer for MongoDB Atlas. */
export class MongoDbDataLayer extends MongoApiDataLayer {
  /**
   * @param {string} query
   * @param {{ limit: number, category?: string }} options
   * @returns {Promise<{ items: import('@poc/data-layer-core').ProductHit[] }>}
   */
  async _textSearch(query, options) {
    const items = await this.database
      .collection('products')
      .aggregate(buildTextPipeline(query, options))
      .toArray();
    return { items: /** @type {any} */ (items) };
  }

  /**
   * @param {number[]} vector
   * @param {{ limit: number, category?: string, candidates: number }} options
   * @returns {Promise<{ items: import('@poc/data-layer-core').ProductHit[] }>}
   */
  async _vectorSearch(vector, options) {
    const items = await this.database
      .collection('products')
      .aggregate(buildVectorPipeline(vector, options))
      .toArray();
    return { items: /** @type {any} */ (items) };
  }

  /**
   * Create the Atlas Search and Vector Search indexes if missing, then poll `listSearchIndexes` until both are queryable.
   * @returns {Promise<void>}
   * @throws {Error} When a build fails or is not queryable before the timeout.
   */
  async _ensureSearchIndexes() {
    const products = /** @type {any} */ (this.database.collection('products'));
    const specs = [
      { name: TEXT_INDEX_NAME, type: 'search', definition: atlasTextIndexDefinition() },
      {
        name: VECTOR_INDEX_NAME,
        type: 'vectorSearch',
        definition: atlasVectorIndexDefinition(this.dimension),
      },
    ];
    const timer = startTimer();
    for (const spec of specs) {
      if ((await products.listSearchIndexes(spec.name).toArray()).length === 0)
        await products.createSearchIndex(spec);
    }
    for (const spec of specs) {
      for (;;) {
        const [index] = await products.listSearchIndexes(spec.name).toArray();
        if (index?.status === 'FAILED') throw new Error(`Atlas index ${spec.name} failed to build`);
        if (index?.queryable) break;
        if (timer.elapsedMs() > this.indexTimeoutMs)
          throw new Error(`Atlas index ${spec.name} was not queryable before the timeout`);
        await sleep(3000);
      }
    }
  }
}

/**
 * Create the Atlas data layer (not yet connected).
 * @param {Record<string, any>} config Validated configuration.
 * @param {{ dbName?: string }} [overrides] `dbName` replaces MONGODB_DB (used for throwaway test databases).
 * @returns {MongoDbDataLayer}
 * @throws {Error} When MONGODB_URI is empty.
 */
export function createDataLayer(config, overrides = {}) {
  const settings = getTargetSettings(/** @type {any} */ (config), 'mongodb');
  return new MongoDbDataLayer({
    settings: { ...settings, dbName: overrides.dbName ?? settings.dbName },
    candidates: config.VECTOR_CANDIDATES,
    dimension: config.VOYAGE_OUTPUT_DIMENSION,
    indexTimeoutMs: (config.EMBED_INDEX_TIMEOUT_MINUTES ?? 120) * 60_000,
  });
}
