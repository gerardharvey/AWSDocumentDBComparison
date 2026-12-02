// @ts-check
// Definitions of the text and vector indexes on `products`, so the embedder and the data layers build the same ones.

export const TEXT_INDEX_NAME = 'products_text';
export const VECTOR_INDEX_NAME = 'products_vector';

/** Fields both databases search, with the relative weight DocumentDB applies. Atlas boosts `name` in the query. */
export const TEXT_FIELD_WEIGHTS = Object.freeze({
  name: 10,
  brand: 5,
  category: 3,
  description: 1,
});

/**
 * Atlas Search index definition for full-text search (passed to createSearchIndex).
 * @returns {Record<string, unknown>}
 */
export function atlasTextIndexDefinition() {
  return {
    mappings: {
      dynamic: false,
      fields: {
        name: { type: 'string' },
        description: { type: 'string' },
        brand: { type: 'string' },
        category: [{ type: 'string' }, { type: 'token' }],
        categorySlug: { type: 'token' },
      },
    },
  };
}

/**
 * Atlas Vector Search index definition (passed to createSearchIndex with type "vectorSearch").
 * @param {number} dimensions Vector length.
 * @returns {Record<string, unknown>}
 */
export function atlasVectorIndexDefinition(dimensions) {
  return {
    fields: [
      { type: 'vector', path: 'embedding', numDimensions: dimensions, similarity: 'cosine' },
      { type: 'filter', path: 'categorySlug' },
    ],
  };
}

/**
 * DocumentDB text index: key and options for createIndex.
 * DocumentDB accepts explicit weights on at most three fields, and a field with no weight gets the default
 * weight of 1. `description` has weight 1, so it is left out of `weights`: the effective weighting is unchanged.
 * @returns {{ key: Record<string, 'text'>, options: { name: string, weights: Record<string, number> } }}
 */
export function documentDbTextIndex() {
  return {
    key: { name: 'text', description: 'text', brand: 'text', category: 'text' },
    options: {
      name: TEXT_INDEX_NAME,
      weights: Object.fromEntries(
        Object.entries(TEXT_FIELD_WEIGHTS).filter(([, weight]) => weight !== 1),
      ),
    },
  };
}

/**
 * DocumentDB HNSW vector index as a createIndexes command. The drivers' createIndex helper rejects
 * `vectorOptions`, so the embedder sends this command directly.
 * @param {object} args
 * @param {string} args.collection Collection name.
 * @param {number} args.dimensions Vector length (at most 2,000 for an index).
 * @param {number} args.m Maximum connections per node (2 to 100).
 * @param {number} args.efConstruction Candidate list size while building (must be at least 2 * m).
 * @returns {Record<string, unknown>}
 * @throws {Error} When efConstruction is below 2 * m, which DocumentDB rejects.
 */
export function documentDbVectorIndexCommand({ collection, dimensions, m, efConstruction }) {
  if (efConstruction < 2 * m) {
    throw new Error(`HNSW_EF_CONSTRUCTION (${efConstruction}) must be at least 2 x HNSW_M (${m})`);
  }
  return {
    createIndexes: collection,
    indexes: [
      {
        name: VECTOR_INDEX_NAME,
        key: { embedding: 'vector' },
        vectorOptions: { type: 'hnsw', dimensions, similarity: 'cosine', m, efConstruction },
      },
    ],
  };
}
