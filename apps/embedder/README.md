# @poc/embedder

Console app that creates Voyage AI `voyage-4` embeddings once and writes identical vectors to MongoDB Atlas and Amazon DocumentDB, then builds the text and vector indexes and checks the result. It times each stage separately, so Voyage generation is never credited to either database.

## Usage

```bash
npm run embed -- --target both
```

| Option                                                                     | Meaning                                                                                                                                                                            |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--target both\|mongodb\|documentdb`                                       | Which database(s) to write to. Default `both`.                                                                                                                                     |
| `--source cache\|mongodb\|documentdb`                                      | Where to read products from. `cache` (default) is `data/cache/products.ndjson`. A database source only includes products where `embeddingStale` is true or `embedding` is missing. |
| `--refresh-stale`                                                          | Re-embed products flagged `embeddingStale`; shorthand for `--source mongodb` (or the single `--target`).                                                                           |
| `--skip-generate`                                                          | Never call Voyage. Writes what the cache holds and fails if any product has no cached vector. Reuses `queries.json` if it still match es `queries.txt`.                            |
| `--indexes-only`                                                           | Skip generation and writing; build the indexes and verify.                                                                                                                         |
| `--min-rating <n>`, `--min-reviews <n>`                                    | The embedding subset (`EMBED_MIN_RATING` 3, `EMBED_MIN_REVIEWS` 50).                                                                                                               |
| `--batch-size <n>`, `--concurrency <n>`                                    | Voyage inputs per request (`VOYAGE_BATCH_SIZE`) and requests in flight (`VOYAGE_CONCURRENCY`).                                                                                     |
| `--write-batch-size <n>`, `--write-workers <n>`, `--write-concurrency <n>` | Products per `bulkWrite`, worker threads per target, `bulkWrite`s in flight per worker (`EMBED_WRITE_*`).                                                                          |

**Always put `--` after the script name** (`npm run embed -- --target documentdb`). Without it npm keeps the flag for itself and the app receives nothing, so it would run on its defaults (both databases). The app detects this and refuses to run.

Settings come from `.env` (see `.env.example`); flags override them.

## Prerequisites

1. The loader has run, so `data/cache/products.ndjson` and `data/cache/products.meta.json` exist and both databases hold the products.
2. `VOYAGE_API_KEY` and `VOYAGE_BASE_URL` are set. An Atlas model API key uses `https://ai.mongodb.com/v1` (or the regional host its scope names); a Voyage platform key uses `https://api.voyageai.com/v1`.
3. Run it on the same host as the loader, in the same VPC as DocumentDB, for the same reason: the write and index times are only comparable from there. Do not run it through the laptop SSM tunnel.

## What it does

1. **Check** each target: connect and record the server version.
2. **Select** the subset (rating >= `EMBED_MIN_RATING` and reviews >= `EMBED_MIN_REVIEWS`, which is 538,370 of 2,222,724 products by default). Build each product's text and hash (`docs/data-mapping.md`) and split the subset into cache hits and work to do.
3. **Generate** (Voyage only): embed what is missing or whose hash changed, `VOYAGE_CONCURRENCY` requests at a time, retrying 429 and 5xx with backoff and honouring `Retry-After`. Each finished batch is appended to `data/cache/embeddings-voyage-4-1024.ndjson` as `{ id, hash, embedding }`, so an interrupted run resumes where it stopped. Progress prints every 2 seconds: processed, percent, products/s, tokens/s, ETA, retries.
4. **Write**, one target after the other: worker threads, each with its own client, read their share of the cache and send `bulkWrite` batches of `updateOne({ _id }, { $set: { embedding, embeddingModel, embeddingDim, embeddingHash, embeddingStale: false } })`. Both targets get the same cached numbers. The timer starts after the workers connect and stops at the last acknowledgement.
5. **Indexes**: create the text index `products_text` and the vector index `products_vector` and time each until it can be queried. On Atlas that means polling `listSearchIndexes` for `queryable`; on DocumentDB it means the build returns and a probe query succeeds. An index that already exists is not rebuilt and is flagged in the report.
6. **Benchmark inputs**: embed every line of `data/benchmark/queries.txt` with `input_type: "query"` into `data/benchmark/queries.json` (`[{ text, vector }]`), and export `data/benchmark/product-ids.json` (an even sample of up to 200,000 ids plus every category).
7. **Verify**: each target holds exactly the expected number of 1024-number embeddings; 200 random products have exactly equal vectors on both targets; 20 identical vector queries are run on both and their top-10 overlap is reported as information only.
8. **Report**: `reports/embedder-<target>-<timestamp>.md` and `.json`.

The exit code is 0 only when verification passes and no write failed or went missing; 1 otherwise; 2 on bad usage.

## Files

| File                                              | Purpose                                                                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data/cache/embeddings-voyage-4-1024.ndjson`      | Append-only vector cache (git-ignored). Roughly 15 KB per product as text. The newest complete line for a product wins; a cut-off last line is ignored. |
| `data/benchmark/queries.txt`                      | Shopper queries, one per line. Committed and editable.                                                                                                  |
| `data/benchmark/queries.json`, `product-ids.json` | Generated inputs for the load harness (git-ignored).                                                                                                    |

## Notes

- Vectors are stored as plain arrays of doubles on both targets (about 4.1 GiB per database for the default subset). See `docs/parity.md`.
- Atlas Search and Vector Search indexes need Atlas (or an Atlas CLI local deployment). The index stage cannot run against a plain `mongod`.

## Tests

```bash
node --test apps/embedder/test/*.test.js                 # unit tests, no database or network
RUN_LIVE_TESTS=1 TEST_MONGODB_URI=mongodb://127.0.0.1:27017 \
  node --test apps/embedder/test/write.live.test.js      # real workers against a throwaway database
```

The live test creates a database named `embedder_test_<random>` and drops it afterwards.

db.products.createIndex(
{ "embedding": "vector" },
{ "name": "products_vector",
"vectorOptions": {
"type": "hnsw",
"dimensions": 1024,
"similarity": "cosine",
"m": 16,
"efConstruction": 64
}
}
);

db.runCommand(
{ "createIndexes": "products",
"indexes": [{
key: { "embedding": "vector" },
vectorOptions: {
type: "hnsw",
dimensions: 1024,
similarity: "cosine",
m: 16,
efConstruction: 64
},
name: "products_vector"
}]
}
);
