// @ts-check
// Repairs vectors that were stored with some elements as Int32. The MongoDB driver writes whole-number JavaScript
// numbers (0, 1, -1) as Int32, so earlier writes left mixed int/double arrays, which DocumentDB's vector index
// rejects ("Invalid type for vector"). DocumentDB has no pipeline-style updates, so the conversion runs on the server
// as one aggregation: $match the affected products, $map every element through $toDouble, and $merge the result back
// into the same collection by _id. $merge needs DocumentDB 8.0 (it is not supported on 5.0).
// Safe to repeat: a repaired product no longer matches.
import { MongoClient } from 'mongodb';
import { startTimer } from '@poc/shared';

/** Products with at least one Int32 element in `embedding`. */
export const INT_ELEMENT_FILTER = Object.freeze({ embedding: { $elemMatch: { $type: 'int' } } });

const MAX_PASSES = 3;

/**
 * The aggregation that converts affected products in place.
 * `whenNotMatched: 'discard'` means it can only update existing products, never insert a partial one.
 * @param {string} collection Name of the collection being repaired (the $merge target).
 * @param {number} [limit] Repair at most this many products (for a trial run).
 * @returns {object[]}
 */
export function buildFixPipeline(collection, limit) {
  return [
    { $match: INT_ELEMENT_FILTER },
    ...(limit ? [{ $limit: limit }] : []),
    { $project: { embedding: { $map: { input: '$embedding', in: { $toDouble: '$$this' } } } } },
    { $merge: { into: collection, on: '_id', whenMatched: 'merge', whenNotMatched: 'discard' } },
  ];
}

/**
 * @typedef {object} FixResult
 * @property {number} before Products with an Int32 element before the repair.
 * @property {number} after Products with an Int32 element after the repair (0 when it worked, unless a limit was set).
 * @property {number} fixed before minus after.
 * @property {number} passes Aggregations run.
 * @property {number} ms Time taken.
 */

/**
 * Convert every product whose embedding has an Int32 element so all elements are doubles.
 * The aggregation runs on the server; a pass is repeated (at most three times) only if some products still
 * match, which can happen when the matching set changes while it is being scanned.
 * @param {import('mongodb').Collection} products
 * @param {{ limit?: number }} [options] `limit` repairs at most that many products, in one pass.
 * @returns {Promise<FixResult>}
 * @throws {Error} When the database rejects the aggregation (for example `$merge` on DocumentDB 5.0).
 */
export async function fixVectorTypes(products, { limit } = {}) {
  const timer = startTimer();
  const count = () => products.countDocuments(/** @type {any} */ (INT_ELEMENT_FILTER));
  const before = await count();
  let remaining = before;
  let passes = 0;
  while (remaining > 0 && passes < (limit ? 1 : MAX_PASSES)) {
    passes++;
    // $merge produces no documents, but the cursor must be consumed for the aggregation to run.
    await products.aggregate(buildFixPipeline(products.collectionName, limit)).toArray();
    remaining = await count();
  }
  return { before, after: remaining, fixed: before - remaining, passes, ms: timer.elapsedMs() };
}

/**
 * Connect to a target and repair its vectors.
 * @param {import('@poc/shared').TargetSettings} settings
 * @param {{ limit?: number }} [options]
 * @returns {Promise<FixResult>}
 * @throws {Error} When the target cannot be reached, is DocumentDB older than 8.0, or rejects the aggregation.
 */
export async function fixVectorTypesOnTarget(settings, options) {
  const client = new MongoClient(settings.uri, settings.clientOptions);
  try {
    await client.connect();
    const db = client.db(settings.dbName);
    const version = String((await db.admin().command({ buildInfo: 1 })).version);
    if (settings.name === 'documentdb' && Number.parseInt(version, 10) < 8) {
      throw new Error(
        `DocumentDB ${version} does not support $merge (it needs 8.0). Upgrade the cluster, or rewrite the vectors with: npm run embed -- --target documentdb --skip-generate`,
      );
    }
    return await fixVectorTypes(db.collection('products'), options);
  } finally {
    await client.close();
  }
}
