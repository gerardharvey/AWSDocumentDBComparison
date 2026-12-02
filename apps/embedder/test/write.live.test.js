// @ts-check
// Live test: real worker threads write cached embeddings into a throwaway database, then verification counts them.
// Skipped unless RUN_LIVE_TESTS=1 and TEST_MONGODB_URI are set, so `npm test` needs no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { getTargetSettings } from '@poc/shared';
import { formatCacheLine, loadCacheIndex, planCacheWrite } from '../src/cache.js';
import { runWrite } from '../src/write.js';
import { verifyTargets } from '../src/verify.js';

const uri = process.env.TEST_MONGODB_URI;
const live = process.env.RUN_LIVE_TESTS === '1' && Boolean(uri);
const DIM = 8;
const HASH = 'd'.repeat(64);

test(
  'live: workers write exactly the planned vectors and verification counts them',
  { skip: !live },
  async () => {
    const dbName = `embedder_test_${randomBytes(4).toString('hex')}`;
    const settings = getTargetSettings(
      {
        MONGODB_URI: String(uri),
        MONGODB_DB: dbName,
        DOCUMENTDB_URI: '',
        DOCUMENTDB_DB: dbName,
        DOCUMENTDB_TLS_CA_FILE: '',
        DB_MAX_POOL_SIZE: 10,
        DB_READ_PREFERENCE: 'primary',
        DB_WRITE_CONCERN: '1',
      },
      'mongodb',
    );
    const dir = await mkdtemp(path.join(os.tmpdir(), 'embedder-live-'));
    const client = new MongoClient(settings.uri, settings.clientOptions);
    try {
      await client.connect();
      const products = client.db(dbName).collection('products');
      const total = 1203;
      await products.insertMany(
        Array.from({ length: total }, (_, i) => ({
          _id: /** @type {any} */ (`P${i}`),
          name: `p${i}`,
        })),
      );

      // Cache holds every product once, plus a superseded entry for P5 that must not be written.
      const vector = (/** @type {number} */ i) => Array.from({ length: DIM }, (_, d) => i + d / 7);
      const lines = [formatCacheLine('P5', HASH, vector(-1))];
      for (let i = 0; i < total; i++) lines.push(formatCacheLine(`P${i}`, HASH, vector(i)));
      const cachePath = path.join(dir, 'cache.ndjson');
      await writeFile(cachePath, `${lines.join('\n')}\n`);

      const index = await loadCacheIndex(cachePath);
      // Products with a missing id in the database are counted as "missing", not failures.
      const wanted = [
        ...Array.from({ length: total }, (_, i) => ({ id: `P${i}`, hash: HASH })),
        { id: 'GHOST', hash: HASH },
      ];
      index.latest.set('GHOST', { hash: HASH, line: index.lines });
      index.lines++;
      await writeFile(
        cachePath,
        `${lines.join('\n')}\n${formatCacheLine('GHOST', HASH, vector(0))}\n`,
      );
      const plan = planCacheWrite(index, wanted);
      assert.equal(plan.count, total + 1);

      const result = await runWrite({
        settings,
        cachePath,
        keep: plan.keep,
        count: plan.count,
        batchSize: 100,
        workers: 3,
        concurrency: 2,
        model: 'voyage-4',
        dimension: DIM,
      });
      assert.equal(result.written, total);
      assert.equal(result.missing, 1);
      assert.equal(result.failed, 0);

      const p5 = await products.findOne({ _id: /** @type {any} */ ('P5') });
      assert.deepEqual(p5?.embedding, vector(5), 'the newest cache entry wins');
      assert.equal(p5?.embeddingModel, 'voyage-4');
      assert.equal(p5?.embeddingDim, DIM);
      assert.equal(p5?.embeddingHash, HASH);
      assert.equal(p5?.embeddingStale, false);

      const v = await verifyTargets({
        targets: [settings],
        expected: total,
        dimension: DIM,
        queryVectors: [],
        candidates: 10,
      });
      assert.equal(v.ok, true);
      assert.equal(v.targets[0].withEmbedding, total);
      assert.equal(v.targets[0].correctLength, total);
    } finally {
      await client.db(dbName).dropDatabase();
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
