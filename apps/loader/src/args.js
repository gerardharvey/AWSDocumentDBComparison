// @ts-check
// Command-line parsing for the loader. Flags override the matching .env settings.
import { parseArgs } from 'node:util';

export const USAGE = `Usage: npm run load -- [options]

  --target <both|mongodb|documentdb>   Which database(s) to load (default both)
  --batch-size <n>                     Documents per insertMany (LOAD_BATCH_SIZE)
  --workers <n>                        Worker threads per target (LOAD_WORKERS)
  --concurrency <n>                    Batches in flight per worker (LOAD_CONCURRENCY)
  --drop                               Drop products and categories first (asks for confirmation)
  --yes                                Skip the drop confirmation prompt
  --parallel-targets                   Load both targets at the same time (default: one after the other)
  --skip-prepare                       Reuse data/cache from an earlier run instead of converting the CSV again
  --help                               Show this help
`;

/**
 * @typedef {object} CliArgs
 * @property {'both' | 'mongodb' | 'documentdb'} target
 * @property {Record<string, number>} overrides Config overrides keyed by environment name.
 * @property {boolean} drop
 * @property {boolean} yes
 * @property {boolean} parallelTargets
 * @property {boolean} skipPrepare
 * @property {boolean} help
 */

/**
 * Parse a flag value that must be a positive integer.
 * @param {string} flag Flag name, for error messages.
 * @param {string} value Raw value.
 * @returns {number}
 * @throws {Error} When the value is not a positive integer.
 */
function positiveInt(flag, value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1)
    throw new Error(`--${flag} must be a positive integer, got "${value}"`);
  return n;
}

/**
 * Parse loader arguments.
 * @param {string[]} argv Arguments after the script name.
 * @returns {CliArgs} Parsed options.
 * @throws {Error} On an unknown flag, a bad value, or an unknown target.
 */
export function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    strict: true,
    options: {
      target: { type: 'string' },
      'batch-size': { type: 'string' },
      workers: { type: 'string' },
      concurrency: { type: 'string' },
      drop: { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      'parallel-targets': { type: 'boolean', default: false },
      'skip-prepare': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  const target = values.target ?? 'both';
  if (target !== 'both' && target !== 'mongodb' && target !== 'documentdb') {
    throw new Error(`--target must be both, mongodb or documentdb, got "${target}"`);
  }

  /** @type {Record<string, number>} */
  const overrides = {};
  if (values['batch-size'] !== undefined)
    overrides.LOAD_BATCH_SIZE = positiveInt('batch-size', values['batch-size']);
  if (values.workers !== undefined) overrides.LOAD_WORKERS = positiveInt('workers', values.workers);
  if (values.concurrency !== undefined)
    overrides.LOAD_CONCURRENCY = positiveInt('concurrency', values.concurrency);

  return {
    target,
    overrides,
    drop: Boolean(values.drop),
    yes: Boolean(values.yes),
    parallelTargets: Boolean(values['parallel-targets']),
    skipPrepare: Boolean(values['skip-prepare']),
    help: Boolean(values.help),
  };
}
