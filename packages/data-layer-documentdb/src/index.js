// @ts-check
// Amazon DocumentDB data layer: the shared Mongo-API behaviour plus $text search and HNSW vector search.
import { MongoApiDataLayer } from '@poc/data-layer-core';
import {
  TEXT_INDEX_NAME,
  VECTOR_INDEX_NAME,
  documentDbTextIndex,
  documentDbVectorIndexCommand,
  getTargetSettings,
} from '@poc/shared';
import { buildTextPipeline, buildVectorPipeline } from './pipelines.js';

export { buildTextPipeline, buildVectorPipeline };

/** Data layer for Amazon DocumentDB 8.0 (instance-based; the same code runs on 5.0). */
export class DocumentDbDataLayer extends MongoApiDataLayer {
  /**
   * @param {import('@poc/data-layer-core').MongoApiOptions & { hnsw?: { m: number, efConstruction: number } }} options
   */
  constructor(options) {
    super(options);
    this.hnsw = options.hnsw ?? { m: 16, efConstruction: 64 };
  }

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
   * Create the text index and the HNSW vector index if missing. DocumentDB builds both inside the call, so there is
   * nothing to poll. `createIndex` with `vectorOptions` fails in some drivers, so the command is sent directly.
   * @returns {Promise<void>}
   */
  async _ensureSearchIndexes() {
    const products = this.database.collection('products');
    const names = new Set((await products.listIndexes().toArray()).map((i) => String(i.name)));
    if (!names.has(TEXT_INDEX_NAME)) {
      const { key, options } = documentDbTextIndex();
      await products.createIndex(/** @type {any} */ (key), options);
    }
    if (!names.has(VECTOR_INDEX_NAME)) {
      await this.database.command(
        documentDbVectorIndexCommand({
          collection: 'products',
          dimensions: this.dimension,
          m: this.hnsw.m,
          efConstruction: this.hnsw.efConstruction,
        }),
      );
    }
  }
}

/**
 * Create the DocumentDB data layer (not yet connected). The TLS CA file and retryWrites=false come from
 * getTargetSettings; replicaSet, directConnection and tlsAllowInvalidHostnames come from the URI.
 * @param {Record<string, any>} config Validated configuration.
 * @param {{ dbName?: string }} [overrides] `dbName` replaces DOCUMENTDB_DB (used for throwaway test databases).
 * @returns {DocumentDbDataLayer}
 * @throws {Error} When DOCUMENTDB_URI is empty.
 */
export function createDataLayer(config, overrides = {}) {
  const settings = getTargetSettings(/** @type {any} */ (config), 'documentdb');
  return new DocumentDbDataLayer({
    settings: { ...settings, dbName: overrides.dbName ?? settings.dbName },
    candidates: config.VECTOR_CANDIDATES,
    dimension: config.VOYAGE_OUTPUT_DIMENSION,
    hnsw: { m: config.HNSW_M, efConstruction: config.HNSW_EF_CONSTRUCTION },
  });
}
