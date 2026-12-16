
# CLAUDE.md: Retail eCommerce PoC (MongoDB Atlas vs Amazon DocumentDB)

This file gives Claude Code the context, rules and build plan for this repository. Read all of it before you change anything. If this file and a request disagree, ask the user before you continue.

## 1. Purpose

This is a production-quality proof of concept. It runs the same retail eCommerce workload on MongoDB Atlas and on Amazon DocumentDB, then measures:

* How long each database takes to bulk-ingest `./data/product_data.csv`.
* How long it takes to generate Voyage AI `voyage-4` embeddings, and how long each database takes to store them.
* API throughput (requests/s, MB/s) and latency for reads, updates, full-text search and vector search under heavy concurrent load.

The storefront (catalogue, categories, product details, search, cart, checkout, user profiles) is both the realistic workload and the demo. The benchmark results are the main deliverable. Fairness, reproducibility and transparency matter more than extra features.

## 2. Rules for Claude

* Build in the phase order in section 21. Don't start a phase until the previous one meets its acceptance criteria and its tests pass.
* Keep both data layers at parity. A feature added to one must be added to the other. If that isn't possible, record the gap in `docs/parity.md`.
* Don't tune, cache or optimise for only one database. Put any database-specific optimisation behind a flag that is off by default, and record it in every report that uses it.
* Don't invent the CSV schema. Read the header and a sample of rows from `./data/product_data.csv` first (section 7.1).
* Never commit secrets: `.env`, `*.tfstate*`, `certs/*.pem`, Terraform outputs, or any report that contains a connection string.
* Don't run `terraform apply` or `terraform destroy`, and don't drop collections on a live cluster, without explicit confirmation from the user.
* Prefer the Node.js standard library. Add a dependency only when it removes meaningful code. Section 3 lists the approved dependencies; justify any others in the commit message.
* Keep code simple: small modules, pure functions where practical, and no speculative abstractions. Every exported function has JSDoc.
* If you're not sure whether Atlas or DocumentDB supports something, check the current vendor documentation and record the result in `docs/parity.md`. Don't guess.
* After each change, run the relevant tests and lint, and report what you ran.

## 3. Technology stack


| Concern                | Choice                                                                                                                | Notes                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Runtime                | Node.js 24 LTS, ESM (`"type": "module"`)                                                                              | Use the same version on every host                                                |
| Monorepo               | npm workspaces                                                                                                        | No Nx, Turbo or Lerna                                                             |
| API                    | Fastify 5 + `node:cluster`                                                                                            | JSON-schema validation and fast serialisation; multiple cores via cluster workers |
| Database driver        | Official `mongodb` Node.js driver, one pinned version for both targets                                                | Confirm the pinned version works with DocumentDB 8.0                              |
| CSV                    | `csv-parse` (streaming API)                                                                                           | &nbsp;                                                                            |
| Embeddings             | Voyage AI REST API via `fetch`, wrapped in `packages/voyage-client`                                                   | Model `voyage-4`, 1024 dimensions, float                                          |
| Auth                   | SCRAM-SHA-256 written against Web Crypto (works in Node 24 and browsers), plus a JWT session token via `@fastify/jwt` | See section 13                                                                    |
| Frontend               | Vue 3 + Vite + Vue Router, plain CSS                                                                                  | No UI kit, no Pinia or Vuex; a small reactive store is enough                     |
| Load harness           | `node:worker_threads` \+ `undici` Pool + `hdr-histogram-js`                                                           | See section 15                                                                    |
| Tests                  | `node:test` \+ `node:assert/strict`, Fastify `inject()`, `c8` for coverage                                            | Vitest is for frontend unit tests only                                            |
| Type checking          | `// @ts-check` \+ JSDoc, `tsc --noEmit` with `checkJs`                                                                | JavaScript only; TypeScript is used only as a checker                             |
| Lint/format            | ESLint (flat config) + Prettier                                                                                       | &nbsp;                                                                            |
| Config                 | `dotenv` \+ `zod` validation in `packages/config`                                                                     | Fail fast on invalid config                                                       |
| Logging                | `pino` (built into Fastify)                                                                                           | Use `LOG_LEVEL=warn` during benchmarks                                            |
| API docs               | `@fastify/swagger` \+ `@fastify/swagger-ui` at `/docs`                                                                | Generated from route schemas                                                      |
| Infrastructure as code | Terraform &gt;= 1.9, `mongodb/mongodbatlas` 2\.x, `hashicorp/aws` 6\.x                                                | Commit `.terraform.lock.hcl`                                                      |


## 4. Architecture

```
 Browser ──▶ web (Vue, Vite) ──/api──▶ api (Fastify, node:cluster workers)
                                         │  DATA_LAYER = mongodb | documentdb
 load-harness (worker_threads) ─────────▶│
                                         ▼
                              data-layer-core (interface + factory)
                               ┌─────────┴──────────┐
                    data-layer-mongodb      data-layer-documentdb
                               │                    │
                   MongoDB Atlas M30        Amazon DocumentDB 8.0
                   (AWS eu-west-1, 3 nodes) (eu-west-1, 3 x db.r6g.large)

 loader   (console) ── CSV ──▶ canonical products ──▶ both databases (bulk, parallel, timed)
 embedder (console) ── canonical products ──▶ Voyage AI ──▶ local vector cache
                       ──▶ both databases (identical vectors) + text/vector indexes (timed)
```

## 5. Repository layout

```
.
├── CLAUDE.md
├── README.md                        # Quick start for humans
├── package.json                     # Workspaces and root scripts (section 22)
├── .env.example                     # Every setting, documented (section 6)
├── data/
│   ├── product_data.csv             # Source data (provided, read-only)
│   ├── cache/                       # Generated, git-ignored: products.ndjson, embeddings-*.ndjson
│   └── benchmark/                   # queries.txt (committed), queries.json + product-ids.json (generated)
├── infra/terraform/
│   ├── modules/{network,atlas,documentdb,runner}/
│   └── envs/poc/                    # main.tf, variables.tf, outputs.tf, terraform.tfvars.example
├── packages/
│   ├── config/                      # Loads and validates env; exports a frozen config object
│   ├── shared/                      # Product mapper, embedding text builder, timers, stats, report writers, concurrency pool
│   ├── scram/                       # Isomorphic SCRAM-SHA-256 primitives (API + web)
│   ├── voyage-client/               # Batching, token budgeting, retry/backoff, progress events
│   ├── data-layer-core/             # Interface (JSDoc), shared base class, query builder, factory, contract tests, in-memory fake
│   ├── data-layer-mongodb/
│   └── data-layer-documentdb/
├── apps/
│   ├── loader/                      # Console app: CSV → both databases, timed
│   ├── embedder/                    # Console app: embeddings + search indexes, timed
│   ├── api/                         # REST API
│   ├── web/                         # Vue storefront
│   └── load-harness/                # Console app: load generation + reporting
├── scripts/                         # write-env-from-terraform.sh, seed-users.js, compare-reports.js
├── reports/                         # Generated reports (git-ignored except .gitkeep)
└── docs/                            # architecture.md, data-mapping.md, existing-clusters.md, parity.md, benchmarking.md, api.md
```

