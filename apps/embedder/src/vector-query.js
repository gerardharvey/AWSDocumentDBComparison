// @ts-check
// Builds the vector search pipeline for each database. The data layers will own this later; the embedder needs it
// now to probe that a new vector index answers queries and to compare results across the two databases.
import { VECTOR_INDEX_NAME, asBsonDoubles } from '@poc/shared';

/**
 * Pipeline returning the ids of the nearest products, best first.
 * Atlas uses $vectorSearch (numCandidates). DocumentDB uses $search.vectorSearch (efSearch), whose cosine
 * similarity must be named in the query as well as in the index.
 * @param {'mongodb' | 'documentdb'} target
 * @param {number[]} vector Query vector.
 * @param {{ limit: number, candidates: number }} options Results wanted, and numCandidates / efSearch.
 * @returns {object[]} Aggregation pipeline.
 */
export function nearestIdsPipeline(target, vector, { limit, candidates }) {
  if (target === 'mongodb') {
    return [
      {
        $vectorSearch: {
          index: VECTOR_INDEX_NAME,
          path: 'embedding',
          queryVector: asBsonDoubles(vector),
          numCandidates: Math.max(candidates, limit),
          limit,
        },
      },
      { $project: { _id: 1 } },
    ];
  }
  return [
    {
      $search: {
        vectorSearch: {
          vector: asBsonDoubles(vector),
          path: 'embedding',
          similarity: 'cosine',
          k: limit,
          efSearch: candidates,
        },
      },
    },
    { $project: { _id: 1 } },
  ];
}

/**
 * Run a vector query and return the ids of the nearest products.
 * @param {{ aggregate: (pipeline: object[]) => { toArray: () => Promise<{ _id: unknown }[]> } }} collection
 * @param {'mongodb' | 'documentdb'} target
 * @param {number[]} vector
 * @param {{ limit: number, candidates: number }} options
 * @returns {Promise<string[]>} Product ids, best first.
 * @throws {Error} When the database rejects the query (for example the index is not ready).
 */
export async function nearestIds(collection, target, vector, options) {
  const docs = await collection.aggregate(nearestIdsPipeline(target, vector, options)).toArray();
  return docs.map((d) => String(d._id));
}
