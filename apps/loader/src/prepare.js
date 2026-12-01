// @ts-check
// Prepare step: stream the CSV through the mapper and validator into a neutral NDJSON cache.
// Timed separately from ingestion, and shared by both targets.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { parse } from 'csv-parse';
import { mapRow, validateProduct, startTimer } from '@poc/shared';

const REQUIRED_COLUMNS = [
  'asin',
  'title',
  'imgUrl',
  'productURL',
  'stars',
  'reviews',
  'price',
  'isBestSeller',
  'boughtInLastMonth',
  'categoryName',
];

/**
 * @typedef {{ _id: string, name: string, productCount: number }} Category
 */

/**
 * @typedef {object} PrepareResult
 * @property {number} rows Data rows read from the CSV.
 * @property {number} valid Products written to the cache.
 * @property {number} rejected Rows rejected.
 * @property {Record<string, number>} rejectReasons Rejected row count by reason.
 * @property {Category[]} categories Categories with product counts, sorted by slug.
 * @property {number} ms Time spent preparing, in milliseconds.
 */

/**
 * Write one line to a stream, waiting for the buffer to drain when it is full.
 * @param {import('node:stream').Writable} stream
 * @param {string} line
 * @returns {Promise<void>}
 */
async function writeLine(stream, line) {
  if (!stream.write(`${line}\n`)) await once(stream, 'drain');
}

/**
 * Close a writable stream and wait for it to flush.
 * @param {import('node:stream').Writable} stream
 * @returns {Promise<void>}
 */
function closeStream(stream) {
  return new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.end(resolve);
  });
}

/**
 * Convert the CSV to products.ndjson, write rejects to their own file, and build the category list.
 * @param {object} args
 * @param {string} args.csvPath Source CSV.
 * @param {string} args.cacheDir Directory for products.ndjson and products.meta.json (counts and categories).
 * @param {string} args.rejectsPath File for rejected rows (NDJSON); created even when empty.
 * @param {(rows: number) => void} [args.onProgress] Called every 100,000 rows.
 * @returns {Promise<PrepareResult & { productsPath: string }>} Counts and the cache path.
 * @throws {Error} When the CSV has a malformed record or lacks an expected column, or a file cannot be read or written.
 */
export async function prepareProducts({ csvPath, cacheDir, rejectsPath, onProgress }) {
  const timer = startTimer();
  await mkdir(cacheDir, { recursive: true });
  await mkdir(path.dirname(rejectsPath), { recursive: true });
  const productsPath = path.join(cacheDir, 'products.ndjson');
  const products = createWriteStream(productsPath);
  const rejects = createWriteStream(rejectsPath);

  /** @type {Map<string, Category>} */
  const categories = new Map();
  /** @type {Record<string, number>} */
  const rejectReasons = {};
  let rows = 0;
  let valid = 0;
  let rejected = 0;

  /** @param {string} reason @param {unknown} detail */
  const reject = (reason, detail) => {
    rejected++;
    rejectReasons[reason] = (rejectReasons[reason] ?? 0) + 1;
    rejects.write(`${JSON.stringify({ reason, detail })}\n`);
  };

  // A malformed record stops the load with the parser's message. csv-parse 5 cannot report skipped records,
  // so skipping them would drop rows silently.
  const parser = createReadStream(csvPath).pipe(parse({ columns: true }));

  let headerChecked = false;
  for await (const record of parser) {
    if (!headerChecked) {
      const missing = REQUIRED_COLUMNS.filter((c) => !(c in record));
      if (missing.length > 0)
        throw new Error(`CSV is missing expected columns: ${missing.join(', ')}`);
      headerChecked = true;
    }
    rows++;
    const product = mapRow(record);
    const problem = validateProduct(product);
    if (problem) {
      reject(problem, { asin: record.asin, price: record.price });
      continue;
    }
    await writeLine(products, JSON.stringify(product));
    valid++;
    const category = categories.get(product.categorySlug);
    if (category) category.productCount++;
    else
      categories.set(product.categorySlug, {
        _id: product.categorySlug,
        name: product.category,
        productCount: 1,
      });
    if (onProgress && rows % 100_000 === 0) onProgress(rows);
  }

  await closeStream(products);
  await closeStream(rejects);

  const sorted = [...categories.values()].sort((a, b) => a._id.localeCompare(b._id));
  const result = {
    rows,
    valid,
    rejected,
    rejectReasons,
    categories: sorted,
    ms: timer.elapsedMs(),
  };
  await writeFile(
    path.join(cacheDir, 'products.meta.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  return { ...result, productsPath };
}

/**
 * Load the result of an earlier prepare run, so a re-run can skip converting the CSV again.
 * @param {string} cacheDir Directory holding products.ndjson and products.meta.json.
 * @returns {Promise<PrepareResult & { productsPath: string }>} The saved counts and the cache path.
 * @throws {Error} When the cache files do not exist.
 */
export async function loadPreparedProducts(cacheDir) {
  const productsPath = path.join(cacheDir, 'products.ndjson');
  try {
    const meta = JSON.parse(await readFile(path.join(cacheDir, 'products.meta.json'), 'utf8'));
    await stat(productsPath);
    return { ...meta, productsPath };
  } catch (err) {
    const reason = /** @type {Error} */ (err).message;
    throw new Error(
      `No prepared cache in ${cacheDir}; run without --skip-prepare first (${reason})`,
    );
  }
}