Each package and app has its own `README.md` covering its purpose, public API or CLI options, and how to test it.

## 6. Configuration

All apps read configuration only through `packages/config`, which loads `.env`, validates it with zod, and exports a frozen object. `.env.example` must list every key with a comment. Command-line flags override `.env` values for the console apps.

```dotenv
# Data layer selection (API only)
DATA_LAYER=mongodb                     # mongodb | documentdb

# MongoDB Atlas
MONGODB_URI=mongodb+srv://<user>:<pass>@<cluster>.mongodb.net/?appName=ecommerce-poc
MONGODB_DB=ecommerce_poc

# Amazon DocumentDB
DOCUMENTDB_URI=mongodb://<user>:<pass>@<cluster-endpoint>:27017/?tls=true&replicaSet=rs0&retryWrites=false
DOCUMENTDB_TLS_CA_FILE=./certs/global-bundle.pem
DOCUMENTDB_DB=ecommerce_poc

# Driver settings, applied identically to both targets
DB_MAX_POOL_SIZE=100
DB_READ_PREFERENCE=primary             # Same value for both targets in every run
DB_WRITE_CONCERN=majority

# Loader
LOAD_CSV_PATH=./data/product_data.csv
LOAD_BATCH_SIZE=1000
LOAD_WORKERS=4                         # worker_threads per target
LOAD_CONCURRENCY=4                     # In-flight batches per worker

# Voyage AI
VOYAGE_API_KEY=
VOYAGE_BASE_URL=https://ai.mongodb.com/v1   # Atlas model API key; eu.ai.mongodb.com for EU-scoped keys; https://api.voyageai.com/v1 for Voyage platform keys
VOYAGE_MODEL=voyage-4
VOYAGE_OUTPUT_DIMENSION=1024
VOYAGE_BATCH_SIZE=128                  # Hard limits: 1,000 inputs and 320K tokens per request for voyage-4
VOYAGE_CONCURRENCY=4
VOYAGE_MAX_RETRIES=6

# Search tuning (keep the matching values equal)
SEARCH_DEFAULT_LIMIT=10
VECTOR_CANDIDATES=150                  # Atlas numCandidates == DocumentDB efSearch
HNSW_M=16                              # DocumentDB m (and Atlas maxEdges if configurable)
HNSW_EF_CONSTRUCTION=64                # DocumentDB efConstruction (and Atlas numEdgeCandidates if configurable)
TEXT_SEARCH_FUZZY=false                # Atlas-only feature; must stay false for parity runs

# API
API_PORT=3000
API_WORKERS=0                          # 0 = os.availableParallelism()
API_QUERY_EMBEDDING_CACHE_SIZE=1000
JWT_SECRET=
JWT_TTL_SECONDS=3600
SCRAM_ITERATIONS=600000
CORS_ORIGIN=http://localhost:5173
LOG_LEVEL=info

# Seeded users (scripts/seed-users.js)
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=
BENCH_USER_EMAIL=bench@example.com
BENCH_USER_PASSWORD=

# Load harness
BENCH_API_URL=http://localhost:3000
BENCH_WORKERS=0                        # 0 = os.availableParallelism()
BENCH_CONCURRENCY=1000                 # Total virtual users across all workers
BENCH_DURATION_SECONDS=60
BENCH_WARMUP_SECONDS=15

# Report labels (printed in every report)
REPORT_MONGODB_SPEC=MongoDB Atlas M30, 3-node replica set, AWS eu-west-1
REPORT_DOCUMENTDB_SPEC=Amazon DocumentDB 8.0, 3 x db.r6g.large, eu-west-1
```

## 7. Data model

### 7.1 CSV mapping (do this first)

1. Read the header and the first 50 rows of `./data/product_data.csv`, and count the rows. Note the delimiter, quoting, encoding, multi-line fields, and empty or invalid values.
2. Write `packages/shared/src/product-mapper.js`. It maps one CSV row to the canonical product below. Columns that aren't mapped explicitly go into `attributes` so that the product details page can show every field.
3. Write `docs/data-mapping.md` with a table of each CSV column, the product field it maps to, the transformation, and an example.
4. The mapper must be deterministic: the same row always produces the same document, including `_id`.

### 7.2 Collections

`products`. Identical documents in both databases.

```js
{
  _id: "SKU-12345",            // String from the CSV product id (or a stable hash of the row if none exists). Never an ObjectId, so IDs match across databases.
  name: "…",
  description: "…",
  brand: "…",
  category: "Electronics",     // Display name
  categorySlug: "electronics", // URL-safe, indexed
  subCategory: "…",            // Optional
  priceMinor: 1999,            // Integer minor units (pence) to avoid float rounding
  currency: "GBP",
  imageUrl: "https://…",
  rating: 4.3,                 // Optional
  stock: 120,
  attributes: { colour: "…", size: "…" },  // All remaining CSV columns
  createdAt: ISODate, updatedAt: ISODate,
  // Added by the embedder:
  embedding: [/* 1024 doubles */],
  embeddingModel: "voyage-4", embeddingDim: 1024,
  embeddingHash: "sha256 of model+dim+text", embeddingStale: false
}
```

`categories`: `{ _id: slug, name, productCount }`. Built during transformation and inserted by the loader.

`users`: `{ _id: ObjectId, email (lowercased, trimmed, unique), name, roles: ["customer"] | ["admin"], scram: { salt, iterations, storedKey, serverKey }, addresses: [], createdAt, lastLoginAt }`. Passwords and SaltedPassword are never stored.

`carts`: `{ _id: userId, items: [{ productId, quantity }], updatedAt }`.

