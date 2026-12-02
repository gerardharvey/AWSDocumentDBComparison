// @ts-check
// Runs the data-layer contract suite against a live database in a throwaway database that is dropped afterwards.
// Usage: RUN_LIVE_TESTS=1 npm run test:contract -- --target mongodb|documentdb [--skip-search]
//   --skip-search  skip text and vector search tests and search-index creation (for a plain mongod without Atlas Search)
import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '@poc/config';
import { runContractSuite } from '@poc/data-layer-core/contract';

const { values } = parseArgs({
  options: { target: { type: 'string' }, 'skip-search': { type: 'boolean', default: false } },
  strict: true,
});
const target = values.target;
if (target !== 'mongodb' && target !== 'documentdb') {
  console.error(
    'Usage: RUN_LIVE_TESTS=1 npm run test:contract -- --target mongodb|documentdb [--skip-search]',
  );
  process.exit(2);
}
if (process.env.RUN_LIVE_TESTS !== '1') {
  console.error(
    'Refusing to touch a live database: set RUN_LIVE_TESTS=1 to run the contract suite.',
  );
  process.exit(2);
}

const config = loadConfig();
const baseDb = target === 'mongodb' ? config.MONGODB_DB : config.DOCUMENTDB_DB;
const dbName = `${baseDb}_test_${randomBytes(4).toString('hex')}`;
const skipSearch = Boolean(values['skip-search']);
console.log(
  `Contract suite on ${target}, throwaway database ${dbName}${skipSearch ? ' (search skipped)' : ''}`,
);

runContractSuite(
  target,
  async () => {
    const { createDataLayer } = await import(`@poc/data-layer-${target}`);
    const layer = createDataLayer(config, { dbName });
    return {
      layer,
      async insertRaw(collection, docs) {
        if (docs.length > 0) await layer.database.collection(collection).insertMany(docs);
      },
      async cleanup() {
        try {
          await layer.database.dropDatabase();
        } finally {
          await layer.close();
        }
      },
    };
  },
  // Atlas Search is eventually consistent with writes, so searches are retried for a while.
  { search: !skipSearch, vector: !skipSearch, eventuallyMs: target === 'mongodb' ? 90_000 : 0 },
);
