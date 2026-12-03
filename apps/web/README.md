# @poc/web

Vue 3 + Vite storefront for the eCommerce PoC. Runs against either data layer by pointing at the API.

## Dev start

```bash
npm ci                          # from the repo root (installs all workspaces)
npm run api:mongodb             # start the API on :3000 (DATA_LAYER=mongodb)
npm run web                     # Vite dev server on :5173; proxies /api → :3000
```

Switch to DocumentDB by running `npm run api:documentdb` (port 3002) and updating the proxy target in `vite.config.js`, or by setting `API_PORT` and running both together.

## Pages

| Route                          | Page                                                                 |
| ------------------------------ | -------------------------------------------------------------------- |
| `/`                            | Home — category grid and featured products                           |
| `/c/:slug`                     | Category listing — pagination, sort, brand and price filters         |
| `/search?q=&mode=text\|vector` | Search — toggle full-text and vector search                          |
| `/p/:id`                       | Product detail — image, attributes table, add to cart                |
| `/cart`                        | Cart — quantities, remove items, totals (guest cart in localStorage) |
| `/checkout`                    | Checkout — address, mock card, order confirmation (requires login)   |
| `/login`                       | Login — SCRAM-SHA-256 two-step exchange                              |
| `/register`                    | Register                                                             |
| `/account`                     | Profile and order history                                            |

The footer shows the active data layer, read from `/api/health`.

## Structure

```
src/
  main.js          Entry point
  App.vue          Shell: header, footer, RouterView
  router.js        Vue Router routes
  store.js         Reactive state (user, token, cart)
  api.js           All fetch calls — components never call fetch directly
  tokens.css       CSS custom properties (colours, spacing, typography)
  pages/           One Vue SFC per route
  components/      ProductCard, Pagination, PriceFilter, CartItem, OrderSummary
```

## Notes

- No Pinia, no UI kit — `reactive()` store and plain CSS.
- SCRAM login uses `@poc/scram` (Web Crypto only), shared with the API.
- Guest cart persists in `localStorage` and merges into the server cart on login.
- `apps/web` is excluded from the root `tsconfig.json` (Vite handles its own types).
