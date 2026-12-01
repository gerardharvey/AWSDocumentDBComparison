// @ts-check
// Everything the loader does to one database: optional drop, timed ingest, count check, categories, indexes.
import { MongoClient } from 'mongodb';
import { PRODUCT_INDEXES, timeAsync } from '@poc/shared';
import { runIngest } from './ingest.js';

/**
 * @typedef {object} LoadOptions
 * @property {number} batchSize
 * @property {number} workers
 * @property {number} concurrency
 * @property {boolean} drop Drop products and categories first. The caller must already have confirmed this.
 * @property {(p: { inserted: number, failed: number, bytes: number, elapsedMs: number }) => void} [onProgress]
 */

/**
 * @typedef {object} TargetResult
 * @property {string} target
 * @property {string} serverVersion
 * @property {string} dbName
 * @property {boolean} dropped
 * @property {number} expected Valid products from the prepare step.
 * @property {number} countAfter Documents in products after the ingest.
 * @property {boolean} countMatch
 * @property {import('./ingest.js').IngestResult} ingest
 * @property {{ expected: number, written: number }} categories
 * @property {{ ms: number, names: string[] }} indexes
 */

/** MongoDB error code for "namespace not found", returned when dropping a missing collection. */
const NAMESPACE_NOT_FOUND = 26;

/**
 * Drop a collection, ignoring the case where it does not exist.
 * @param {import('mongodb').Db} db
 * @param {string} name
 * @returns {Promise<void>}
 */
async function dropIfExists(db, name) {
  try {
    await db.collection(name).drop();
  } catch (err) {
    if (/** @type {any} */ (err).code !== NAMESPACE_NOT_FOUND) throw err;
  }
}

/**
 * Report the server version of a target without loading anything.
 * @param {import('@poc/shared').TargetSettings} settings
 * @returns {Promise<string>} Server version string.
 * @throws {Error} When the target cannot be reached.
 */
export async function describeTarget(settings) {
  const client = new MongoClient(settings.uri, settings.clientOptions);
  try {
    await client.connect();
    const info = await client.db(settings.dbName).admin().command({ buildInfo: 1 });
    return String(info.version);
  } finally {
    await client.close();
  }
}

/**
 * Load the prepared products into one target.
 * @param {object} args
 * @param {import('@poc/shared').TargetSettings} args.settings Connection settings.
 * @param {import('./prepare.js').PrepareResult & { productsPath: string }} args.prepared Output of the prepare step.
 * @param {LoadOptions} args.options Load settings.
 * @returns {Promise<TargetResult>} Metrics for the report.
 * @throws {Error} When products already exist and drop is off, or the target cannot be reached.
 */
export async function loadTarget({ settings, prepared, options }) {
  const client = new MongoClient(settings.uri, settings.clientOptions);
  try {
    await client.connect();
    const db = client.db(settings.dbName);
    const info = await db.admin().command({ buildInfo: 1 });

    if (options.drop) {
      await dropIfExists(db, 'products');
      await dropIfExists(db, 'categories');
    } else if ((await db.collection('products').countDocuments({}, { limit: 1 })) > 0) {
      throw new Error(
        `${settings.name}: products is not empty; re-run with --drop to reload from scratch`,
      );
    }

    const ingest = await runIngest({
      settings,
      ndjsonPath: prepared.productsPath,
      batchSize: options.batchSize,
      workers: options.workers,
      concurrency: options.concurrency,
      onProgress: options.onProgress,
    });

    const countAfter = await db.collection('products').countDocuments();

    // Replace-by-id keeps this idempotent if categories were not dropped.
    await db.collection('categories').bulkWrite(
      prepared.categories.map((c) => ({
        replaceOne: {
          filter: { _id: /** @type {any} */ (c._id) },
          replacement: { name: c.name, productCount: c.productCount },
          upsert: true,
        },
      })),
      { ordered: false },
    );

    const { ms } = await timeAsync(() =>
      db
        .collection('products')
        .createIndexes(PRODUCT_INDEXES.map((i) => ({ key: i.key, name: i.name }))),
    );
    const names = (await db.collection('products').listIndexes().toArray()).map((i) =>
      String(i.name),
    );

    return {
      target: settings.name,
      serverVersion: String(info.version),
      dbName: settings.dbName,
      dropped: options.drop,
      expected: prepared.valid,
      countAfter,
      countMatch: countAfter === prepared.valid,
      ingest,
      categories: { expected: prepared.categories.length, written: prepared.categories.length },
      indexes: { ms, names },
    };
  } finally {
    await client.close();
  }
}
