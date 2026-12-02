// @ts-check
// Finds out why DocumentDB rejects the vector index ("Invalid type for vector"). Run it on the runner host:
//   node scripts/diagnose-vector-index.js
// It (1) counts what the real `embedding` values look like, then (2) tries to build a vector index on a SCRATCH
// collection it creates and drops itself, using synthetic vectors and 20 real ones, across several variants of the
// createIndexes command. The `products` collection is only read, never changed.
// Which rows fail tells you whether the command or the data is at fault.
import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { loadConfig } from '@poc/config';
import { getTargetSettings, asBsonDoubles, createUi } from '@poc/shared';

const DIM = 1024;
const PROBE_DOCS = 20;

/**
 * Run an async check and return its result or the error text, so one unsupported operator does not stop the report.
 * @param {() => Promise<unknown>} fn
 * @returns {Promise<string>}
 */
async function attempt(fn) {
  try {
    return String(await fn());
  } catch (err) {
    const e = /** @type {any} */ (err);
    return `ERROR ${e.codeName ?? e.code ?? ''} ${String(e.message ?? e).slice(0, 160)}`.trim();
  }
}

/**
 * The createIndexes variants to try. The first is exactly what the embedder sends.
 * @returns {{ label: string, vectorOptions: Record<string, unknown> }[]}
 */
export function indexVariants() {
  return [
    {
      label: 'embedder command: hnsw cosine m16 ef64',
      vectorOptions: {
        type: 'hnsw',
        dimensions: DIM,
        similarity: 'cosine',
        m: 16,
        efConstruction: 64,
      },
    },
    {
      label: 'hnsw cosine, default m and efConstruction',
      vectorOptions: { type: 'hnsw', dimensions: DIM, similarity: 'cosine' },
    },
    {
      label: 'hnsw euclidean m16 ef64',
      vectorOptions: {
        type: 'hnsw',
        dimensions: DIM,
        similarity: 'euclidean',
        m: 16,
        efConstruction: 64,
      },
    },
    {
      label: 'hnsw dotProduct m16 ef64',
      vectorOptions: {
        type: 'hnsw',
        dimensions: DIM,
        similarity: 'dotProduct',
        m: 16,
        efConstruction: 64,
      },
    },
    {
      label: 'ivfflat cosine lists 10',
      vectorOptions: { type: 'ivfflat', dimensions: DIM, similarity: 'cosine', lists: 10 },
    },
  ];
}

/**
 * Query forms to try against an index: the classic `$search.vectorSearch` the data layer uses on DocumentDB 5.0 and 8.0,
 * and the `$vectorSearch` stage that exists from 8.0 (HNSW only).
 * @param {string} indexName
 * @param {{ type: string, similarity: string }} options
 * @param {number[]} vector
 * @returns {{ label: string, pipeline: object[] }[]}
 */
export function queryForms(indexName, { type, similarity }, vector) {
  const classic = {
    vector,
    path: 'embedding',
    similarity,
    k: 1,
    ...(type === 'hnsw' ? { efSearch: 150 } : { probes: 1 }),
  };
  return [
    {
      label: 'classic',
      pipeline: [{ $search: { vectorSearch: classic } }, { $project: { _id: 1 } }],
    },
    ...(type === 'hnsw'
      ? [
          {
            label: '$vectorSearch',
            pipeline: [
              {
                $vectorSearch: {
                  index: indexName,
                  path: 'embedding',
                  queryVector: vector,
                  numCandidates: 150,
                  limit: 1,
                },
              },
              { $project: { _id: 1 } },
            ],
          },
        ]
      : []),
  ];
}

/**
 * Try every variant on a scratch collection holding the given documents: build the index, then query it.
 * @param {import('mongodb').Db} db
 * @param {string} scratch Name of a scratch collection this function creates and drops.
 * @param {{ _id: unknown, embedding: unknown[] }[]} docs
 * @returns {Promise<{ build: string, classic: string, vectorSearch: string }[]>} One entry per variant, in order.
 */
async function tryVariants(db, scratch, docs) {
  await db
    .collection(scratch)
    .drop()
    .catch(() => {});
  await db.collection(scratch).insertMany(/** @type {any[]} */ (docs));
  const queryVector = asBsonDoubles(/** @type {number[]} */ (docs[0].embedding));
  const results = [];
  try {
    for (const [i, v] of indexVariants().entries()) {
      const name = `probe_${i}`;
      const build = await attempt(() =>
        db.command({
          createIndexes: scratch,
          indexes: [{ name, key: { embedding: 'vector' }, vectorOptions: v.vectorOptions }],
        }),
      );
      const result = {
        build: build.startsWith('ERROR') ? build : 'ok',
        classic: 'n/a',
        vectorSearch: 'n/a',
      };
      if (!build.startsWith('ERROR')) {
        for (const form of queryForms(
          name,
          /** @type {any} */ (v.vectorOptions),
          /** @type {any} */ (queryVector),
        )) {
          const outcome = await attempt(
            async () => (await db.collection(scratch).aggregate(form.pipeline).toArray()).length,
          );
          const text = outcome.startsWith('ERROR') ? outcome : `ok (${outcome} hit)`;
          if (form.label === 'classic') result.classic = text;
          else result.vectorSearch = text;
        }
        await attempt(() => db.command({ dropIndexes: scratch, index: name }));
      }
      results.push(result);
    }
  } finally {
    await db
      .collection(scratch)
      .drop()
      .catch(() => {});
  }
  return results;
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>} Exit code.
 */
