// @ts-check
// Checks the databases hold the same embeddings: counts and vector length per target, exact equality of a random
// sample across targets, and (as information only) how much the top-10 results of identical queries overlap.
import { MongoClient } from 'mongodb';
import { nearestIds } from './vector-query.js';

/**
 * @typedef {object} TargetVerification
 * @property {string} target
 * @property {number} expected Products that should have a vector.
 * @property {number} withEmbedding Products with an embedding field.
 * @property {number} correctLength Products whose embedding has exactly `dimension` numbers.
 * @property {boolean} ok withEmbedding and correctLength both equal expected.
 */

/**
 * @typedef {object} Verification
 * @property {TargetVerification[]} targets
 * @property {{ sampled: number, identical: number, different: string[] } | null} identicalVectors Null with one target.
 * @property {{ queries: number, k: number, meanOverlap: number, minOverlap: number } | null} topKOverlap Null with one target or no queries.
 * @property {boolean} ok Every target passed and every sampled vector is identical.
 */

/**
 * Whether two vectors hold exactly the same numbers.
 * @param {number[] | undefined} a
 * @param {number[] | undefined} b
 * @returns {boolean}
 */
export function vectorsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Number of ids two ranked lists share (order ignored).
 * @param {string[]} a
 * @param {string[]} b
 * @returns {number}
 */
export function overlapCount(a, b) {
  const other = new Set(b);
  return a.filter((id) => other.has(id)).length;
}

/**
 * Verify every target and compare them with each other.
 * @param {object} args
 * @param {import('@poc/shared').TargetSettings[]} args.targets
 * @param {number} args.expected Products that should have a vector.
 * @param {number} args.dimension
 * @param {number[][]} args.queryVectors Benchmark query vectors; the first `overlapQueries` are used.
 * @param {number} args.candidates numCandidates / efSearch for the overlap queries.
 * @param {number} [args.sampleSize] Random products compared across targets. Default 200.
 * @param {number} [args.overlapQueries] Default 20.
 * @param {number} [args.k] Default 10.
 * @param {(message: string) => void} [args.onStatus]
 * @returns {Promise<Verification>}
 * @throws {Error} When a target cannot be reached.
 */
export async function verifyTargets({
  targets,
  expected,
  dimension,
  queryVectors,
  candidates,
  sampleSize = 200,
  overlapQueries = 20,
  k = 10,
  onStatus,
}) {
  const clients = targets.map((t) => new MongoClient(t.uri, t.clientOptions));
  try {
    await Promise.all(clients.map((c) => c.connect()));
    const collections = clients.map((c, i) => c.db(targets[i].dbName).collection('products'));

    /** @type {TargetVerification[]} */
    const results = [];
    for (const [i, products] of collections.entries()) {
      onStatus?.(`counting embeddings on ${targets[i].name}`);
      const withEmbedding = await products.countDocuments({ embedding: { $exists: true } });
      const correctLength = await products.countDocuments({ embedding: { $size: dimension } });
      results.push({
        target: targets[i].name,
        expected,
        withEmbedding,
        correctLength,
        ok: withEmbedding === expected && correctLength === expected,
      });
    }

    /** @type {Verification['identicalVectors']} */
    let identicalVectors = null;
    /** @type {Verification['topKOverlap']} */
    let topKOverlap = null;
    if (collections.length === 2) {
      onStatus?.(`comparing ${sampleSize} random vectors across targets`);
      const sampled = await collections[0]
        .aggregate([
          { $match: { embedding: { $exists: true } } },
          { $sample: { size: sampleSize } },
          { $project: { _id: 1 } },
        ])
        .toArray();
      const ids = sampled.map((d) => d._id);
      const [a, b] = await Promise.all(
        collections.map((c) =>
          c.find({ _id: { $in: ids } }, { projection: { embedding: 1 } }).toArray(),
        ),
      );
      const byId = new Map(b.map((d) => [String(d._id), /** @type {number[]} */ (d.embedding)]));
      const different = a
        .filter(
          (d) => !vectorsEqual(/** @type {number[]} */ (d.embedding), byId.get(String(d._id))),
        )
        .map((d) => String(d._id));
      identicalVectors = {
        sampled: a.length,
        identical: a.length - different.length,
        different: different.slice(0, 10),
      };

      const vectors = queryVectors.slice(0, overlapQueries);
      if (vectors.length > 0) {
        onStatus?.(`running ${vectors.length} identical vector queries on both targets`);
        const overlaps = [];
        for (const vector of vectors) {
          const [ra, rb] = await Promise.all(
            collections.map((c, i) =>
              nearestIds(c, targets[i].name, vector, { limit: k, candidates }),
            ),
          );
          overlaps.push(overlapCount(ra, rb));
        }
        topKOverlap = {
          queries: overlaps.length,
          k,
          meanOverlap: overlaps.reduce((s, n) => s + n, 0) / overlaps.length,
          minOverlap: Math.min(...overlaps),
        };
      }
    }

    return {
      targets: results,
      identicalVectors,
      topKOverlap,
      ok:
        results.every((r) => r.ok) &&
        (identicalVectors === null || identicalVectors.identical === identicalVectors.sampled),
    };
  } finally {
    await Promise.allSettled(clients.map((c) => c.close()));
  }
}
