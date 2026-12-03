// @ts-check
// Creates the text and vector indexes on products and waits until each can be queried.
// Atlas builds search indexes asynchronously, so we poll; DocumentDB builds inside createIndexes, so we then probe a query.
import { MongoClient } from 'mongodb';
import {
  TEXT_INDEX_NAME,
  VECTOR_INDEX_NAME,
  atlasTextIndexDefinition,
  atlasVectorIndexDefinition,
  documentDbTextIndex,
  documentDbVectorIndexCommand,
  startTimer,
  sleep as defaultSleep,
} from '@poc/shared';
import { nearestIds } from './vector-query.js';

/**
 * @typedef {object} IndexOutcome
 * @property {string} name
 * @property {boolean} existed True when the index was already there, so ms is not a build time.
 * @property {boolean} queryable True when a query succeeded (Atlas: queryable flag; DocumentDB: probe query).
 * @property {number} ms Time from creation until queryable.
 */

/**
 * @typedef {object} IndexOptions
 * @property {number} dimension
 * @property {number} m HNSW m (DocumentDB).
 * @property {number} efConstruction HNSW efConstruction (DocumentDB).
 * @property {number} candidates numCandidates / efSearch used by the probe query.
 * @property {number} timeoutMs Give up waiting after this long.
 * @property {number} [pollMs] Atlas poll interval. Default 5,000.
 * @property {(ms: number) => Promise<void>} [sleep] Replaceable for tests.
 * @property {(message: string) => void} [onStatus]
 */

/**
 * Create one Atlas search index if it is missing, then poll until it is queryable.
 * @param {{ listSearchIndexes: (name: string) => { toArray: () => Promise<any[]> }, createSearchIndex: (d: object) => Promise<unknown> }} collection
 * @param {{ name: string, type: 'search' | 'vectorSearch', definition: object }} spec
 * @param {IndexOptions} options
 * @returns {Promise<IndexOutcome>}
 * @throws {Error} When the index build fails or does not become queryable before the timeout.
 */
export async function ensureAtlasSearchIndex(collection, spec, options) {
  const { timeoutMs, pollMs = 5000, sleep = defaultSleep, onStatus } = options;
  const timer = startTimer();
  const existed = (await collection.listSearchIndexes(spec.name).toArray()).length > 0;
  if (!existed) {
    onStatus?.(`creating Atlas ${spec.type} index ${spec.name}`);
    await collection.createSearchIndex(spec);
  } else {
    onStatus?.(`Atlas index ${spec.name} already exists`);
  }
  for (;;) {
    const [index] = await collection.listSearchIndexes(spec.name).toArray();
    if (index?.status === 'FAILED') {
      throw new Error(
        `Atlas index ${spec.name} failed to build: ${index.statusDetail ?? 'no detail'}`,
      );
    }
    if (index?.queryable) {
      return { name: spec.name, existed, queryable: true, ms: timer.elapsedMs() };
    }
    if (timer.elapsedMs() > timeoutMs) {
      throw new Error(
        `Atlas index ${spec.name} was not queryable after ${Math.round(timeoutMs / 60000)} minutes (status ${index?.status ?? 'missing'})`,
      );
    }
    onStatus?.(`waiting for ${spec.name}: ${index?.status ?? 'not listed yet'}`);
    await sleep(pollMs);
  }
}

/**
 * Create the Atlas text and vector indexes.
 * @param {import('mongodb').Collection} products
 * @param {IndexOptions} options
 * @returns {Promise<{ text: IndexOutcome, vector: IndexOutcome }>}
 * @throws {Error} When a build fails or times out.
 */
export async function ensureAtlasIndexes(products, options) {
  const collection = /** @type {any} */ (products);
  // Both builds run at the same time on Atlas; each is timed from its own creation call.
  const [text, vector] = await Promise.all([
    ensureAtlasSearchIndex(
      collection,
      { name: TEXT_INDEX_NAME, type: 'search', definition: atlasTextIndexDefinition() },
      options,
    ),
    ensureAtlasSearchIndex(
      collection,
      {
        name: VECTOR_INDEX_NAME,
        type: 'vectorSearch',
        definition: atlasVectorIndexDefinition(options.dimension),
      },
      options,
    ),
  ]);
  return { text, vector };
}

/**
 * Drop and recreate `products_vectors` from `products`, streaming in small batches so the Node.js
 * process never holds the full embedded set in memory. DocumentDB may not execute `$out` server-side,
 * so a plain `aggregate([…, {$out}]).toArray()` can materialise 500 k+ large documents in one go.
 * @param {import('mongodb').Db} db
 * @param {{ batchSize?: number, onStatus?: (msg: string) => void }} opts
 * @returns {Promise<number>} Number of documents copied.
 */
