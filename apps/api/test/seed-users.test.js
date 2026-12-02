// @ts-check
// Tests for the user seed script's logic using fake collections (no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedUsers, parseSeedArgs } from '../../../scripts/seed-users.js';

/** A fake users collection backed by an array. */
function fakeUsers() {
  /** @type {any[]} */
  const docs = [];
  return {
    docs,
    findOne: async (/** @type {{ email: string }} */ f) =>
      docs.find((d) => d.email === f.email) ?? null,
    insertOne: async (/** @type {any} */ d) => void docs.push(d),
    updateOne: async (/** @type {any} */ f, /** @type {any} */ u) =>
      void Object.assign(
        docs.find((d) => String(d._id) === String(f._id)),
        u.$set,
      ),
  };
}

const users = [
  {
    email: 'Admin@Example.com',
    name: 'Admin',
    roles: /** @type {('admin')[]} */ (['admin']),
    password: 'admin-password-1',
  },
  {
    email: 'bench@example.com',
    name: 'Bench',
    roles: /** @type {('admin')[]} */ (['admin']),
    password: 'bench-password-1',
  },
];

test('creates each user in both databases with the same _id and the same credentials', async () => {
  const a = fakeUsers();
  const b = fakeUsers();
  const report = await seedUsers({
    targets: [
      { name: 'mongodb', users: a },
      { name: 'documentdb', users: b },
    ],
    users,
    iterations: 4096,
  });
  assert.equal(report.length, 2);
  assert.deepEqual(report[0].results, { mongodb: 'created', documentdb: 'created' });
  for (let i = 0; i < 2; i++) {
    assert.equal(String(a.docs[i]._id), String(b.docs[i]._id));
    assert.deepEqual(a.docs[i].scram, b.docs[i].scram);
    assert.equal(a.docs[i].scram.iterations, 4096);
    assert.deepEqual(a.docs[i].roles, ['admin']);
  }
  assert.equal(a.docs[0].email, 'admin@example.com');
  assert.ok(!JSON.stringify(report).includes('admin-password-1'));
  assert.ok(!JSON.stringify(a.docs).includes('admin-password-1'));
});

test('is idempotent: a second run updates in place and keeps the _id', async () => {
  const a = fakeUsers();
  const b = fakeUsers();
  const targets = [
    { name: 'mongodb', users: a },
    { name: 'documentdb', users: b },
  ];
  const first = await seedUsers({ targets, users, iterations: 4096 });
  const second = await seedUsers({ targets, users, iterations: 4096 });
  assert.equal(a.docs.length, 2);
  assert.deepEqual(second[0].results, { mongodb: 'updated', documentdb: 'updated' });
  assert.equal(first[0].id, second[0].id);
  assert.deepEqual(a.docs[0].scram, b.docs[0].scram);
});

test('a user present in only one database is created in the other with the existing _id', async () => {
  const a = fakeUsers();
  const b = fakeUsers();
  await seedUsers({
    targets: [{ name: 'mongodb', users: a }],
    users: [users[0]],
    iterations: 4096,
  });
  const report = await seedUsers({
    targets: [
      { name: 'mongodb', users: a },
      { name: 'documentdb', users: b },
    ],
    users: [users[0]],
    iterations: 4096,
  });
  assert.deepEqual(report[0].results, { mongodb: 'updated', documentdb: 'created' });
  assert.equal(String(b.docs[0]._id), String(a.docs[0]._id));
});

test('refuses an empty password and differing _id values across databases', async () => {
  const a = fakeUsers();
  const b = fakeUsers();
  await assert.rejects(
    seedUsers({
      targets: [{ name: 'mongodb', users: a }],
      users: [{ ...users[0], password: '' }],
      iterations: 4096,
    }),
    /empty/,
  );
  await seedUsers({
    targets: [{ name: 'mongodb', users: a }],
    users: [users[0]],
    iterations: 4096,
  });
  await seedUsers({
    targets: [{ name: 'documentdb', users: b }],
    users: [users[0]],
    iterations: 4096,
  });
  await assert.rejects(
    seedUsers({
      targets: [
        { name: 'mongodb', users: a },
        { name: 'documentdb', users: b },
      ],
      users: [users[0]],
      iterations: 4096,
    }),
    /different _id/,
  );
});

test('parseSeedArgs', () => {
  assert.deepEqual(parseSeedArgs([]), { target: 'both' });
  assert.deepEqual(parseSeedArgs(['--target', 'documentdb']), { target: 'documentdb' });
  assert.throws(() => parseSeedArgs(['--target', 'x']), /--target/);
  assert.throws(() => parseSeedArgs(['--nope']));
});
