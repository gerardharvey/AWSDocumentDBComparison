// @ts-check
// Live test: runs the real worker pipeline against a MongoDB-compatible server in a throwaway database.
// Skipped unless RUN_LIVE_TESTS=1 and TEST_MONGODB_URI are set, so `npm test` needs no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { getTargetSettings } from '@poc/shared';
import { prepareProducts } from '../src/prepare.js';
import { loadTarget } from '../src/load-target.js';

const uri = process.env.TEST_MONGODB_URI;
const live = process.env.RUN_LIVE_TESTS === '1' && Boolean(uri);

const HEADER =
  '"asin","title","imgUrl","productURL","stars","reviews","price","isBestSeller","boughtInLastMonth","categoryName"';

/** @param {number} n */
function makeCsv(n) {
  const categories = ['Toys', 'Garden & Patio', 'Hi-Fi Speakers'];
  const rows = Array.from({ length: n }, (_, i) =>
    [
      `T${String(i).padStart(5, '0')}`,
      `Product number ${i}`,
      'https://img/x.jpg',
      'https://p/x',
      '4.2',
      '75',
      (5 + (i % 50)).toFixed(2),
      'False',
      '0',
      categories[i % categories.length],
    ]
      .map((v) => `"${v}"`)
      .join(','),
  );
  return [HEADER, ...rows].join('\n');
}

test('live: loads, counts, indexes and refuses a non-empty reload', { skip: !live }, async () => {
  const dbName = `loader_test_${randomBytes(4).toString('hex')}`;
  const settings = getTargetSettings(
    {
      MONGODB_URI: String(uri),
      MONGODB_DB: dbName,
      DOCUMENTDB_URI: '',
      DOCUMENTDB_DB: dbName,
      DOCUMENTDB_TLS_CA_FILE: '',
      DB_MAX_POOL_SIZE: 10,
      DB_READ_PREFERENCE: 'primary',
      DB_WRITE_CONCERN: 'majority',
    },
    'mongodb',
  );
  const dir = await mkdtemp(path.join(os.tmpdir(), 'loader-live-'));
  await writeFile(path.join(dir, 'in.csv'), makeCsv(2500));
  const prepared = await prepareProducts({
    csvPath: path.join(dir, 'in.csv'),
    cacheDir: path.join(dir, 'cache'),
    rejectsPath: path.join(dir, 'rejects.ndjson'),
  });
  const options = { batchSize: 100, workers: 3, concurrency: 2, drop: true };

  const client = new MongoClient(String(uri));
  try {
    const result = await loadTarget({ settings, prepared, options });
    assert.equal(result.ingest.inserted, 2500);
    assert.equal(result.ingest.failed, 0);
    assert.equal(result.countAfter, 2500);
    assert.ok(result.countMatch);
    assert.equal(result.ingest.batches, 25);
    assert.ok(result.ingest.wallMs > 0 && result.ingest.docsPerSecond > 0);
    assert.ok(result.indexes.names.includes('brand_1'));

    const db = client.db(dbName);
    assert.equal(await db.collection('categories').countDocuments(), 3);
    const first = await db.collection('products').findOne({ _id: /** @type {any} */ ('T00000') });
    assert.ok(first?.createdAt instanceof Date);

    // Reloading with --drop gives the same result.
    const again = await loadTarget({ settings, prepared, options });
    assert.equal(again.countAfter, 2500);

    // Without --drop a non-empty collection is refused.
    await assert.rejects(
      loadTarget({ settings, prepared, options: { ...options, drop: false } }),
      /not empty/,
    );
  } finally {
    await client.db(dbName).dropDatabase();
    await client.close();
  }
});