`orders`: `{ _id, userId, items: [{ productId, name, priceMinor, quantity }], subtotalMinor, shippingMinor, totalMinor, currency, shippingAddress, status: "placed", createdAt }`.

`authChallenges`: `{ _id: challengeId, email, clientFirstBare, serverFirst, expiresAt }` with a TTL index on `expiresAt` (60 s). Challenges are single-use.

### 7.3 Indexes (identical on both databases unless noted)


| Collection     | Index                                                   | Purpose                          |
| -------------- | ------------------------------------------------------- | -------------------------------- |
| products       | `{ categorySlug: 1, priceMinor: 1 }`                    | Category listing sorted by price |
| products       | `{ categorySlug: 1, name: 1 }`                          | Category listing sorted by name  |
| products       | `{ brand: 1 }`                                          | Brand filter                     |
| products       | Full-text (section 10.3)                                | Text search                      |
| products       | Vector on `embedding`, 1024 dims, cosine (section 10.3) | Vector search                    |
| users          | `{ email: 1 }` unique                                   | Login                            |
| orders         | `{ userId: 1, createdAt: -1 }`                          | Order history                    |
| authChallenges | `{ expiresAt: 1 }` TTL, expireAfterSeconds 0            | Handshake cleanup                |


Create secondary indexes after the bulk load. Time index builds separately from ingestion.

## 8. Infrastructure (Terraform)

Everything lives under `infra/terraform`. The default region is `eu-west-1` (Ireland); it's a variable. Both databases and all client hosts must be in the same region. Atlas is built inside an existing Atlas project given by `atlas_project_id`; Terraform never creates or deletes the project. To use clusters that already exist instead of creating them, skip Terraform and follow `docs/existing-clusters.md`.


| Module       | Resources                                                                                                                                                                        | Key settings                                                                                                                                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `network`    | VPC, 3 private subnets (one per AZ), 1 public subnet, IGW, security groups                                                                                                       | DocumentDB SG allows 27017 only from the runner SG                                                                                                                                                                                             |
| `atlas`      | `mongodbatlas_advanced_cluster`, `mongodbatlas_database_user`, IP access list entries for the runner Elastic IPs and any `laptop_cidrs` (no VPC peering)                              | `REPLICASET`, AWS `EU_WEST_1`, instance size `M30`, 3 electable nodes, MongoDB 8.0, compute and disk auto-scaling off, backups off, no dedicated search nodes. Database user uses SCRAM with `readWrite` \+ `dbAdmin` on the PoC database only |
| `documentdb` | `aws_docdb_subnet_group`, `aws_docdb_cluster_parameter_group` (family `docdb8.0`, `tls=enabled`), `aws_docdb_cluster` (`engine_version 8.0.3`, variable `docdb_engine_version`), `aws_docdb_cluster_instance` x 3 | Instance class var default `db.r6g.large`; `storage_type` var (`standard` or `iopt1`); encrypted; `backup_retention_period = 1` (minimum); `skip_final_snapshot = true`                                                                        |
| `runner`     | Up to 2 EC2 instances (the harness host is optional through `create_harness`): `api` (default `c7i.2xlarge`) and `harness` (default `c7i.4xlarge`), Amazon Linux 2023                                                                          | Same AZ as the DocumentDB writer and the Atlas primary where possible; SSM Session Manager access (no SSH keys); one Elastic IP per host so the Atlas access list stays valid; user_data installs Node 24 and git and downloads the AWS `global-bundle.pem`                                                  |


Sizing parity: an Atlas M30 has 2 vCPUs and 8 GB RAM per node, and `db.r6g.large` has 2 vCPUs and 16 GB RAM. The pair is matched on vCPUs; DocumentDB has twice the RAM. Every report must state this. Change `docdb_instance_class` to test other pairings (for example `db.r5.large`).

Connectivity: there is no VPC peering. Atlas is reached over the public internet and protected only by the Atlas project IP access list: Terraform adds each runner host's Elastic IP and any `laptop_cidrs` as /32 entries, and never `0.0.0.0/0`. DocumentDB stays private inside the VPC. The two databases are therefore reached over different network paths (Atlas through the internet gateway, DocumentDB inside the VPC), and every report must disclose this as a deviation.

Generate passwords with `random_password` and mark outputs `sensitive`. `scripts/write-env-from-terraform.sh` turns `terraform output -json` into `.env`. Tag every resource with `Project=atlas-vs-docdb-poc`, `Owner` and `ExpiresOn`. Remind the user to run `terraform destroy` when testing is finished.

Laptop access (development only): DocumentDB has no public endpoint, so an app on a developer laptop reaches it through an SSM port-forward on the `api` runner host (the `documentdb_tunnel_command` output; no inbound ports are opened). The laptop URI uses `directConnection=true` and `tlsAllowInvalidHostnames=true` and has no `replicaSet`, so the DocumentDB data layer must take these options from the URI instead of hard-coding them. Atlas is reached over its public URI from the IPs in `laptop_cidrs`. `scripts/write-env-from-terraform.sh --laptop` writes the matching `.env`. Never use laptop runs for benchmarks: the paths to the two databases differ and add internet and tunnel latency.

## 9. Phase: Loader (`apps/loader`)

Console app that loads the CSV into both databases with bulk operations and parallelism, and reports how long each database took.

Flow:

1. Validate config, connect to the selected targets, `ping`, and record each server's version and build info.
2. Prepare (timed separately; not part of ingest time). Stream the CSV through `csv-parse`, the mapper and a validator. Write valid products to `data/cache/products.ndjson` (the neutral source for the embedder) and rejected rows to `reports/loader-rejects-<ts>.ndjson`. Build the category list.
3. Ingest, per target. Targets run one after the other by default so they don't share client CPU or network; `--parallel-targets` runs them together.
   
   * `--drop` drops `products` and `categories` first, after a confirmation prompt (skip it with `--yes`).
   * Split products into batches of `LOAD_BATCH_SIZE` and spread them across `LOAD_WORKERS` worker threads. Each worker has its own `MongoClient` and keeps `LOAD_CONCURRENCY` batches in flight.
   * Each batch is one `insertMany(batch, { ordered: false, writeConcern: { w: "majority" } })`. Retry transient failures up to 3 times with exponential backoff and jitter. On a retry, duplicate-key errors mean the document is already there and are not failures.
   * The timer starts just before the first batch is sent and stops when the last acknowledgement arrives.
   * After the timer stops, check `countDocuments` against the expected count, insert `categories`, then create the secondary indexes (timed separately).
