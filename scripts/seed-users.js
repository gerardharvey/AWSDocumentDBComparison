// @ts-check
// Seeds the admin user and the benchmark user (role admin, so the load harness can run update scenarios) into one or
// both databases with the SAME _id and the SAME SCRAM credentials in each. Credentials are derived once per user.
// Idempotent: an existing email is updated in place (credentials, name, roles), never duplicated.
// Usage: npm run seed:users -- [--target both|mongodb|documentdb]
import { parseArgs } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient, ObjectId } from 'mongodb';
import { loadConfig } from '@poc/config';
import { createUi, getTargetSettings } from '@poc/shared';
import { deriveCredentials, randomBytes } from '@poc/scram';

/**
 * @typedef {object} SeedUser
 * @property {string} email
 * @property {string} name
 * @property {('customer' | 'admin')[]} roles
 * @property {string} password Never stored or reported.
 */

/**
 * The part of a users collection the seeder needs.
 * @typedef {object} UsersCollection
 * @property {(filter: { email: string }) => Promise<{ _id: unknown } | null>} findOne
 * @property {(doc: Record<string, unknown>) => Promise<unknown>} insertOne
 * @property {(filter: { _id: unknown }, update: { $set: Record<string, unknown> }) => Promise<unknown>} updateOne
 */

/**
 * Seed users into every target.
 * @param {object} args
 * @param {{ name: string, users: UsersCollection }[]} args.targets
 * @param {SeedUser[]} args.users
 * @param {number} args.iterations SCRAM iterations (SCRAM_ITERATIONS).
 * @returns {Promise<{ email: string, id: string, results: Record<string, 'created' | 'updated'> }[]>} What happened; never includes passwords or keys.
 * @throws {Error} When a password is empty, or a user already exists under different ids in different databases.
 */
export async function seedUsers({ targets, users, iterations }) {
  const report = [];
  for (const user of users) {
    if (!user.password) throw new Error(`Password for ${user.email} is empty; set it in .env`);
    const email = user.email.trim().toLowerCase();
    const scram = await deriveCredentials(user.password, randomBytes(16), iterations);

    const existing = await Promise.all(targets.map((t) => t.users.findOne({ email })));
    const ids = new Set(existing.filter((d) => d !== null).map((d) => String(d?._id)));
    if (ids.size > 1)
      throw new Error(
        `${email} exists with different _id values in different databases; remove one and re-run`,
      );
    const hex = [...ids][0] ?? new ObjectId().toHexString();

    /** @type {Record<string, 'created' | 'updated'>} */
    const results = {};
    for (const [i, target] of targets.entries()) {
      if (existing[i]) {
        await target.users.updateOne(
          { _id: existing[i]._id },
          { $set: { name: user.name, roles: user.roles, scram } },
        );
        results[target.name] = 'updated';
      } else {
        await target.users.insertOne({
          _id: new ObjectId(hex),
          email,
          name: user.name,
          roles: user.roles,
          scram,
          addresses: [],
          createdAt: new Date(),
          lastLoginAt: null,
        });
        results[target.name] = 'created';
      }
    }
    report.push({ email, id: hex, results });
  }
  return report;
}

/**
 * Parse arguments.
 * @param {string[]} argv
 * @returns {{ target: 'both' | 'mongodb' | 'documentdb' }}
 * @throws {Error} For an unknown flag or target.
 */
export function parseSeedArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { target: { type: 'string' } },
    strict: true,
  });
  const target = values.target ?? 'both';
  if (target !== 'both' && target !== 'mongodb' && target !== 'documentdb') {
    throw new Error(`--target must be both, mongodb or documentdb, got "${target}"`);
  }
  return { target };
}

/**
 * Run the seeder from the command line.
 * @param {string[]} argv
 * @returns {Promise<number>} Exit code: 0 on success, 1 on failure, 2 on bad usage.
 */
export async function run(argv) {
  const ui = createUi();
  let args;
  try {
    args = parseSeedArgs(argv);
  } catch (err) {
    ui.error(/** @type {Error} */ (err).message);
    return 2;
  }
  /** @type {MongoClient[]} */
  const clients = [];
  try {
    const config = loadConfig();
    const names =
      args.target === 'both' ? /** @type {const} */ (['mongodb', 'documentdb']) : [args.target];
    const targets = [];
    for (const name of names) {
      const settings = getTargetSettings(config, name);
      const client = new MongoClient(settings.uri, settings.clientOptions);
      clients.push(client);
      await client.connect();
      const users = client.db(settings.dbName).collection('users');
      await users.createIndex({ email: 1 }, { unique: true, name: 'email_1' });
      targets.push({
        name,
        users: /** @type {UsersCollection} */ (/** @type {unknown} */ (users)),
      });
    }
    const report = await seedUsers({
      targets,
      iterations: config.SCRAM_ITERATIONS,
      users: [
        {
          email: config.ADMIN_EMAIL,
          name: 'Admin',
          roles: ['admin'],
          password: config.ADMIN_PASSWORD,
        },
        {
          email: config.BENCH_USER_EMAIL,
          name: 'Benchmark user',
          roles: ['admin'],
          password: config.BENCH_USER_PASSWORD,
        },
      ],
    });
    ui.table(
      ['Email', 'Id', ...names],
      report.map((r) => [r.email, r.id, ...names.map((n) => r.results[n])]),
    );
    return 0;
  } catch (err) {
    ui.error(/** @type {Error} */ (err).message);
    return 1;
  } finally {
    await Promise.allSettled(clients.map((c) => c.close()));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = await run(process.argv.slice(2));
}
