// @ts-check
// Tests for the prepare step, using a small CSV with the real column layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareProducts, loadPreparedProducts } from '../src/prepare.js';

const HEADER =
  '"asin","title","imgUrl","productURL","stars","reviews","price","isBestSeller","boughtInLastMonth","categoryName"';
const row = (/** @type {string[]} */ f) => f.map((v) => `"${v.replaceAll('"', '""')}"`).join(',');

const CSV = [
  HEADER,
  row([
    'A1',
    'Speaker, portable',
    'https://i/1.jpg',
    'https://p/1',
    '4.7',
    '15308',
    '21.99',
    'False',
    '0',
    'Hi-Fi Speakers',
  ]),
  row([
    'A2',
    'Echo Show 15" smart display',
    'https://i/2.jpg',
    'https://p/2',
    '4.4',
    '2616',
    '199.99',
    'True',
    '600',
    'Hi-Fi Speakers',
  ]),
  row([
    'A3',
    'Free item',
    'https://i/3.jpg',
    'https://p/3',
    '0.0',
    '0',
    '0.0',
    'False',
    '0',
    'Sports & Outdoors',
  ]),
  row([
    'A4',
    'Tent',
    'https://i/4.jpg',
    'https://p/4',
    '3.9',
    '12',
    '59.5',
    'False',
    '0',
    'Sports & Outdoors',
  ]),
  row([
    'A5',
    'Poles',
    'https://i/5.jpg',
    'https://p/5',
    '5.0',
    '1',
    '10.0',
    'False',
    '0',
    'Sports & Outdoors',
  ]),
].join('\n');

/** @param {string} csv */
async function setup(csv) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'prepare-'));
  const csvPath = path.join(dir, 'in.csv');
  await writeFile(csvPath, csv);
  return {
    dir,
    csvPath,
    cacheDir: path.join(dir, 'cache'),
    rejectsPath: path.join(dir, 'reports', 'rejects.ndjson'),
  };
}

test('writes valid products to NDJSON, rejects invalid rows, and counts categories', async () => {
  const { csvPath, cacheDir, rejectsPath } = await setup(CSV);
  const result = await prepareProducts({ csvPath, cacheDir, rejectsPath });

  assert.equal(result.rows, 5);
  assert.equal(result.valid, 4);
  assert.equal(result.rejected, 1);
  assert.deepEqual(result.rejectReasons, { 'price not positive': 1 });
  assert.deepEqual(result.categories, [
    { _id: 'hi-fi-speakers', name: 'Hi-Fi Speakers', productCount: 2 },
    { _id: 'sports-and-outdoors', name: 'Sports & Outdoors', productCount: 2 },
  ]);

  const lines = (await readFile(result.productsPath, 'utf8'))
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    lines.map((p) => p._id),
    ['A1', 'A2', 'A4', 'A5'],
  );
  assert.equal(lines[0].name, 'Speaker, portable');
  assert.equal(lines[1].name, 'Echo Show 15" smart display');
  assert.equal(lines[1].priceMinor, 19999);

  const rejects = (await readFile(rejectsPath, 'utf8'))
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(rejects.length, 1);
  assert.equal(rejects[0].detail.asin, 'A3');
});

test('output is deterministic across runs', async () => {
  const one = await setup(CSV);
  const two = await setup(CSV);
  await prepareProducts(one);
  await prepareProducts(two);
  assert.equal(
    await readFile(path.join(one.cacheDir, 'products.ndjson'), 'utf8'),
    await readFile(path.join(two.cacheDir, 'products.ndjson'), 'utf8'),
  );
});

test('creates an empty rejects file when nothing is rejected', async () => {
  const csv = [
    HEADER,
    row(['B1', 'Thing', 'u', 'p', '4.0', '60', '5.0', 'False', '0', 'Toys']),
  ].join('\n');
  const { csvPath, cacheDir, rejectsPath } = await setup(csv);
  const result = await prepareProducts({ csvPath, cacheDir, rejectsPath });
  assert.equal(result.rejected, 0);
  assert.equal(await readFile(rejectsPath, 'utf8'), '');
});

test('fails clearly when the header is missing a column', async () => {
  const { csvPath, cacheDir, rejectsPath } = await setup('"asin","title"\n"A","B"\n');
  await assert.rejects(
    prepareProducts({ csvPath, cacheDir, rejectsPath }),
    /missing expected columns/,
  );
});

test('fails with the parser message on a malformed record instead of dropping it', async () => {
  const bad = `${HEADER}\n"A1","unterminated,"u","p","4","1","1.0","False","0","Toys"\n`;
  const { csvPath, cacheDir, rejectsPath } = await setup(bad);
  await assert.rejects(prepareProducts({ csvPath, cacheDir, rejectsPath }));
});

test('loadPreparedProducts returns the saved counts and errors when there is no cache', async () => {
  const { csvPath, cacheDir, rejectsPath } = await setup(CSV);
  const first = await prepareProducts({ csvPath, cacheDir, rejectsPath });
  const again = await loadPreparedProducts(cacheDir);
  assert.equal(again.valid, first.valid);
  assert.deepEqual(again.categories, first.categories);
  assert.equal(again.productsPath, first.productsPath);
  await assert.rejects(loadPreparedProducts(path.join(cacheDir, 'nope')), /No prepared cache/);
});
