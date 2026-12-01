// @ts-check
// Tests for the CSV row mapper, using rows copied from data/product_data.csv.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mapRow,
  validateProduct,
  reviveProduct,
  slugify,
  syntheticStock,
  toMinorUnits,
  MAX_SYNTHETIC_STOCK,
} from '../src/product-mapper.js';

const echoDot = {
  asin: 'B09B96TG33',
  title:
    'Echo Dot (5th generation, 2022 release) | Big vibrant sound Wi-Fi and Bluetooth smart speaker with Alexa | Charcoal',
  imgUrl: 'https://m.media-amazon.com/images/I/71C3lbbeLsL._AC_UL320_.jpg',
  productURL: 'https://www.amazon.co.uk/dp/B09B96TG33',
  stars: '4.7',
  reviews: '15308',
  price: '21.99',
  isBestSeller: 'False',
  boughtInLastMonth: '0',
  categoryName: 'Hi-Fi Speakers',
};

test('maps every field of a normal row', () => {
  const p = mapRow(echoDot);
  assert.equal(p._id, 'B09B96TG33');
  assert.equal(p.name, echoDot.title);
  assert.equal(p.description, echoDot.title);
  assert.equal(p.category, 'Hi-Fi Speakers');
  assert.equal(p.categorySlug, 'hi-fi-speakers');
  assert.equal(p.priceMinor, 2199);
  assert.equal(p.currency, 'GBP');
  assert.equal(p.imageUrl, echoDot.imgUrl);
  assert.equal(p.rating, 4.7);
  assert.deepEqual(p.attributes, {
    productUrl: 'https://www.amazon.co.uk/dp/B09B96TG33',
    reviews: 15308,
    isBestSeller: false,
    boughtInLastMonth: 0,
  });
  assert.equal(validateProduct(p), null);
});

test('has no brand or subCategory because the CSV has neither', () => {
  const p = mapRow(echoDot);
  assert.equal('brand' in p, false);
  assert.equal('subCategory' in p, false);
});

test('is deterministic, including stock and timestamps', () => {
  assert.deepEqual(mapRow(echoDot), mapRow({ ...echoDot }));
  assert.equal(mapRow(echoDot).createdAt.toISOString(), '2024-03-27T00:00:00.000Z');
});

test('omits rating when the product has none', () => {
  const p = mapRow({ ...echoDot, stars: '0.0', reviews: '0' });
  assert.equal('rating' in p, false);
  assert.equal(p.attributes.reviews, 0);
});

test('converts prices with one or two decimals to integer pence', () => {
  assert.equal(toMinorUnits('139.0'), 13900);
  assert.equal(toMinorUnits('628.5'), 62850);
  assert.equal(toMinorUnits('21.99'), 2199);
  assert.equal(toMinorUnits('100000.0'), 10000000);
  assert.ok(Number.isNaN(toMinorUnits('abc')));
});

test('rejects zero and non-numeric prices', () => {
  assert.equal(validateProduct(mapRow({ ...echoDot, price: '0.0' })), 'price not positive');
  assert.equal(validateProduct(mapRow({ ...echoDot, price: 'n/a' })), 'price not positive');
});

test('rejects rows with a missing ASIN, title or category', () => {
  assert.equal(validateProduct(mapRow({ ...echoDot, asin: '' })), 'missing asin');
  assert.equal(validateProduct(mapRow({ ...echoDot, title: ' ' })), 'missing title');
  assert.equal(validateProduct(mapRow({ ...echoDot, categoryName: '' })), 'missing category');
});

test('reads isBestSeller case-insensitively and treats anything else as false', () => {
  assert.equal(mapRow({ ...echoDot, isBestSeller: 'True' }).attributes.isBestSeller, true);
  assert.equal(mapRow({ ...echoDot, isBestSeller: 'true' }).attributes.isBestSeller, true);
  assert.equal(mapRow({ ...echoDot, isBestSeller: '3.9' }).attributes.isBestSeller, false);
});

test('keeps titles with embedded quotes and non-ASCII text intact', () => {
  const title = 'Echo Show 15 | Full HD 15.6" smart display \u{1D41F} مرحبا';
  assert.equal(mapRow({ ...echoDot, title }).name, title);
});

test('slugify handles ampersands, punctuation and accents', () => {
  assert.equal(slugify('Sports & Outdoors'), 'sports-and-outdoors');
  assert.equal(
    slugify('Handmade Clothing, Shoes & Accessories'),
    'handmade-clothing-shoes-and-accessories',
  );
  assert.equal(slugify('Plants, Seeds & Bulbs'), 'plants-seeds-and-bulbs');
  assert.equal(slugify('  Café -- Au Lait  '), 'cafe-au-lait');
});

test('syntheticStock is stable and within range', () => {
  assert.equal(syntheticStock('B09B96TG33'), syntheticStock('B09B96TG33'));
  for (const id of ['A', 'B', 'B01HTH3C8S', 'B0BXQ3DQW5']) {
    const s = syntheticStock(id);
    assert.ok(Number.isInteger(s) && s >= 0 && s <= MAX_SYNTHETIC_STOCK);
  }
});

test('survives a JSON round trip through the NDJSON cache', () => {
  const original = mapRow(echoDot);
  const revived = reviveProduct(JSON.parse(JSON.stringify(original)));
  assert.deepEqual(revived, original);
});
