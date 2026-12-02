# @poc/shared

Helpers shared by the loader, embedder, API and load harness.

## Public API

- `mapRow(csvRow)` maps one CSV row to the canonical product. Deterministic.
- `validateProduct(product)` returns a rejection reason or `null`.
- `reviveProduct(json)` restores `Date` fields after reading the NDJSON cache.
- `slugify(name)`, `syntheticStock(asin)`, `toMinorUnits(price)` are the building blocks.

- `isEmbeddable(product, { minRating, minReviews })`, `buildEmbeddingText(product)`, `computeEmbeddingHash(model, dimension, text)` define which products get vectors and what is embedded (see `docs/data-mapping.md`).
- `atlasTextIndexDefinition()`, `atlasVectorIndexDefinition(dim)`, `documentDbTextIndex()`, `documentDbVectorIndexCommand(...)` hold the text and vector index definitions, so the embedder and the data layers build the same ones.
- `forEachConcurrent(items, limit, fn)` and `sleep(ms)` are the concurrency pool and delay helper.
- `startWorker(url, workerData, onProgress)` wraps a worker thread that follows the ready / go / progress / done protocol.
- `getTargetSettings`, `startTimer`, `summarizeLatencies`, `createUi`, `buildReportMetadata`, `writeReport` and `markdownTable` are shared by every console app.

The CSV-to-product mapping is documented in `docs/data-mapping.md`.

## Test

`node --test packages/shared/test/*.test.js`