async function copyEmbeddedProducts(db, { batchSize = 500, onStatus } = {}) {
  const dest = db.collection('products_vectors');
  await dest.drop().catch(() => {
    // collection may not exist yet; that is fine
  });
  const cursor = db
    .collection('products')
    .find({ embedding: { $exists: true, $type: 'array' } }, { batchSize });
  let total = 0;
  /** @type {object[]} */
  let batch = [];
  for await (const doc of cursor) {
    batch.push(doc);
    if (batch.length >= batchSize) {
      await dest.insertMany(batch, { ordered: false });
      total += batch.length;
      batch = [];
      onStatus?.(`  copied ${total.toLocaleString()} documents to products_vectors…`);
    }
  }
  if (batch.length > 0) {
    await dest.insertMany(batch, { ordered: false });
    total += batch.length;
  }
  return total;
}

/**
 * Create the DocumentDB text and vector indexes, then run one query against each to show they answer.
 * The two builds run one after the other, because DocumentDB does not build HNSW indexes in parallel.
 * @param {import('mongodb').Db} db
 * @param {IndexOptions} options
 * @returns {Promise<{ text: IndexOutcome, vector: IndexOutcome }>}
 * @throws {Error} When a build or probe query fails.
 */
export async function ensureDocumentDbIndexes(db, options) {
  const products = db.collection('products');
  const names = new Set((await products.listIndexes().toArray()).map((i) => String(i.name)));
  const { onStatus } = options;

  const textTimer = startTimer();
  const textExisted = names.has(TEXT_INDEX_NAME);
  if (!textExisted) {
    onStatus?.(`creating DocumentDB text index ${TEXT_INDEX_NAME}`);
    const { key, options: indexOptions } = documentDbTextIndex();
    await products.createIndex(/** @type {any} */ (key), indexOptions);
  }
  const textHits = await products
    .find({ $text: { $search: 'speaker' } })
    .limit(1)
    .toArray();
  const text = {
    name: TEXT_INDEX_NAME,
    existed: textExisted,
    queryable: Array.isArray(textHits),
    ms: textTimer.elapsedMs(),
  };

  // Copy every product that has an embedding into products_vectors. Building the HNSW index on this
  // collection avoids "Invalid type for vector" errors caused by documents without an embedding field.
  // Stream in batches rather than $out so the driver never materialises the full set in Node memory.
  const vectorTimer = startTimer();
  onStatus?.('populating products_vectors from products with embeddings');
  await copyEmbeddedProducts(db, { batchSize: 500, onStatus });
  const productVectors = db.collection('products_vectors');
  const vectorNames = new Set(
    (await productVectors.listIndexes().toArray()).map((i) => String(i.name)),
  );
  const vectorExisted = vectorNames.has(VECTOR_INDEX_NAME);
  if (!vectorExisted) {
    onStatus?.(
      `creating DocumentDB HNSW vector index ${VECTOR_INDEX_NAME} (this can take a long time)`,
    );
    await db.command(
      documentDbVectorIndexCommand({
        collection: 'products_vectors',
        dimensions: options.dimension,
        m: options.m,
        efConstruction: options.efConstruction,
      }),
    );
  }
  const sample = await productVectors.findOne(
    { embedding: { $exists: true } },
    { projection: { embedding: 1 } },
  );
  const probe = sample
    ? await nearestIds(productVectors, 'documentdb', /** @type {number[]} */ (sample.embedding), {
        limit: 1,
        candidates: options.candidates,
      })
    : [];
  const vector = {
    name: VECTOR_INDEX_NAME,
    existed: vectorExisted,
    queryable: probe.length > 0,
    ms: vectorTimer.elapsedMs(),
  };
  return { text, vector };
}

/**
 * Build the indexes for one target and wait until they can be queried.
 * @param {import('@poc/shared').TargetSettings} settings
 * @param {IndexOptions} options
 * @returns {Promise<{ text: IndexOutcome, vector: IndexOutcome }>}
 * @throws {Error} When the target is unreachable or an index build fails.
 */
export async function ensureSearchIndexes(settings, options) {
  const client = new MongoClient(settings.uri, settings.clientOptions);
  try {
    await client.connect();
    const db = client.db(settings.dbName);
    return settings.name === 'mongodb'
      ? await ensureAtlasIndexes(db.collection('products'), options)
      : await ensureDocumentDbIndexes(db, options);
  } finally {
    await client.close();
  }
}
