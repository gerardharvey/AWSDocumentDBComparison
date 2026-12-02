// @ts-check
// Benchmark inputs for the load harness: embedded shopper queries and a sample of product ids and categories.
import { createReadStream } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import path from 'node:path';

/** Upper bound on ids exported for the harness, so its memory use stays small. */
export const MAX_BENCHMARK_IDS = 200_000;

const ID_PREFIX = /^\{"_id":("(?:[^"\\]|\\.)*")/;

/**
 * Parse queries.txt: one query per line, blank lines and lines starting with # ignored, duplicates removed.
 * @param {string} text File content.
 * @returns {string[]} Query texts in file order.
 */
export function parseQueryLines(text) {
  const seen = new Set();
  /** @type {string[]} */
  const queries = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || seen.has(line)) continue;
    seen.add(line);
    queries.push(line);
  }
  return queries;
}

/**
 * @typedef {{ text: string, vector: number[] }} BenchmarkQuery
 */

/**
 * Embed every query with input_type "query" and write queries.json.
 * @param {object} args
 * @param {string} args.queriesTxt Path to queries.txt.
 * @param {string} args.queriesJson Path to write.
 * @param {{ embed: (texts: string[], inputType: 'document' | 'query') => Promise<import('@poc/voyage-client').EmbedResult> }} args.client
 * @param {number} args.batchSize Queries per request.
 * @returns {Promise<{ count: number, tokens: number, retries: number }>}
 * @throws {Error} When queries.txt is missing or empty, or Voyage fails.
 */
export async function buildBenchmarkQueries({ queriesTxt, queriesJson, client, batchSize }) {
  const texts = parseQueryLines(await readFile(queriesTxt, 'utf8'));
  if (texts.length === 0) throw new Error(`${queriesTxt} has no queries`);
  /** @type {BenchmarkQuery[]} */
  const queries = [];
  let tokens = 0;
  let retries = 0;
  for (let i = 0; i < texts.length; i += batchSize) {
    const slice = texts.slice(i, i + batchSize);
    const result = await client.embed(slice, 'query');
    tokens += result.totalTokens;
    retries += result.retries;
    slice.forEach((text, j) => queries.push({ text, vector: result.embeddings[j] }));
  }
  await mkdir(path.dirname(queriesJson), { recursive: true });
  await writeFile(queriesJson, JSON.stringify(queries));
  return { count: queries.length, tokens, retries };
}

/**
 * Read an existing queries.json and check it still matches queries.txt and the vector size.
 * @param {object} args
 * @param {string} args.queriesTxt
 * @param {string} args.queriesJson
 * @param {number} args.dimension
 * @returns {Promise<BenchmarkQuery[]>} The queries.
 * @throws {Error} When queries.json is missing, or differs from queries.txt, or has the wrong vector length.
 */
export async function loadExistingQueries({ queriesTxt, queriesJson, dimension }) {
  const texts = parseQueryLines(await readFile(queriesTxt, 'utf8'));
  /** @type {BenchmarkQuery[]} */
  let queries;
  try {
    queries = JSON.parse(await readFile(queriesJson, 'utf8'));
  } catch {
    throw new Error(
      `${queriesJson} does not exist; run the embedder with VOYAGE_API_KEY set to create it`,
    );
  }
  if (
    queries.length !== texts.length ||
    queries.some((q, i) => q.text !== texts[i] || q.vector.length !== dimension)
  ) {
    throw new Error(
      `${queriesJson} is out of date with ${queriesTxt}; run the embedder without --skip-generate`,
    );
  }
  return queries;
}

/**
 * Write product-ids.json: an evenly spaced sample of product ids (at most maxIds) and every category.
 * Ids are read from the first bytes of each line, so the 1 GB file is not fully parsed.
 * @param {object} args
 * @param {string} args.productsPath data/cache/products.ndjson
 * @param {{ _id: string, name: string, productCount: number }[]} args.categories From products.meta.json.
 * @param {string} args.outPath
 * @param {number} [args.maxIds]
 * @returns {Promise<{ total: number, exported: number }>}
 * @throws {Error} When products.ndjson cannot be read.
 */
export async function exportProductIds({
  productsPath,
  categories,
  outPath,
  maxIds = MAX_BENCHMARK_IDS,
}) {
  /** @type {string[]} */
  const all = [];
  const rl = createInterface({ input: createReadStream(productsPath), crlfDelay: Infinity });
  for await (const line of rl) {
    const match = ID_PREFIX.exec(line);
    if (match) all.push(JSON.parse(match[1]));
  }
  const stride = Math.max(1, Math.ceil(all.length / maxIds));
  const ids = all.filter((_, i) => i % stride === 0);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(
    outPath,
    JSON.stringify({
      total: all.length,
      ids,
      categories: categories.map((c) => ({
        slug: c._id,
        name: c.name,
        productCount: c.productCount,
      })),
    }),
  );
  return { total: all.length, exported: ids.length };
}
