# @poc/data-layer-core

The data-layer interface (JSDoc typedefs in `src/types.js`), `DataLayerError`, the query builders, the shared pricing rule, the factory and the in-memory fake.

- `buildProductQuery`, `buildProductSort`, `buildProductUpdate`, `buildNewProduct`, `normalizePaging`: translate client DTOs into database filters and updates. Fields are whitelisted and any key starting with `$` is rejected.
- `DataLayerError(code, message, details)`: codes `NOT_FOUND`, `CONFLICT`, `VALIDATION`, `INSUFFICIENT_STOCK`, `UNAVAILABLE`, `INTERNAL`. `mapDriverError` converts driver errors without copying driver text.
- `createDataLayer(config)`: imports `@poc/data-layer-<DATA_LAYER>` and calls its `createDataLayer(config)`.
- `createInMemoryDataLayer(seed, { name })`: complete fake for API unit tests. Methods are plain properties, so a test can replace one to throw.
- `MongoApiDataLayer`: base class with everything that works the same on both databases (product CRUD, users, carts, orders in one transaction, auth challenges, categories, secondary indexes). Subclasses supply `_textSearch`, `_vectorSearch`, `_ensureSearchIndexes` and get their client options from the settings they are given. `PRODUCT_PROJECTION` lists the public fields, so reads never return `embedding`.
- `validation.js` helpers (`checkNewUser`, `checkVector`, `assertHexId`, ...) are shared by the base class and the fake, so both reject the same input.
- `runContractSuite` (`@poc/data-layer-core/contract`): the suite both implementations and the fake must pass.

Identifiers cross the interface as strings (user and order ids are 24-character hex; products use the CSV ASIN).

## Test

`node --test packages/data-layer-core/test/*.test.js` runs the builder/error unit tests and the contract suite against the in-memory fake. `RUN_LIVE_TESTS=1 npm run test:contract -- --target mongodb|documentdb` runs the same suite on a live cluster (throwaway database `<db>_test_<random>`, dropped afterwards; `--skip-search` for a plain `mongod`).