4. Write the report (section 16).

Metrics per target: documents expected, inserted and failed; wall time; documents/s; BSON MB/s (via `BSON.calculateObjectSize`); batch latency p50/p95/p99/max; retries; index build time; worker and concurrency settings.

CLI: `npm run load -- --target both|mongodb|documentdb --batch-size 1000 --workers 4 --concurrency 4 --drop [--yes] [--parallel-targets]`

Acceptance: both databases hold exactly the number of valid rows, IDs match across databases, re-running with `--drop` gives the same result, and a report is written.

## 10. Phase: Embeddings and search indexes (`apps/embedder`)

Console app that creates the embeddings once and writes identical vectors to both databases, so the same query can be run on both.

### 10.1 Embedding pipeline (each stage timed)

1. Source: read `data/cache/products.ndjson` so the source is neutral. `--source mongodb|documentdb` reads from a database instead and only includes products where `embeddingStale` is true or `embedding` is missing.
2. Text: `buildEmbeddingText(product)` in `packages/shared` is deterministic and documented, for example `Name: …\nBrand: …\nCategory: … > …\nDescription: …\nAttributes: k: v; …`. Compute `embeddingHash` as the SHA-256 of model + dimension + text.
3. Generate: check the cache file `data/cache/embeddings-voyage-4-1024.ndjson` (`{ id, hash, embedding }`) and only embed products that are missing or whose hash has changed. Call `POST {VOYAGE_BASE_URL}/embeddings` with `model: "voyage-4"`, `input_type: "document"`, `output_dimension: 1024` and `output_dtype: "float"`. Each batch is at most `VOYAGE_BATCH_SIZE` inputs and under the 320K-token request limit, estimated at roughly 4 characters per token and corrected using `usage.total_tokens`. Run `VOYAGE_CONCURRENCY` requests in parallel. On 429 and 5xx responses, retry with exponential backoff and jitter, honouring `Retry-After`. Append each finished batch to the cache file so the run can resume after interruption.
4. Progress: every 2 seconds print processed/total, percentage, products/s, tokens/s, ETA, retries and errors. On a TTY, use one line that updates in place; otherwise print plain log lines.
5. Write, per target: run `bulkWrite` of `updateOne({ _id }, { $set: { embedding, embeddingModel, embeddingDim, embeddingHash, embeddingStale: false } })` in parallel batches, and time each target separately.
6. Indexes: create the text and vector indexes (10.3) on each target. Time each until it can be queried.
7. Verify. Every product in each database must have a 1024-length embedding. For 200 random IDs, the vectors must be exactly equal in both databases. Run 20 identical vector queries on both databases and report top-10 overlap as information only.
8. Benchmark queries: embed every line of `data/benchmark/queries.txt` (about 200 realistic shopper queries, first drafted from the category names, and editable) with `input_type: "query"`. Save them to `data/benchmark/queries.json` as `[{ text, vector }]`. Also export `data/benchmark/product-ids.json`.

Keep the Voyage generation time apart from the database write times. Generation doesn't depend on the database and must not be credited to either one.

Store embeddings as plain arrays of doubles in both databases. Atlas BinData vectors and quantisation are Atlas-only optimisations: put them behind an off-by-default flag.

CLI: `npm run embed -- --target both [--skip-generate] [--indexes-only] [--refresh-stale] [--source cache|mongodb|documentdb]`

### 10.2 Query-time embeddings

The API embeds free-text vector queries with `input_type: "query"` and keeps them in an LRU cache (`API_QUERY_EMBEDDING_CACHE_SIZE`). The load harness sends precomputed vectors from `queries.json` by default, so Voyage latency doesn't affect the database comparison.

### 10.3 Index definitions

Atlas full-text search index `products_text`, created with `createSearchIndex`:

```json
{ "mappings": { "dynamic": false, "fields": {
  "name": { "type": "string" }, "description": { "type": "string" },
  "brand": { "type": "string" },
  "category": [{ "type": "string" }, { "type": "token" }],
  "categorySlug": { "type": "token" } } } }
```

Atlas vector index `products_vector` (`type: "vectorSearch"`):

```json
{ "fields": [
  { "type": "vector", "path": "embedding", "numDimensions": 1024, "similarity": "cosine" },
  { "type": "filter", "path": "categorySlug" } ] }
```

Poll `listSearchIndexes()` until `queryable: true`.

DocumentDB text index (5.0 or later):

```js
createIndex({ name: "text", description: "text", brand: "text", category: "text" },
  { name: "products_text", weights: { name: 10, brand: 5, category: 3, description: 1 } })
```

DocumentDB vector index (instance-based cluster, 5.0 or later):

```js
db.runCommand({ createIndexes: "products", indexes: [{
  name: "products_vector", key: { embedding: "vector" },
  vectorOptions: { type: "hnsw", dimensions: 1024, similarity: "cosine", m: 16, efConstruction: 64 } }] })
```

Use the same field weighting idea on Atlas: boost `name` with a `score.boost` on that clause. Both sides search the same four fields.

Acceptance: 100% of products have identical embeddings in both databases, all four search indexes can be queried, `queries.json` exists, and a report is written.

## 11. Phase: Data layers

### 11.1 Interface (`packages/data-layer-core`)

Document the interface with JSDoc typedefs. `createDataLayer(config)` dynamically imports the implementation chosen by `DATA_LAYER`.

```js
/** @typedef {{ category?: string, brand?: string, minPriceMinor?: number, maxPriceMinor?: number, inStock?: boolean, ids?: string[] }} ProductFilter */
/** @typedef {{ set?: Partial<ProductWritable>, inc?: { stock?: number } }} ProductChanges */

connect(); close(); ping(); describe()           // describe → { name: "mongodb" | "documentdb", serverVersion }
products.findById(id)
products.find(filter, { page, pageSize, sort })   // → { items, page, pageSize, hasMore }
products.insertOne(product)
products.updateOne(id, changes)                   // → updated product | null
products.updateMany(filter, changes)              // → { matched, modified }
products.textSearch(query, { limit, category })   // → { items: [{ ...summary, score }] }
products.vectorSearch(vector, { limit, category, candidates })
categories.list()
users.findByEmail(email); users.create(user); users.update(id, changes)
carts.get(userId); carts.setItem(userId, productId, qty); carts.removeItem(...); carts.clear(userId)
orders.placeFromCart(userId, shippingAddress)      // Transactional; see 12.3
orders.listForUser(userId); orders.get(userId, orderId)
authChallenges.create(doc); authChallenges.consume(id)   // consume = findOneAndDelete
ensureIndexes()
```

