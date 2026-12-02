# @poc/data-layer-documentdb

Amazon DocumentDB 8.0 (instance-based; also works on 5.0) data layer. Extends `MongoApiDataLayer` from `@poc/data-layer-core` and adds only:

- `textSearch`: `$match { $text: { $search } }` (plus `categorySlug`), `$sort` by `{ $meta: "textScore" }`, `$limit`, and a `$project` that lists the public fields plus the score. Only an inclusion projection is used because DocumentDB documents `$meta` only that way.
- `vectorSearch`: `$search.vectorSearch` with cosine similarity, `k` and `efSearch` (`VECTOR_CANDIDATES`). DocumentDB's `$search.vectorSearch` has no pre-filter, so a category becomes a post-`$match` with `k` oversampled x4, then `$limit`. DocumentDB exposes no score, so results are in rank order without one.
- search-index creation inside `ensureIndexes`: the text index with weights on `name`, `brand` and `category` (DocumentDB allows weights on at most three fields; `description` keeps the default weight of 1) and the HNSW vector index through the `createIndexes` command (`HNSW_M`, `HNSW_EF_CONSTRUCTION`; `efConstruction` must be at least 2 x `m`). Existing indexes are left alone.

Client options come from `getTargetSettings`: the CA bundle and `retryWrites=false` are added there, while `replicaSet`, `directConnection` and `tlsAllowInvalidHostnames` come from the URI so the same code works inside the VPC and through the SSM tunnel.

`createDataLayer(config, { dbName? })` builds the layer (not yet connected).

## Test

```bash
node --test packages/data-layer-documentdb/test/*.test.js        # pipeline and factory unit tests, no database
RUN_LIVE_TESTS=1 npm run test:contract -- --target documentdb    # full contract suite on the live cluster, throwaway database
```

The search pipelines have only been checked as generated documents; the first live run is what shows whether DocumentDB accepts them.
