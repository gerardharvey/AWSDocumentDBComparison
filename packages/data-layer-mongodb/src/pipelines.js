// @ts-check
// Aggregation pipelines for MongoDB Atlas search. Pure functions, so they are unit-tested without a cluster.
import { TEXT_INDEX_NAME, VECTOR_INDEX_NAME, TEXT_FIELD_WEIGHTS, asBsonDoubles } from '@poc/shared';
import { PRODUCT_PUBLIC_FIELDS } from '@poc/data-layer-core';

/** Public fields to keep, plus the score. Listing fields (rather than excluding `embedding`) keeps the vector out by construction. */
const keep = Object.fromEntries(PRODUCT_PUBLIC_FIELDS.map((f) => [f, 1]));

/**
 * Atlas Search pipeline for full text. One `must` clause holds a `compound` of `text` clauses, one per field, each
 * boosted by the field weights shared with DocumentDB (name 10, brand 5, category 3, description 1), so a document
 * matching any field qualifies and name matches rank highest.
 * @param {string} query
 * @param {{ limit: number, category?: string }} options
 * @returns {object[]}
 */
export function buildTextPipeline(query, { limit, category }) {
  const should = Object.entries(TEXT_FIELD_WEIGHTS).map(([path, weight]) => ({
    text: { query, path, ...(weight === 1 ? {} : { score: { boost: { value: weight } } }) },
  }));
  /** @type {Record<string, unknown>} */
  const compound = { must: [{ compound: { should, minimumShouldMatch: 1 } }] };
  if (category) compound.filter = [{ equals: { path: 'categorySlug', value: category } }];
  return [
    { $search: { index: TEXT_INDEX_NAME, compound } },
    { $limit: limit },
    { $project: { ...keep, score: { $meta: 'searchScore' } } },
  ];
}

/**
 * `$vectorSearch` pipeline. The category filter is applied inside the search (pre-filtering), which needs
 * `categorySlug` declared as a filter field in the index.
 * @param {number[]} vector
 * @param {{ limit: number, category?: string, candidates: number }} options
 * @returns {object[]}
 */
export function buildVectorPipeline(vector, { limit, category, candidates }) {
  return [
    {
      $vectorSearch: {
        index: VECTOR_INDEX_NAME,
        path: 'embedding',
        queryVector: asBsonDoubles(vector),
        numCandidates: Math.max(candidates, limit),
        limit,
        ...(category ? { filter: { categorySlug: category } } : {}),
      },
    },
    { $project: { ...keep, score: { $meta: 'vectorSearchScore' } } },
  ];
}
