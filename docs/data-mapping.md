# CSV to product mapping

Source: `data/product_data.csv` (UTF-8, comma-delimited, every field quoted, 10 columns, 2,222,742 data rows). Implemented in `packages/shared/src/product-mapper.js`. The mapper is deterministic: the same row always gives the same document, including `_id`, `stock` and the timestamps.

## Column mapping

| CSV column          | Product field                  | Transformation                                                                               | Example                                                          |
| ------------------- | ------------------------------ | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `asin`              | `_id`                          | Trimmed string, never an ObjectId                                                            | `B09B96TG33`                                                     |
| `title`             | `name`                         | Trimmed                                                                                      | `Echo Dot (5th generation, 2022 release) \| ... \| Charcoal`     |
| `title`             | `description`                  | Copy of the title (see "Synthetic and missing fields")                                       | same as `name`                                                   |
| `categoryName`      | `category`                     | Trimmed display name                                                                         | `Hi-Fi Speakers`                                                 |
| `categoryName`      | `categorySlug`                 | `slugify`: strip accents, lowercase, `&` becomes `and`, runs of non-alphanumerics become `-` | `hi-fi-speakers`, `sports-and-outdoors`                          |
| `price`             | `priceMinor`                   | Pounds to integer pence: `Math.round(Number(price) * 100)`                                   | `"21.99"` becomes `2199`, `"139.0"` becomes `13900`              |
| (none)              | `currency`                     | Constant `GBP` (prices are `amazon.co.uk` prices)                                            | `GBP`                                                            |
| `imgUrl`            | `imageUrl`                     | Trimmed                                                                                      | `https://m.media-amazon.com/images/I/71C3lbbeLsL._AC_UL320_.jpg` |
| `stars`             | `rating`                       | Number; omitted when `0.0`, which means "no ratings yet"                                     | `4.7`                                                            |
| `productURL`        | `attributes.productUrl`        | Trimmed                                                                                      | `https://www.amazon.co.uk/dp/B09B96TG33`                         |
| `reviews`           | `attributes.reviews`           | Non-negative integer, otherwise 0                                                            | `15308`                                                          |
| `isBestSeller`      | `attributes.isBestSeller`      | `true` only when the value is `True` (case-insensitive)                                      | `false`                                                          |
| `boughtInLastMonth` | `attributes.boughtInLastMonth` | Non-negative integer, otherwise 0                                                            | `600`                                                            |
| (none)              | `stock`                        | Synthetic: first 4 bytes of `SHA-256(asin)` as an unsigned integer, modulo 501 (0 to 500)    | `213` (for `B09B96TG33`)                                         |
| (none)              | `createdAt`, `updatedAt`       | Fixed constant `2024-03-27T00:00:00.000Z` so mapping stays deterministic                     |                                                                  |

## Synthetic and missing fields

The CSV has no brand, description, stock or sub-category column. Decisions confirmed by the project owner:

- `description` is a copy of `title`. The text index still covers the four spec fields (`name`, `description`, `brand`, `category`).
- `brand` and `subCategory` are omitted rather than guessed from titles. The `{ brand: 1 }` index exists but stays empty, and the brand filter returns nothing until brand data exists.
- `stock` is synthetic and derived from a hash of the ASIN, so every load produces the same values. Roughly 1 in 500 products is out of stock.

## Rejected rows

A row is rejected and written to `reports/loader-rejects-<timestamp>.ndjson` when `validateProduct` fails:

| Reason                                                | Rows in the current file |
| ----------------------------------------------------- | ------------------------ |
| `price not positive` (price is `0.0` or not a number) | 18                       |

Missing ASIN, title or category would also be rejected, but none occur in the current file.

## Checks against the real file (parsed with `csv-parse`)

- 2,222,742 rows parse with no errors, so the two quote-related rows noted in an earlier analysis do not need special handling.
- ASINs are unique.
- 2,222,724 valid products remain after rejects.
- 296 distinct categories give 296 distinct slugs (no collisions). The largest category is `Sports & Outdoors`.
- `isBestSeller` holds only `True` (6,018) and `False`.
- 1,174,420 products have no rating (`stars` of `0.0`), and none has reviews without a rating.

## Embedding subset

Embeddings are generated only for products with `rating >= EMBED_MIN_RATING` (default 3) and `attributes.reviews >= EMBED_MIN_REVIEWS` (default 50): 538,370 products with the defaults. Products without a rating are never eligible.

### Text that is embedded

`buildEmbeddingText` in `packages/shared/src/embedding.js` builds the input, one line per part:

```
Name: <name>
Brand: <brand>                     (left out when empty; the CSV has no brand)
Category: <category> > <subCategory>   (sub-category left out when empty)
Description: <description>         (left out when it only repeats the name, which is always true for this CSV)
Attributes: <key>: <value>; ...    (sorted by key; productUrl is left out)
```

For a typical product this gives, for example:

```
Name: Echo Dot (5th generation, 2022 release) | Smart speaker with Alexa | Charcoal
Category: Smart Speakers
Attributes: boughtInLastMonth: 600; isBestSeller: false; reviews: 15308
```

The URL and the duplicate description are dropped because they add tokens without adding meaning. `embeddingHash` is the SHA-256 of the model, the dimension and this text, so changing any of them makes the cached vector stale and the product is embedded again.
