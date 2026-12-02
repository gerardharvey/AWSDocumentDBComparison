# @poc/loader

Console app that loads `data/product_data.csv` into MongoDB Atlas and Amazon DocumentDB with bulk operations and worker threads, and reports how long each database took.

## Usage

```bash
npm run load -- --target both --drop --yes
```

| Option                               | Meaning                                                                                                                 |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `--target both\|mongodb\|documentdb` | Which database(s) to load. Default `both`.                                                                              |
| `--batch-size <n>`                   | Documents per `insertMany` (`LOAD_BATCH_SIZE`, default 1000).                                                           |
| `--workers <n>`                      | Worker threads per target, each with its own `MongoClient` (`LOAD_WORKERS`, default 4).                                 |
| `--concurrency <n>`                  | Batches in flight per worker (`LOAD_CONCURRENCY`, default 4).                                                           |
| `--drop`                             | Drop `products` and `categories` first. Asks you to type `drop` unless `--yes` is given.                                |
| `--yes`                              | Skip the confirmation prompt. Required with `--drop` when there is no terminal.                                         |
| `--parallel-targets`                 | Load both targets at the same time. By default they run one after the other so they do not share client CPU or network. |
| `--skip-prepare`                     | Reuse `data/cache` from an earlier run instead of converting the CSV again.                                             |

**Always put `--` after the script name** (`npm run load -- --target documentdb`). Without it npm keeps the flag for itself and the app receives nothing, so it would run on its defaults (both databases). The app detects this and refuses to run.

Connection details come from `.env` (see `.env.example`). Flags override the matching `.env` values.

## What it does

1. **Check** each target: connect, ping, record the server version.
2. **Prepare** (timed separately, not part of ingest time): stream the CSV through `csv-parse`, the mapper and the validator in `@poc/shared`. Valid products go to `data/cache/products.ndjson` (the neutral source for the embedder), rejected rows to `reports/loader-rejects-<timestamp>.ndjson`, and the counts and category list to `data/cache/products.meta.json`. The real file takes about 20 seconds. A malformed CSV record stops the load with the parser's message rather than being skipped, because `csv-parse` 5 cannot report skipped records.
3. **Ingest**, per target. Batch _n_ of `--batch-size` lines goes to worker _n_ mod `--workers`, so workers split the file without coordinating. Each batch is one `insertMany(batch, { ordered: false, writeConcern: { w: "majority" } })`, retried up to 3 times with exponential backoff and jitter on transient errors. On a retry, duplicate-key errors mean the document is already there and are not failures; on a first attempt they are failures. Every worker connects and warms its pool first. The timer starts just before the workers are told to go and stops when the last acknowledgement arrives.
4. **After the timer stops:** count documents and compare with the expected number, upsert the `categories`, then build the secondary indexes on `products` (timed separately). The text and vector indexes belong to the embedder.
5. **Report:** `reports/loader-<target>-<timestamp>.md` and `.json`, with one column per target and a ratio column, plus the settings, sizing note and parity deviations. Reports are refused if they would contain a connection string with credentials.

Without `--drop`, a non-empty `products` collection is refused, so a reload always starts from a known state.

The exit code is 0 only when nothing failed and every count matches; 1 on a load problem; 2 on bad usage.

## Where to run it

Run it from the `api` runner host in the same VPC as DocumentDB, not through the laptop SSM tunnel. See `infra/README.md`.

## Metrics per target

Documents expected, inserted and failed; wall time; documents per second; BSON MiB per second (`BSON.calculateObjectSize`); batch latency p50, p95, p99 and max; retries; documents already present on retry; index build time; and the worker, concurrency and batch-size settings.

## Tests

```bash
node --test apps/loader/test/*.test.js                      # unit tests, no database
RUN_LIVE_TESTS=1 TEST_MONGODB_URI=mongodb://127.0.0.1:27017 \
  node --test apps/loader/test/load-target.live.test.js     # real workers against a throwaway database
```

The live test creates a database named `loader_test_<random>` and drops it afterwards.