export async function run(argv) {
  const ui = createUi();
  const config = loadConfig();
  const settings = getTargetSettings(config, argv.includes('--mongodb') ? 'mongodb' : 'documentdb');
  const client = new MongoClient(settings.uri, settings.clientOptions);
  try {
    await client.connect();
    const db = client.db(settings.dbName);
    const version = String((await db.admin().command({ buildInfo: 1 })).version);
    ui.info(`${settings.name} server ${version}, database ${settings.dbName}\n`);

    const products = db.collection('products');
    ui.info('1. What the stored vectors look like (read only)');
    const checks = /** @type {[string, Record<string, unknown>][]} */ ([
      ['products with an embedding field', { embedding: { $exists: true } }],
      ['  ... that is an array', { embedding: { $type: 'array' } }],
      ['  ... that is NOT an array', { embedding: { $exists: true, $not: { $type: 'array' } } }],
      [`  ... array of exactly ${DIM} elements`, { embedding: { $size: DIM } }],
      [
        '  ... with a non-double element',
        { embedding: { $elemMatch: { $not: { $type: 'double' } } } },
      ],
      [
        '  ... with a NaN, infinite or non-numeric element',
        { embedding: { $elemMatch: { $not: { $gt: -1e300, $lt: 1e300 } } } },
      ],
    ]);
    const rows = [];
    for (const [label, filter] of checks)
      rows.push([label, await attempt(() => products.countDocuments(/** @type {any} */ (filter)))]);
    ui.table(['Check', 'Count'], rows);

    ui.info(
      '\n2. Building a vector index on a scratch collection (created and dropped by this script)',
    );
    const scratch = `zz_vector_probe_${randomBytes(3).toString('hex')}`;
    const synthetic = Array.from({ length: PROBE_DOCS }, (_, i) => ({
      _id: `s${i}`,
      embedding: asBsonDoubles(Array.from({ length: DIM }, () => Math.random() - 0.5)),
    }));
    const real = (
      await products
        .find({ embedding: { $type: 'array' } }, { projection: { embedding: 1 } })
        .limit(PROBE_DOCS)
        .toArray()
    ).map((d) => ({ _id: d._id, embedding: asBsonDoubles(/** @type {number[]} */ (d.embedding)) }));
    const onSynthetic = await tryVariants(db, scratch, synthetic);
    const none = indexVariants().map(() => ({
      build: 'no real vectors',
      classic: '-',
      vectorSearch: '-',
    }));
    const onReal = real.length > 0 ? await tryVariants(db, scratch, real) : none;
    ui.info('Index build');
    ui.table(
      ['Command variant', `${PROBE_DOCS} synthetic doubles`, `${real.length} real vectors`],
      indexVariants().map((v, i) => [v.label, onSynthetic[i].build, onReal[i].build]),
    );
    ui.info(
      '\nQuery against the index just built (the step the embedder runs right after the build)',
    );
    ui.table(
      [
        'Command variant',
        'classic $search.vectorSearch (synthetic)',
        'classic (real)',
        '$vectorSearch (real)',
      ],
      indexVariants().map((v, i) => [
        v.label,
        onSynthetic[i].classic,
        onReal[i].classic,
        onReal[i].vectorSearch,
      ]),
    );

    ui.info('\n3. The real index on products');
    const specs = await attempt(async () =>
      JSON.stringify(
        (await products.listIndexes().toArray()).map((i) => ({
          name: i.name,
          vectorOptions: i.vectorOptions,
        })),
      ),
    );
    ui.info(`indexes: ${specs}`);
    const sample = await products.findOne(
      { embedding: { $type: 'array' } },
      { projection: { embedding: 1 } },
    );
    if (sample) {
      const vector = asBsonDoubles(/** @type {number[]} */ (sample.embedding));
      const forms = queryForms(
        'products_vector',
        { type: 'hnsw', similarity: 'cosine' },
        /** @type {any} */ (vector),
      );
      for (const form of forms) {
        const outcome = await attempt(
          async () => (await products.aggregate(form.pipeline).toArray()).length,
        );
        ui.info(
          `query on products (${form.label}): ${outcome.startsWith('ERROR') ? outcome : `ok (${outcome} hit)`}`,
        );
      }
    }

    ui.info('\nRead it like this:');
    ui.info(
      '- Build fails everywhere: the command or the server rejects the syntax, not your data.',
    );
    ui.info(
      '- Build works but a query fails ("Invalid type for vector"?): the failing step is the query, not the build.',
    );
    ui.info(
      '- Section 3 shows whether products_vector already exists and whether a query on the real collection works.',
    );
    return 0;
  } catch (err) {
    ui.error(/** @type {Error} */ (err).message);
    return 1;
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.exitCode = await run(process.argv.slice(2));
}
