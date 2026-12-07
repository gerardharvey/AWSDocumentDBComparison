# @poc/api

Fastify 5 REST API for the storefront and the load harness. It runs the same code on MongoDB Atlas and Amazon DocumentDB; `DATA_LAYER=mongodb|documentdb` picks the data layer.

## Run

```bash
npm run api:mongodb      # DATA_LAYER=mongodb    API_PORT=3001
npm run api:documentdb   # DATA_LAYER=documentdb API_PORT=3002
```

Settings come from `.env` (see `.env.example`): `API_PORT`, `API_WORKERS` (0 = one worker per core), `DB_MAX_POOL_SIZE`, `JWT_SECRET` (at least 32 characters), `CORS_ORIGIN`, `LOG_LEVEL`, `VECTOR_CANDIDATES`, `SEARCH_DEFAULT_LIMIT`, `API_QUERY_EMBEDDING_CACHE_SIZE` and the `VOYAGE_*` settings. Use `LOG_LEVEL=warn` during benchmarks.

`src/server.js` uses `node:cluster`. Each worker creates its own data layer with `DB_MAX_POOL_SIZE` connections, so **total connections = workers x pool size**; keep that well below each cluster's connection limit and use the same values for both targets. A worker that dies is not restarted, and the primary then stops the rest. On SIGINT or SIGTERM each worker stops accepting requests first, then closes the data layer.

## Endpoints

Interactive documentation, generated from the route schemas, is served at `/docs` (OpenAPI JSON at `/docs/json`). See `docs/api.md` for the summary table.

This track implements health, categories, product reads, search and product writes. Authentication, profile, cart, checkout and orders are separate route files (`docs/auth.md`).

Conventions: lists return `{ items, page, pageSize, hasMore }` with `pageSize` capped at 100; errors return `{ error: { code, message, requestId } }`; every response has `X-Data-Layer` and `Server-Timing: db;dur=<ms>` (plus `embed;dur=<ms>` when Voyage was called).

## Layout

| File                    | Purpose                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `src/app.js`            | `buildApp({ config, dataLayer, embedder })`: plugins, headers, auth decorators              |
| `src/routes/*.js`       | One file per route group, so route tests run on their own                                   |
| `src/query-embedder.js` | Voyage `input_type: "query"` embeddings with an LRU cache                                   |
| `src/guards.js`         | Rejects `$` keys in request bodies with a 400 (Fastify would otherwise strip them silently) |
| `src/server.js`         | Cluster entry point and graceful shutdown                                                   |

## Test

```bash
npm run test:api  n                                        # every API test, no network
node --test apps/api/test/routes/products.search.test.js  # one route group on its own
```

Tests build the app with `createInMemoryDataLayer` and a fake embedder; they never call Voyage or a database.
