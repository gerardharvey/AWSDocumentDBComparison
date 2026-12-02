# API

The OpenAPI document for every route is generated from the route schemas and served by a running API at **`/docs`** (UI) and `/docs/json`. This page is only a summary; `/docs` is the reference.

Authentication (register, SCRAM login, bearer tokens) is described in [`docs/auth.md`](auth.md).

## Conventions

- Lists return `{ items, page, pageSize, hasMore }`. `pageSize` is capped at 100.
- Errors return `{ error: { code, message, requestId } }` (and `details` where useful, for example `itemIds` on a stock conflict).
- Every response sets `X-Data-Layer: mongodb|documentdb` and `Server-Timing: db;dur=<ms>`, plus `embed;dur=<ms>` when Voyage was called.
- Prices are integer pence (`priceMinor`). The list filters `minPrice` and `maxPrice` are also in pence.
- Product responses never include `embedding`.

## Products, categories and health

| Method | Path                          | Auth  | Notes                                                                                                                                                                                                               |
| ------ | ----------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/health`                 | none  | `{ status, dataLayer, serverVersion, dbPingMs }`; 503 when the database is unreachable                                                                                                                              |
| GET    | `/api/categories`             | none  | `{ items: [{ _id, name, productCount }] }`; `_id` is the slug                                                                                                                                                       |
| GET    | `/api/products`               | none  | `category` (slug), `brand`, `minPrice`, `maxPrice`, `inStock`, `page`, `pageSize`, `sort` (`priceAsc`, `priceDesc`, `nameAsc`, `newest`)                                                                            |
| GET    | `/api/products/:id`           | none  | 404 if unknown                                                                                                                                                                                                      |
| GET    | `/api/products/search/text`   | none  | `q` (required), `category`, `limit` (1 to 50)                                                                                                                                                                       |
| POST   | `/api/products/search/vector` | none  | Exactly one of `query` (embedded with Voyage) or `vector` (1024 numbers), plus optional `category`, `limit` (1 to 50). A `query` with no `VOYAGE_API_KEY`, or a Voyage failure, returns 502 `EMBEDDING_UNAVAILABLE` |
| POST   | `/api/products`               | admin | 201 with a `Location` header; 409 if the `_id` exists                                                                                                                                                               |
| PATCH  | `/api/products/:id`           | admin | `{ set?, inc? }`; changing name, description, brand or category marks the embedding stale                                                                                                                           |
| PATCH  | `/api/products`               | admin | `{ filter, changes }`; an empty filter is rejected; returns `{ matched, modified }`                                                                                                                                 |

Request bodies are strict: unknown fields are dropped, and any key starting with `$` (or containing `.`) is rejected with 400 before it can reach the data layer.
