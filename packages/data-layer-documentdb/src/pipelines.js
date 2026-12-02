// @ts-check
// Aggregation pipelines for Amazon DocumentDB (8.0; the same pipelines run on 5.0). Pure functions, so they are unit-tested without a cluster.
import { asBsonDoubles } from '@poc/shared';
import { PRODUCT_PUBLIC_FIELDS } from '@poc/data-layer-core';

const keep = Object.fromEntries(PRODUCT_PUBLIC_FIELDS.map((f) => [f, 1]));

/** Extra candidates fetched when a category filter has to be applied after the vector search. */
export const CATEGORY_OVERSAMPLE = 4;

/**
 * `$text` pipeline: match, sort by text score, limit, project with the score. The fields are listed explicitly
 * (not "everything except embedding") because DocumentDB documents `$meta` only in an inclusion projection.
 * @param {string} query
 * @param {{ limit: number, category?: string }} options
 * @returns {object[]}
 */
export function buildTextPipeline(query, { limit, category }) {
  return [
    { $match: { $text: { $search: query }, ...(category ? { categorySlug: category } : {}) } },
    { $sort: { score: { $meta: 'textScore' } } },
    { $limit: limit },
    { $project: { ...keep, score: { $meta: 'textScore' } } },
  ];
}

/**
 * `$search.vectorSearch` pipeline (works on DocumentDB 5.0 and 8.0). It has no pre-filter, so a category is applied with a `$match`
 * afterwards and `k` is oversampled so enough results survive it; the result is then cut to `limit`.
 * DocumentDB exposes no score, so none is projected and callers get rank order.
 * @param {number[]} vector
 * @param {{ limit: number, category?: string, candidates: number }} options
 * @returns {object[]}
 */
export function buildVectorPipeline(vector, { limit, category, candidates }) {
  const k = category ? limit * CATEGORY_OVERSAMPLE : limit;
  return [
    {
      $search: {
        vectorSearch: {
          vector: asBsonDoubles(vector),
          path: 'embedding',
          similarity: 'cosine',
          k,
          efSearch: Math.min(1000, Math.max(candidates, k)),
        },
      },
    },
    ...(category ? [{ $match: { categorySlug: category } }] : []),
    { $limit: limit },
    { $project: keep },
  ];
}
