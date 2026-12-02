// @ts-check
// The embedding cache: an append-only NDJSON file of { id, hash, embedding }. It is neutral (neither database
// owns it), lets an interrupted run resume, and is what both databases are written from, so they get identical vectors.
import { createReadStream } from 'node:fs';
import { appendFile, open, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';

/**
 * Every line starts with the id and hash, so they can be read without parsing the 8 KB vector.
 * JSON.stringify of { id, hash, embedding } always produces this prefix.
 */
const PREFIX = /^\{"id":("(?:[^"\\]|\\.)*"),"hash":"([0-9a-f]{64})","embedding":\[/;

/**
 * @typedef {object} CacheIndex
 * @property {Map<string, { hash: string, line: number }>} latest Newest complete entry per product id, with its line number.
 * @property {number} lines Lines in the file, complete or not.
 * @property {number} incomplete Lines skipped because they are cut off (for example by a crash mid-write).
 */

/**
 * Name of the cache file for a model and dimension.
 * @param {string} model
 * @param {number} dimension
 * @returns {string} For example embeddings-voyage-4-1024.ndjson.
 */
export function cacheFileName(model, dimension) {
  return `embeddings-${model}-${dimension}.ndjson`;
}

/**
 * Format one cache line.
 * @param {string} id
 * @param {string} hash
 * @param {number[]} embedding
 * @returns {string} A single line without the newline.
 */
export function formatCacheLine(id, hash, embedding) {
  return JSON.stringify({ id, hash, embedding });
}

/**
 * Copy a string so it does not point into a larger one. V8 makes a substring of a long string a "sliced string"
 * that keeps the whole parent alive: without this, remembering a 64-character hash from each 15 KB cache line
 * keeps every line in memory and a 538,000-product cache needs about 8 GB.
 * @param {string} text
 * @returns {string} An independent copy.
 */
export function detachString(text) {
  return Buffer.from(text, 'utf8').toString('utf8');
}

/**
 * Read the id and hash from a cache line without parsing the vector.
 * @param {string} line
 * @returns {{ id: string, hash: string } | null} Null when the line is not a complete cache entry.
 */
export function readCacheKey(line) {
  const match = PREFIX.exec(line);
  if (!match || !line.endsWith(']}')) return null;
  return { id: detachString(JSON.parse(match[1])), hash: detachString(match[2]) };
}

/**
 * Scan the cache file and remember the newest complete entry for each product.
 * @param {string} filePath Path to the cache file. A missing file is an empty cache.
 * @returns {Promise<CacheIndex>}
 * @throws {Error} When the file exists but cannot be read.
 */
export async function loadCacheIndex(filePath) {
  /** @type {CacheIndex} */
  const index = { latest: new Map(), lines: 0, incomplete: 0 };
  try {
    await stat(filePath);
  } catch {
    return index;
  }
  const rl = createInterface({ input: createReadStream(filePath), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line === '') continue;
    const key = readCacheKey(line);
    if (key) index.latest.set(key.id, { hash: key.hash, line: index.lines });
    else index.incomplete++;
    index.lines++;
  }
  return index;
}

/**
 * Make sure the file ends with a newline, so appending after a crash does not glue two lines together.
 * @param {string} filePath
 * @returns {Promise<void>}
 */
async function ensureTrailingNewline(filePath) {
  let size;
  try {
    size = (await stat(filePath)).size;
  } catch {
    return;
  }
  if (size === 0) return;
  const handle = await open(filePath, 'r');
  try {
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    if (last[0] !== 0x0a) await appendFile(filePath, '\n');
  } finally {
    await handle.close();
  }
}

/**
 * Open the cache for appending.
 * @param {string} filePath
 * @returns {Promise<{ append: (entries: { id: string, hash: string, embedding: number[] }[]) => Promise<void>, close: () => Promise<void> }>}
 * @throws {Error} When the file cannot be opened for writing.
 */
export async function openCacheAppender(filePath) {
  await ensureTrailingNewline(filePath);
  const stream = createWriteStream(filePath, { flags: 'a' });
  await once(stream, 'open');
  return {
    /**
     * Append a finished batch. One write per batch, so a crash loses at most the batch in progress.
     * @param {{ id: string, hash: string, embedding: number[] }[]} entries
     * @returns {Promise<void>}
     */
    async append(entries) {
      const text = `${entries.map((e) => formatCacheLine(e.id, e.hash, e.embedding)).join('\n')}\n`;
      if (!stream.write(text)) await once(stream, 'drain');
    },
    /** @returns {Promise<void>} */
    close() {
      return new Promise((resolve, reject) => {
        stream.once('error', reject);
        stream.end(resolve);
      });
    },
  };
}

/**
 * Mark which cache lines to write: the newest entry for each wanted product, if its hash still matches.
 * @param {CacheIndex} index
 * @param {{ id: string, hash: string }[]} wanted Products that must be written, with their current hash.
 * @returns {{ keep: Uint8Array, count: number, missing: string[] }} Bitmap by line number, how many lines it marks,
 *   and ids with no usable cache entry (up to 20).
 */
export function planCacheWrite(index, wanted) {
  const keep = new Uint8Array(index.lines);
  let count = 0;
  /** @type {string[]} */
  const missing = [];
  let missingTotal = 0;
  for (const { id, hash } of wanted) {
    const entry = index.latest.get(id);
    if (entry && entry.hash === hash) {
      keep[entry.line] = 1;
      count++;
    } else {
      missingTotal++;
      if (missing.length < 20) missing.push(id);
    }
  }
  return { keep, count, missing: missingTotal > 0 ? missing : [] };
}