Rules:

* `MongoApiDataLayer` (the base class in core) implements everything that works the same way on both databases: CRUD, users, carts, orders and challenges. Each implementation package overrides only `textSearch`, `vectorSearch`, the search-index creation in `ensureIndexes`, and the client options.
* Never pass client-supplied JSON to the driver. `buildProductQuery(filter)` and `buildProductUpdate(changes)` in core translate the DTOs, whitelist fields and reject any key that starts with `$`.
* If `updateOne` or `updateMany` changes `name`, `description`, `brand` or `category`, it sets `embeddingStale: true` and `updatedAt`.
* Read responses always leave out `embedding`; use a projection on both sides.
* Never return driver-specific error objects. Map them to `DataLayerError` with codes such as `NOT_FOUND`, `CONFLICT` and `UNAVAILABLE`.

### 11.2 Implementation differences


| Operation             | `data-layer-mongodb`                                                                                                                                                                                                    | `data-layer-documentdb`                                                                                                                                                                                                                                                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client options        | SRV URI, TLS default                                                                                                                                                                                                    | `tls: true`, `tlsCAFile`, `replicaSet: rs0`, `retryWrites: false`                                                                                                                                                                                                                   |
| `textSearch`          | `$search` (`index: products_text`) with a `compound` whose `must` is a `text` clause over the four fields (boost `name`), optional `filter: equals categorySlug`; `$limit`; `$project` score `{ $meta: "searchScore" }` | `$match: { $text: { $search: q } }` (+ `categorySlug`); sort and project by `{ $meta: "textScore" }`; `$limit`                                                                                                                                                                      |
| `vectorSearch`        | `$vectorSearch` with `queryVector`, `numCandidates: VECTOR_CANDIDATES`, `limit`, optional `filter: { categorySlug }`; project score `{ $meta: "vectorSearchScore" }`                                                    | `$search: { vectorSearch: { vector, path: "embedding", similarity: "cosine", k, efSearch: VECTOR_CANDIDATES } }`. A category filter becomes a post-`$match` with `k` oversampled (x4) and then `$limit`. Return a score only if DocumentDB exposes one; otherwise return rank order |
| Search index creation | `createSearchIndex` \+ poll for `queryable`                                                                                                                                                                             | `createIndex` / `runCommand createIndexes`                                                                                                                                                                                                                                          |


### 11.3 Contract tests

`packages/data-layer-core/test/contract.js` exports `runContractSuite(createLayer)`. Each implementation runs it against a live cluster in a throwaway database (`<db>_test_<random>`) that is dropped afterwards. The suite covers every interface method, including text and vector search (it waits for indexes to become queryable). Passing the same suite on both implementations is what proves they are interchangeable. Live tests run only when `RUN_LIVE_TESTS=1`.

The same package provides `createInMemoryDataLayer()`, a complete fake for the API unit tests. Its text search is naive token matching and its vector search is brute-force cosine.

## 12. Phase: API (`apps/api`)

Fastify 5 app built by `buildApp({ config, dataLayer, embedder })`. Dependencies are injected, so tests never mock modules. `server.js` uses `node:cluster` to fork `API_WORKERS` workers. Each worker creates one data layer with `DB_MAX_POOL_SIZE` connections, so total connections are workers x pool size. Use the same settings for both targets, and stay well below each cluster's connection limit.

### 12.1 Conventions

