# @poc/data-layer-mongodb

MongoDB Atlas data layer. Extends `MongoApiDataLayer` from `@poc/data-layer-core`, which holds everything identical on both databases, and adds only:

- `textSearch`: Atlas Search `$search` on index `products_text`. One `must` clause holds a `compound` of `text` clauses over `name`, `brand`, `category` and `description`, boosted 10 / 5 / 3 / 1 (the weights DocumentDB uses), with an optional `equals` filter on `categorySlug`, then `$limit` and `$project` with `{ $meta: "searchScore" }`.
- `vectorSearch`: `$vectorSearch` on index `products_vector` with `numCandidates` (`VECTOR_CANDIDATES`), `limit` and a `categorySlug` pre-filter, projecting `{ $meta: "vectorSearchScore" }`.
- search-index creation inside `ensureIndexes`: `createSearchIndex` for both indexes if missing, then polls `listSearchIndexes` until `queryable`.

Projections list the public fields, so `embedding` can never be returned. Client options come from `getTargetSettings` in `@poc/shared`.

`createDataLayer(config, { dbName? })` builds the layer (not yet connected); the factory in core imports it when `DATA_LAYER=mongodb`.

## Test

```bash
node --test packages/data-layer-mongodb/test/*.test.js        # pipeline and factory unit tests, no database
RUN_LIVE_TESTS=1 npm run test:contract -- --target mongodb    # full contract suite on the live cluster, throwaway database
```

Add `--skip-search` to run against a plain `mongod` replica set (no Atlas Search); the order tests need a replica set for transactions.
