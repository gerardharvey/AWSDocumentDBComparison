// @ts-check
// Command-line parsing for the embedder. Flags override the matching .env settings.
import { parseArgs } from 'node:util';

export const USAGE = `Usage: npm run embed -- [options]

  --target <both|mongodb|documentdb>   Which database(s) to write to (default both)
  --source <cache|mongodb|documentdb>  Where to read products from (default cache: data/cache/products.ndjson).
                                       A database source only includes products that are stale or have no embedding.
  --refresh-stale                      Re-embed products flagged embeddingStale; same as --source <first target>
  --skip-generate                      Do not call Voyage AI; write what the cache already holds
  --fix-vector-types                   Repair stored vectors that have Int32 elements, using a server-side $merge
                                       aggregation (needs DocumentDB 8.0), then stop
  --fix-limit <n>                      With --fix-vector-types: repair at most n products, as a trial run
  --indexes-only                       Only build and wait for the text and vector indexes, then verify
  --min-rating <n>                     Embed products rated at least n (EMBED_MIN_RATING)
  --min-reviews <n>                    Embed products with at least n reviews (EMBED_MIN_REVIEWS)
  --batch-size <n>                     Inputs per Voyage request (VOYAGE_BATCH_SIZE)
  --concurrency <n>                    Voyage requests in flight (VOYAGE_CONCURRENCY)
  --write-batch-size <n>               Products per bulkWrite (EMBED_WRITE_BATCH_SIZE)
  --write-workers <n>                  Worker threads per target (EMBED_WRITE_WORKERS)
  --write-concurrency <n>              bulkWrites in flight per worker (EMBED_WRITE_CONCURRENCY)
  --help                               Show this help
`;

/**
 * @typedef {object} CliArgs
 * @property {'both' | 'mongodb' | 'documentdb'} target
 * @property {'cache' | 'mongodb' | 'documentdb'} source
 * @property {boolean} skipGenerate
 * @property {boolean} indexesOnly
 * @property {boolean} fixVectorTypes
 * @property {number | undefined} fixLimit
 * @property {Record<string, number>} overrides Config overrides keyed by environment name.
 * @property {boolean} help
 */

/**
 * Parse a flag value that must be a number in a range.
 * @param {string} flag Flag name, for error messages.
 * @param {string} value Raw value.
 * @param {{ min: number, max?: number, integer: boolean }} rule
 * @returns {number}
 * @throws {Error} When the value is out of range.
 */
function numberFlag(flag, value, { min, max = Infinity, integer }) {
  const n = Number(value);
  if (
    value.trim() === '' ||
    !Number.isFinite(n) ||
    (integer && !Number.isInteger(n)) ||
    n < min ||
    n > max
  ) {
    throw new Error(
      `--${flag} must be ${integer ? 'an integer' : 'a number'} from ${min}${max < Infinity ? ` to ${max}` : ''}, got "${value}"`,
    );
  }
  return n;
}

/**
 * Parse embedder arguments.
 * @param {string[]} argv Arguments after the script name.
 * @returns {CliArgs}
 * @throws {Error} On an unknown flag, a bad value or conflicting flags.
 */
export function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    strict: true,
    options: {
      target: { type: 'string' },
      source: { type: 'string' },
      'refresh-stale': { type: 'boolean', default: false },
      'skip-generate': { type: 'boolean', default: false },
      'indexes-only': { type: 'boolean', default: false },
      'fix-vector-types': { type: 'boolean', default: false },
      'fix-limit': { type: 'string' },
      'min-rating': { type: 'string' },
      'min-reviews': { type: 'string' },
      'batch-size': { type: 'string' },
      concurrency: { type: 'string' },
      'write-batch-size': { type: 'string' },
      'write-workers': { type: 'string' },
      'write-concurrency': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });

  const target = values.target ?? 'both';
  if (target !== 'both' && target !== 'mongodb' && target !== 'documentdb') {
    throw new Error(`--target must be both, mongodb or documentdb, got "${target}"`);
  }
  /** @type {'cache' | 'mongodb' | 'documentdb'} */
  let source = 'cache';
  const rawSource = values.source ?? 'cache';
  if (rawSource !== 'cache' && rawSource !== 'mongodb' && rawSource !== 'documentdb') {
    throw new Error(`--source must be cache, mongodb or documentdb, got "${rawSource}"`);
  }
  source = rawSource;
  // --refresh-stale only fills in the default; an explicit database source wins.
  if (values['refresh-stale'] && source === 'cache') {
    source = target === 'both' ? 'mongodb' : target;
  }
  if (
    values['fix-vector-types'] &&
    (values['skip-generate'] || values['indexes-only'] || values['refresh-stale'] || values.source)
  ) {
    throw new Error('--fix-vector-types runs on its own; do not combine it with other stage flags');
  }
  if (values['fix-limit'] !== undefined && !values['fix-vector-types']) {
    throw new Error('--fix-limit only applies with --fix-vector-types');
  }
  if (values['skip-generate'] && values['indexes-only']) {
    throw new Error(
      '--skip-generate and --indexes-only cannot be combined; --indexes-only already skips generation',
    );
  }

  /** @type {Record<string, number>} */
  const overrides = {};
  const pos = { min: 1, integer: true };
  if (values['min-rating'] !== undefined)
    overrides.EMBED_MIN_RATING = numberFlag('min-rating', values['min-rating'], {
      min: 0,
      max: 5,
      integer: false,
    });
  if (values['min-reviews'] !== undefined)
    overrides.EMBED_MIN_REVIEWS = numberFlag('min-reviews', values['min-reviews'], {
      min: 0,
      integer: true,
    });
  if (values['batch-size'] !== undefined)
    overrides.VOYAGE_BATCH_SIZE = numberFlag('batch-size', values['batch-size'], {
      min: 1,
      max: 1000,
      integer: true,
    });
  if (values.concurrency !== undefined)
    overrides.VOYAGE_CONCURRENCY = numberFlag('concurrency', values.concurrency, pos);
  if (values['write-batch-size'] !== undefined)
    overrides.EMBED_WRITE_BATCH_SIZE = numberFlag(
      'write-batch-size',
      values['write-batch-size'],
      pos,
    );
  if (values['write-workers'] !== undefined)
    overrides.EMBED_WRITE_WORKERS = numberFlag('write-workers', values['write-workers'], pos);
  if (values['write-concurrency'] !== undefined)
    overrides.EMBED_WRITE_CONCURRENCY = numberFlag(
      'write-concurrency',
      values['write-concurrency'],
      pos,
    );

  return {
    target,
    source,
    skipGenerate: Boolean(values['skip-generate']),
    indexesOnly: Boolean(values['indexes-only']),
    fixVectorTypes: Boolean(values['fix-vector-types']),
    fixLimit:
      values['fix-limit'] === undefined
        ? undefined
        : numberFlag('fix-limit', values['fix-limit'], pos),
    overrides,
    help: Boolean(values.help),
  };
}