* Every route has JSON schemas for params, query, body and response (these drive validation, fast serialisation and the OpenAPI docs at `/docs`).
* Lists return `{ items, page, pageSize, hasMore }`, with `pageSize` capped at 100. Errors return `{ error: { code, message, requestId } }`.
* Every response sets `X-Data-Layer: mongodb|documentdb` and `Server-Timing: db;dur=<ms>` (plus `embed;dur=<ms>` when Voyage was called). The harness uses these headers to separate database time from API overhead.
* Security: `@fastify/helmet`, CORS limited to `CORS_ORIGIN`, a body size limit, and `@fastify/rate-limit` on `/api/auth/*` only (product routes are unlimited so benchmarks aren't throttled).
* Shutdown: on SIGINT/SIGTERM, close the server first, then the data layer.

### 12.2 Endpoints


| Method | Path                          | Auth  | Description                                                                                                                           |
| ------ | ----------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/health`                 | none  | Status, active data layer, server version, DB ping latency                                                                            |
| GET    | `/api/categories`             | none  | All categories with product counts                                                                                                    |
| GET    | `/api/products`               | none  | Filtered, paginated list: `category, brand, minPrice, maxPrice, inStock, page, pageSize, sort (priceAsc, priceDesc, nameAsc, newest)` |
| GET    | `/api/products/:id`           | none  | Product details (all fields except `embedding`)                                                                                       |
| GET    | `/api/products/search/text`   | none  | `q` (required), `category`, `limit` (1–50)                                                                                            |
| POST   | `/api/products/search/vector` | none  | Body has exactly one of `query` (string) or `vector` (1024 numbers), plus optional `category` and `limit`                             |
| POST   | `/api/products`               | admin | Create a product; returns 201 and a `Location` header; 409 if the ID exists                                                           |
| PATCH  | `/api/products/:id`           | admin | Partial update (`set` and/or `inc`); returns the updated product                                                                      |
| PATCH  | `/api/products`               | admin | Bulk update: `{ filter: ProductFilter, changes: ProductChanges }`; an empty filter is rejected; returns `{ matched, modified }`       |
| POST   | `/api/auth/register`          | none  | `{ email, password, name }`; returns 201                                                                                              |
| POST   | `/api/auth/scram/start`       | none  | SCRAM client-first; see section 13                                                                                                    |
| POST   | `/api/auth/scram/finish`      | none  | SCRAM client-final; returns server-final and a token                                                                                  |
| GET    | `/api/me`                     | user  | Profile                                                                                                                               |
| PATCH  | `/api/me`                     | user  | Update name and addresses (email can't be changed in the PoC)                                                                         |
| GET    | `/api/cart`                   | user  | Cart with current prices and totals                                                                                                   |
| PUT    | `/api/cart/items/:productId`  | user  | `{ quantity }` (0 removes the item)                                                                                                   |
| DELETE | `/api/cart/items/:productId`  | user  | Remove an item                                                                                                                        |
| DELETE | `/api/cart`                   | user  | Clear the cart                                                                                                                        |
| POST   | `/api/checkout`               | user  | `{ shippingAddress, payment: { method: "mock", cardNumber } }`; returns 201 with the order                                            |
| GET    | `/api/orders`                 | user  | The user's order history                                                                                                              |
| GET    | `/api/orders/:id`             | user  | One order (only if it belongs to the user)                                                                                            |


### 12.3 Checkout

Recalculate all prices on the server from `products`; never trust client prices. Use one multi-document transaction (keep it short, because DocumentDB limits how long a transaction can run). For each item, `updateOne({ _id, stock: { $gte: qty } }, { $inc: { stock: -qty } })`, then insert the order, then clear the cart. If any item is short of stock, abort and return 409 with the item IDs. Mock payment always succeeds, except card `4000000000000002`, which returns 402 so the declined path can be tested.

## 13. Authentication (SCRAM-SHA-256)

Users sign in with an email address and password. Authentication follows SCRAM-SHA-256 (RFC 5802 / RFC 7677) carried over JSON/HTTPS, so the password never travels during login and the server never stores it. `packages/scram` holds the primitives and uses only Web Crypto, so the API and the browser share one implementation.

* Credentials: `SaltedPassword = PBKDF2-HMAC-SHA256(password.normalize("NFKC"), salt, iterations)`, `ClientKey = HMAC(SaltedPassword, "Client Key")`, `StoredKey = SHA256(ClientKey)`, `ServerKey = HMAC(SaltedPassword, "Server Key")`. Store only `salt` (16 random bytes), `iterations` (`SCRAM_ITERATIONS`), `storedKey` and `serverKey`.
* Registration: the client sends the password once over TLS, and the server derives and stores the credentials straight away. Validate the email, and require a password of at least 12 characters.
* Login step 1, `POST /api/auth/scram/start { email, clientNonce }`. The server creates a challenge, stores `clientFirstBare` and `serverFirst` in `authChallenges` (60 s TTL), and returns `{ challengeId, serverNonce (clientNonce + server nonce), salt, iterations }`. For an unknown email it returns a deterministic fake salt, `HMAC(JWT_SECRET, email)`, so the response doesn't reveal whether the account exists.
* Login step 2, `POST /api/auth/scram/finish { challengeId, clientFinalWithoutProof, clientProof }`. The server consumes the challenge (single use) and rebuilds `AuthMessage = clientFirstBare + "," + serverFirst + "," + clientFinalWithoutProof`. It recovers `ClientKey = ClientProof XOR HMAC(StoredKey, AuthMessage)` and checks `SHA256(ClientKey) == StoredKey` with a constant-time comparison. On success it returns `{ serverSignature: HMAC(ServerKey, AuthMessage), token, user }`. Every failure returns the same generic 401.
* The client must verify `serverSignature` before it trusts the token (mutual authentication).
* Session: a JWT (HS256, `JWT_TTL_SECONDS`) holding `sub` (user ID), `email` and `roles`. The web app keeps it in memory and in `sessionStorage` and sends it as `Authorization: Bearer`.
* No channel binding (GS2 header `n,,`). Require HTTPS outside localhost.
* Never log passwords, proofs, keys or tokens.
* Golden test: the SCRAM-SHA-256 example exchange in RFC 7677 section 3 must reproduce exactly in `packages/scram` tests.

Database connections also authenticate with SCRAM username/password credentials. Let the driver negotiate the mechanism, and don't hard-code it.

`scripts/seed-users.js` creates the admin user and the benchmark user (role `admin`, so the harness can run update scenarios) in both databases with the same `_id`.

## 14. Phase: Web storefront (`apps/web`)

A Vue 3 + Vite SPA. In development, Vite proxies `/api` to the API. Use plain CSS with a small design-token file. It must be responsive, accessible (semantic HTML, labelled form controls, alt text) and free of console errors.


| Route                          | Page             | Notes                                                                                                                                                          |
| ------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                            | Home             | Category grid plus featured products                                                                                                                           |
| `/c/:slug`                     | Category listing | Pagination, sort, and brand and price filters, all kept in the query string                                                                                    |
| `/search?q=&mode=text\|vector` | Search results   | Toggle between full-text and vector search to compare result quality                                                                                           |
| `/p/:id`                       | Product details  | Large product image (lazy-loaded, with a placeholder fallback), name, price, stock, description, a table of every `attributes` field, quantity and Add to cart |
| `/cart`                        | Cart             | Edit quantities, remove items, see totals. A guest cart lives in `localStorage` and is merged into the server cart at login                                    |
| `/checkout`                    | Checkout         | Requires login; address form, mock card, order confirmation                                                                                                    |
| `/login`, `/register`          | Auth             | The SCRAM client from `packages/scram`; show progress during PBKDF2                                                                                            |
| `/account`                     | Profile          | Profile details and order history                                                                                                                              |


The footer shows the active data layer from `/api/health` so it's visible during demos. Each page uses a thin `api.js` client; components never call `fetch` directly.

## 15. Phase: Load harness (`apps/load-harness`)

Console app that fires thousands of concurrent requests at the API and reports throughput and latency.

### 15.1 Design

* The main thread spawns `BENCH_WORKERS` worker threads (a thread pool, by default one per core). Each worker owns an `undici.Pool` with keep-alive, `connections` = its share of `BENCH_CONCURRENCY`, and pipelining of 1.
* Closed-loop mode (the default): each worker runs N virtual users. Each one loops: pick an input, send, await, record, repeat. Total concurrency is `BENCH_CONCURRENCY`, for example 2,000 requests in flight at once.
* Open-loop mode (`--rate <rps>`): requests are scheduled at a fixed arrival rate, and latency is measured from the intended send time, which avoids coordinated omission. Use it for latency-at-target-throughput comparisons.
* Each worker records latency into an HDR histogram, along with status-code counts, bytes sent and received (headers plus body), and the `Server-Timing` database duration. Every second it posts an encoded snapshot to the main thread, which merges them and prints a live line: `t=12s rps=18,420 MB/s in=41.2 out=1.1 p50=8ms p99=41ms err=0`.
* Warm-up (`BENCH_WARMUP_SECONDS`) runs the same load but is left out of the results.
* Self-check: each worker measures event-loop delay (`perf_hooks.monitorEventLoopDelay`), and the main thread samples process CPU. If the client is saturated (CPU above 85% or event-loop p99 above 50 ms), print a warning and flag the run `clientBound: true` in the report. Don't treat such runs as valid.
* Inputs: product IDs and categories from `data/benchmark/product-ids.json`, queries and vectors from `data/benchmark/queries.json`. Inputs are chosen with a seeded PRNG (`--seed`), so both targets get the same request sequence.
* Auth: the harness logs in once as the benchmark user via SCRAM and reuses the token for write scenarios.

### 15.2 Scenarios


| Scenario                 | Request                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read-by-id`             | `GET /api/products/:id` with a random ID                                                                                                                |
| `list-category`          | `GET /api/products?category=…&page=1..5&sort=priceAsc`                                                                                                  |
| `text-search`            | `GET /api/products/search/text?q=…` using query texts                                                                                                   |
| `vector-search`          | `POST /api/products/search/vector` with a precomputed `vector` (`--with-embedding` sends `query` text instead and includes Voyage in the path)          |
| `vector-search-filtered` | As above, plus `category` (reported separately; see section 20)                                                                                         |
| `update-one`             | `PATCH /api/products/:id` with `inc: { stock: ±1 }` or a `priceMinor` change (fields that don't affect search)                                          |
| `update-many`            | `PATCH /api/products` setting a promo attribute on one category, at a low weight                                                                        |
| `create`                 | `POST /api/products` with generated products under a `BENCH-` ID prefix                                                                                 |
| `mixed`                  | Weighted mix, default `read-by-id 50, list-category 15, text-search 15, vector-search 10, update-one 8, update-many 1, create 1`; override with `--mix` |


`npm run bench:reset` deletes `BENCH-` products and resets the fields changed by update scenarios, so later runs start from the same data.

CLI: `npm run bench -- --scenario mixed --concurrency 2000 --workers 16 --duration 120 --warmup 15 [--rate 20000] [--seed 42] [--api-url http://…] [--label "atlas-m30"]`

`npm run bench:compare -- --mongodb-url http://api:3001 --documentdb-url http://api:3002 --scenarios all --runs 3` runs each scenario against one target, then the other (never both at once), repeats it `--runs` times, and writes a comparison report.

### 15.3 Metrics reported

For each run and scenario: total requests; successes; errors by status and by type; mean RPS and peak 1-second RPS; MB/s received and sent; latency min/mean/p50/p90/p95/p99/p99.9/max; database `Server-Timing` mean and p95; a per-second time series; client health (CPU, event-loop delay); and the full run configuration.

## 16. Reports

* Every console app writes `reports/<app>-<target|comparison>-<ISO timestamp>.json` (machine-readable) and `.md` (human-readable), and prints a summary table to the console.
* Every report includes this metadata: git commit, timestamp, Node and driver versions, client host type, region, `REPORT_MONGODB_SPEC` and `REPORT_DOCUMENTDB_SPEC`, server versions, all tuning settings, any deviations from parity, and the sizing-parity note from section 8.
* The ingestion report has one column per target and a ratio column: documents, wall time, documents/s, MB/s, batch p50/p95/p99, retries and index build time.
* The embedding report includes: products, cache hits, products embedded, tokens used, Voyage wall time, products/s and tokens/s, write time per target, index build time per target, verification results and top-10 overlap.
* The load report is described in 15.3. `scripts/compare-reports.js` merges matching runs into a side-by-side Markdown table using the median of repeated runs, and writes a self-contained HTML file with Chart.js charts (RPS and p99 per scenario, plus the time series).
* Reports state facts only. Leave interpretation and claims to the user.

## 17. Testing


| Command                                                 | Scope                                                                                       | Network                      |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------- |
| `npm test`                                              | All unit tests across the workspace                                                         | None                         |
| `npm run test:api`                                      | API route tests only                                                                        | None                         |
| `node --test apps/api/test/routes/<file>.test.js`       | One route group, run on its own                                                             | None                         |
| `npm run test:scram`                                    | SCRAM primitives, including the RFC 7677 vectors                                            | None                         |
| `npm run test:web`                                      | Frontend unit tests (Vitest): SCRAM client, cart store, api client                          | None                         |
| `npm run test:contract -- --target mongodb\|documentdb` | Data-layer contract suite                                                                   | Live DB (`RUN_LIVE_TESTS=1`) |
| `npm run smoke -- --api-url …`                          | One call to every endpoint on a running API                                                 | Live                         |
| `npm run coverage`                                      | `c8 --check-coverage --lines 90` over `apps/api` and `packages/*` (live-only code excluded) | None                         |


API unit test rules:

* One test file per route group (`products.read`, `products.search`, `products.write`, `auth`, `me`, `cart`, `checkout`, `orders`, `health`, `categories`). Each file builds its own app with `buildApp({ dataLayer: createInMemoryDataLayer(seed), embedder: fakeEmbedder })` and can run alone.
* Every endpoint is tested for the success path, schema validation (400), not found (404), authentication and authorisation (401/403) where they apply, conflicts (409) where they apply, and a data-layer failure that returns the 500 error envelope.
* Also test operator injection (keys starting with `$` are rejected), the `X-Data-Layer` and `Server-Timing` headers, and that `embedding` never appears in a response.
* Unit tests never call Voyage AI or a real database.

## 18. Coding and documentation standards

* ESM, `async`/`await`, no callbacks. Every file starts with `// @ts-check` and a short header comment explaining what the module is for.
* Every exported function, class and typedef has JSDoc with `@param`, `@returns` and `@throws`. Comments explain why, not what.
* File names are kebab-case; identifiers are camelCase; constants are UPPER_SNAKE_CASE. Aim for functions under about 40 lines.
* Errors are `AppError(code, status, message)` or `DataLayerError`. Never swallow an error; log it once at the boundary.
* No `console.log` in the API (use pino). Console apps print through a small `ui` helper that handles TTY and non-TTY output.
* No hidden global state. Configuration and dependencies are passed in.
* `npm run lint` and `npm run typecheck` must pass before a phase is complete.
* Docs to keep current: the root `README.md` (quick start and run order), each package README, `docs/architecture.md`, `docs/data-mapping.md`, `docs/parity.md`, `docs/benchmarking.md` (methodology), and `docs/api.md` (links to `/docs`).

## 19. Benchmark fairness rules

* Same region, and the same AZ where possible. The same client hosts, Node version, driver version, driver options, pool sizes, read preference and write concern for both targets.
* The same data, `_id` values, secondary indexes, search fields and embeddings, and the same request sequence (seeded).
* Run the targets one after the other, never at the same time. Do a warm-up before each measured run. Repeat each scenario at least 3 times and report the median, with the minimum and maximum.
* Reset the data between write-heavy runs (`bench:reset`).
* Treat client-bound runs as invalid.
* Run benchmarks only from the in-VPC runner hosts, never from a laptop.
* No Atlas-only features in parity mode (fuzzy matching, BinData vectors, quantisation, dedicated search nodes). If you test them, label the results "Atlas-optimised" and keep them in a separate section.
* Disclose every deviation and every hardware difference (for example, the RAM difference in section 8).

## 20. Known platform differences


| Area                | MongoDB Atlas                                                      | Amazon DocumentDB                                                                 | How the PoC handles it                                                                                                                             |
| ------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full-text search    | Atlas Search `$search` (Lucene), eventually consistent with writes | `$text` with a text index (5.0+; V2 on 8.0), a subset of MongoDB `$text`                     | Same fields and weights, fuzzy matching off; relevance will differ, so record it as qualitative                                                    |
| Vector search       | `$vectorSearch`, HNSW, pre-filtering through `filter` fields       | `$search.vectorSearch`, HNSW or IVFFlat, up to 2,000 dimensions, no pre-filtering | 1024-dimension cosine; unfiltered by default; the filtered scenario uses post-filtering with oversampling on DocumentDB and is reported separately |
| Search index builds | Asynchronous; poll until `queryable`                               | Built through `createIndexes`                                                     | Both timed until they can be queried                                                                                                               |
| Retryable writes    | Supported                                                          | Not supported (`retryWrites=false`)                                               | App-level retry for idempotent operations on both                                                                                                  |
| TLS and networking  | SRV, public CA, IP access list (no peering)                        | AWS CA bundle, reachable only inside the VPC                                      | Terraform runner hosts in the same VPC                                                                                                             |
| Transactions        | Supported                                                          | Supported, with a run-time limit                                                  | Checkout transaction kept small                                                                                                                    |
| Vector storage      | Arrays or BinData vectors                                          | Arrays                                                                            | Arrays on both                                                                                                                                     |


Check each row against current vendor documentation while building, and update `docs/parity.md` if anything has changed.

## 21. Build plan and definition of done


| \#  | Phase                              | Acceptance criteria                                                                                                                                                           |
| --- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | Scaffold                           | Workspaces, config package, lint, typecheck, and an empty `npm test` all pass; `.env.example` is complete                                                                     |
| 1   | Infrastructure                     | `terraform fmt`, `validate` and `plan` are clean; outputs feed `write-env-from-terraform.sh`; a runbook is in `infra/README.md` (apply/destroy only with the user's approval) |
| 2   | Loader                             | Section 9 acceptance met; ingestion report produced                                                                                                                           |
| 3   | Embedder and indexes               | Section 10 acceptance met; embedding report produced                                                                                                                          |
| 4   | Data layers                        | Contract suite passes against both live clusters                                                                                                                              |
| 5   | API (products, categories, health) | Route tests pass on their own; coverage of at least 90%; OpenAPI served at `/docs`                                                                                            |
| 6   | Auth, profile, cart, checkout      | RFC 7677 golden test passes; all user routes tested; seed script works on both databases                                                                                      |
| 7   | Web storefront                     | Every page in section 14 works against both data layers by switching only `DATA_LAYER`                                                                                        |
| 8   | Load harness and reports           | All scenarios run on both targets; `bench:compare` writes Markdown and HTML comparisons; the client-bound check works                                                         |
| 9   | Documentation pass                 | READMEs and docs are current; a new engineer can run the whole flow from the README                                                                                           |


A phase is done when its code, tests, JSDoc and docs are complete, and `npm run lint`, `npm run typecheck` and `npm test` all pass.

## 22. Commands

```bash
npm ci                                   # Install the workspace
npm run lint && npm run typecheck && npm test

# Infrastructure (only with the user's approval)
cd infra/terraform/envs/poc && terraform init && terraform plan
./scripts/write-env-from-terraform.sh    # Writes .env from Terraform outputs
./scripts/write-env-from-terraform.sh --laptop   # Dev only: DocumentDB via SSM tunnel, Atlas via public URI
cd 
# Golden path
npm run load  -- --target both --drop --yes
npm run embed -- --target both
npm run seed:users
npm run api:mongodb                      # DATA_LAYER=mongodb    API_PORT=3001
npm run api:documentdb                   # DATA_LAYER=documentdb API_PORT=3002
npm run web                              # Vite dev server on :5173 (proxies to API_PORT)
npm run bench -- --scenario read-by-id --concurrency 2000 --duration 60
npm run bench:compare -- --mongodb-url http://localhost:3001 --documentdb-url http://localhost:3002 --scenarios all --runs 3
npm run bench:reset
npm run report:compare -- reports/bench-*.json
``` 

## 23. Assumptions to confirm with the user

* Region `eu-west-1`, Atlas MongoDB 8.0, DocumentDB 8.0 on 3 x `db.r6g.large` as the M30 equivalent (vCPU-matched).
* Voyage `voyage-4` at 1024 dimensions, called through the Atlas Embedding and Reranking API (`ai.mongodb.com`) with an Atlas model API key.
* Prices in GBP minor units, unless the CSV says otherwise.
* Vue 3 for the frontend.
* The PoC uses synthetic users only; no real customer data.

## 24. References

* [Voyage AI text embeddings: parameters and limits](https://www.mongodb.com/docs/voyageai/models/text-embeddings/)
* [Voyage AI models overview](https://www.mongodb.com/docs/voyageai/models/)
* [Accessing Voyage AI models: endpoints and clients](https://www.mongodb.com/docs/voyageai/api-and-clients/)
* [Manage Voyage AI model API keys](https://www.mongodb.com/docs/voyageai/management/api-keys/)
* RFC 5802 (SCRAM) and RFC 7677 (SCRAM-SHA-256)

