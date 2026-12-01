# @poc/shared

Helpers shared by the loader, embedder, API and load harness.

## Public API

- `mapRow(csvRow)` maps one CSV row to the canonical product. Deterministic.
- `validateProduct(product)` returns a rejection reason or `null`.
- `reviveProduct(json)` restores `Date` fields after reading the NDJSON cache.
- `slugify(name)`, `syntheticStock(asin)`, `toMinorUnits(price)` are the building blocks.

The CSV-to-product mapping is documented in `docs/data-mapping.md`.

## Test

`node --test packages/shared/test/*.test.js`
