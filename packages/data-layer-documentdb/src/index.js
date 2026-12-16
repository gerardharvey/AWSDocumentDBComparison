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
      .aggregate(buildTextPipeline(query, options), { allowDiskUse: true })
      .toArray();
    return { items: /** @type {any} */ (items) };
  }

  /**
   * @param {number[]} vector
   * @param {{ limit: number, category?: string, candidates: number }} options
   * @returns {Promise<{ items: import('@poc/data-layer-core').ProductHit[] }>}
   */
  async _vectorSearch(vector, options) {
    // Vector searches run against products_vectors (populated and indexed by the embedder).
    const items = await this.database
      .collection('products_vectors')
      .aggregate(buildVectorPipeline(vector, options))
      .toArray();
    return { items: /** @type {any} */ (items) };
  }

  /**
   * Create the text index and the HNSW vector index if missing. DocumentDB builds both inside the call, so there is
   * nothing to poll. `createIndex` with `vectorOptions` fails in some drivers, so the command is sent directly.
   * The HNSW index lives on `products_vectors` (a copy of products that have an embedding), which avoids
   * "Invalid type for vector" errors from documents without an embedding field.
   * @returns {Promise<void>}
   */
  async _ensureSearchIndexes() {
    const products = this.database.collection('products');
    const textNames = new Set((await products.listIndexes().toArray()).map((i) => String(i.name)));
    if (!textNames.has(TEXT_INDEX_NAME)) {
      const { key, options } = documentDbTextIndex();
      await products.createIndex(/** @type {any} */ (key), options);
    }

    // Ensure products_vectors exists. The embedder populates it; here we create it if missing so
    // the data layer works in contract tests and other non-embedder contexts. Stream in batches to
    // avoid materialising 500 k+ large documents in Node.js memory (DocumentDB may not run $out
    // server-side the way Atlas does).
    const vectorsExist =
      (await this.database.listCollections({ name: 'products_vectors' }).toArray()).length > 0;
    if (!vectorsExist) {
      const dest = this.database.collection('products_vectors');
      const BATCH = 500;
      const cursor = products.find(
        { embedding: { $exists: true, $type: 'array' } },
        { batchSize: BATCH },
      );
      /** @type {object[]} */
      let batch = [];
      for await (const doc of cursor) {
        batch.push(doc);
        if (batch.length >= BATCH) {
          await dest.insertMany(batch, { ordered: false });
          batch = [];
        }
      }
      if (batch.length > 0) await dest.insertMany(batch, { ordered: false });
    }

    const productVectors = this.database.collection('products_vectors');
    const vectorNames = new Set(
      (await productVectors.listIndexes().toArray()).map((i) => String(i.name)),
    );
    if (!vectorNames.has(VECTOR_INDEX_NAME)) {
      await this.database.command(
        documentDbVectorIndexCommand({
          collection: 'products_vectors',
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
