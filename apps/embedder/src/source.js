// @ts-check
// Chooses which products need embeddings, from the neutral NDJSON cache or from a database.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { MongoClient } from 'mongodb';
import { isEmbeddable, buildEmbeddingText, computeEmbeddingHash } from '@poc/shared';

/**
 * @typedef {object} Selection
 * @property {number} scanned Products examined.
 * @property {number} eligible Products inside the embedding subset (rating and review floors).
 * @property {{ id: string, hash: string }[]} wanted Products whose vectors must be written to the databases.
 * @property {{ id: string, text: string, hash: string }[]} todo Wanted products with no usable cached vector.
 * @property {number} cacheHits Wanted products whose cached vector matches their current hash.
 */

/**
 * @typedef {object} SelectionRule
 * @property {number} minRating
 * @property {number} minReviews
 * @property {string} model
 * @property {number} dimension
 */

/**
 * Split wanted products into cache hits and work to do.
 * @param {Iterable<import('@poc/shared').EmbeddableProduct>} products Already filtered to the subset.
 * @param {{ model: string, dimension: number }} meta
 * @param {import('./cache.js').CacheIndex} cacheIndex
 * @returns {Pick<Selection, 'wanted' | 'todo' | 'cacheHits'>}
 */
export function partitionByCache(products, { model, dimension }, cacheIndex) {
  /** @type {Selection['wanted']} */
  const wanted = [];
  /** @type {Selection['todo']} */
  const todo = [];
  let cacheHits = 0;
  for (const product of products) {
    const text = buildEmbeddingText(product);
    const hash = computeEmbeddingHash(model, dimension, text);
    wanted.push({ id: product._id, hash });
    if (cacheIndex.latest.get(product._id)?.hash === hash) cacheHits++;
    else todo.push({ id: product._id, text, hash });
  }
  return { wanted, todo, cacheHits };
}

/**
 * Select the subset from products.ndjson. Streams the file, so memory holds only the subset's text and hashes.
 * @param {object} args
 * @param {string} args.productsPath data/cache/products.ndjson
 * @param {SelectionRule} args.rule
 * @param {import('./cache.js').CacheIndex} args.cacheIndex
 * @param {(scanned: number) => void} [args.onProgress]
 * @param {boolean} [args.countOnly] Only count the subset; build no texts, hashes or work lists (for --indexes-only).
 * @returns {Promise<Selection>}
 * @throws {Error} When the file is missing or a line is not valid JSON.
 */
export async function selectFromNdjson({
  productsPath,
  rule,
  cacheIndex,
  onProgress,
  countOnly = false,
}) {
  const rl = createInterface({ input: createReadStream(productsPath), crlfDelay: Infinity });
  /** @type {import('@poc/shared').EmbeddableProduct[]} */
  const eligibleProducts = [];
  let scanned = 0;
  let eligibleCount = 0;
  for await (const line of rl) {
    if (line === '') continue;
    scanned++;
    if (onProgress && scanned % 100_000 === 0) onProgress(scanned);
    // Cheap pre-check before the full parse would need the raw rating; parsing 2M small lines is fast enough.
    const product = JSON.parse(line);
    if (isEmbeddable(product, rule)) {
      if (countOnly) {
        eligibleCount++;
        continue;
      }
      eligibleProducts.push({
        _id: product._id,
        name: product.name,
        description: product.description,
        brand: product.brand,
        category: product.category,
        subCategory: product.subCategory,
        attributes: product.attributes,
      });
    }
  }
  if (countOnly) return { scanned, eligible: eligibleCount, wanted: [], todo: [], cacheHits: 0 };
  return {
    scanned,
    eligible: eligibleProducts.length,
    ...partitionByCache(eligibleProducts, rule, cacheIndex),
  };
}

/**
 * MongoDB filter for the subset.
 * @param {{ minRating: number, minReviews: number }} rule
 * @returns {Record<string, unknown>}
 */
export function eligibleFilter({ minRating, minReviews }) {
  return { rating: { $gte: minRating }, 'attributes.reviews': { $gte: minReviews } };
}

/**
 * Select products from a database: in the subset, and either flagged `embeddingStale` or without an embedding.
 * @param {object} args
 * @param {import('@poc/shared').TargetSettings} args.settings Database to read.
 * @param {SelectionRule} args.rule
 * @param {import('./cache.js').CacheIndex} args.cacheIndex
 * @param {boolean} [args.countOnly] Only count the subset (for --indexes-only).
 * @returns {Promise<Selection>}
 * @throws {Error} When the database cannot be reached.
 */
export async function selectFromDatabase({ settings, rule, cacheIndex, countOnly = false }) {
  const client = new MongoClient(settings.uri, settings.clientOptions);
  try {
    await client.connect();
    const products = client.db(settings.dbName).collection('products');
    const subset = eligibleFilter(rule);
    const eligible = await products.countDocuments(subset);
    if (countOnly) return { scanned: 0, eligible, wanted: [], todo: [], cacheHits: 0 };
    const cursor = products.find(
      { ...subset, $or: [{ embeddingStale: true }, { embedding: { $exists: false } }] },
      {
        projection: {
          name: 1,
          description: 1,
          brand: 1,
          category: 1,
          subCategory: 1,
          attributes: 1,
        },
        batchSize: 2000,
      },
    );
    /** @type {import('@poc/shared').EmbeddableProduct[]} */
    const found = [];
    for await (const doc of cursor) found.push(/** @type {any} */ (doc));
    return { scanned: found.length, eligible, ...partitionByCache(found, rule, cacheIndex) };
  } finally {
    await client.close();
  }
}
