// @ts-check
// Auth routes: registration and the two-step SCRAM-SHA-256 login (see docs/auth.md).
// Passwords, proofs, keys and tokens are never logged. Every login failure is the same generic 401.
import {
  deriveCredentials,
  randomBytes,
  randomNonce,
  toBase64,
  hmac,
  buildServerFirst,
  buildAuthMessage,
  buildClientFinalWithoutProof,
  parseServerFirst,
  clientFirstBare,
  verifyClientProof,
  serverSignature,
} from '@poc/scram';
import { AppError } from '../errors.js';
import { errorResponses } from '../schemas.js';
import { normalizeEmail, publicUser, userSchema } from '../auth-user.js';

const CHALLENGE_TTL_MS = 60_000;
const SALT_BYTES = 16;
/** Default limit for each /api/auth/* route: generous, but stops password guessing at speed. */
export const DEFAULT_AUTH_RATE_LIMIT = { max: 300, timeWindow: '1 minute' };

const generic401 = () => new AppError('UNAUTHORIZED', 401, 'Invalid credentials');

/**
 * Salt returned for an email with no account: stable for the same email and unguessable without JWT_SECRET,
 * so the response does not reveal whether the account exists.
 * @param {string} secret
 * @param {string} email
 * @returns {Promise<string>} Base64.
 */
export async function fakeSalt(secret, email) {
  return toBase64((await hmac(secret, email)).slice(0, SALT_BYTES));
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {{ rateLimit?: { max: number, timeWindow: string | number } }} [options] Override the rate limit (tests).
 * @returns {Promise<void>}
 */
export default async function routes(app, options = {}) {
  const rateLimit = { ...DEFAULT_AUTH_RATE_LIMIT, ...options.rateLimit };
  const route = { config: { rateLimit } };

  app.post(
    '/api/auth/register',
    {
      ...route,
      schema: {
        tags: ['auth'],
        summary: 'Register a customer account',
        body: {
          type: 'object',
          required: ['email', 'password', 'name'],
          properties: {
            email: { type: 'string', minLength: 3, maxLength: 254 },
            password: { type: 'string', minLength: 12, maxLength: 256 },
            name: { type: 'string', minLength: 1, maxLength: 100 },
          },
        },
        response: { 201: userSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const { email, password, name } =
        /** @type {{ email: string, password: string, name: string }} */ (request.body);
      const scram = await deriveCredentials(
        password,
        randomBytes(SALT_BYTES),
        app.config.SCRAM_ITERATIONS,
      );
      const user = await app.data.users.create({
        email: normalizeEmail(email),
        name: name.trim(),
        roles: ['customer'],
        scram,
      });
      return reply.code(201).send(publicUser(user));
    },
  );

  app.post(
    '/api/auth/scram/start',
    {
      ...route,
      schema: {
        tags: ['auth'],
        summary: 'SCRAM client-first: returns the server-first fields',
        body: {
          type: 'object',
          required: ['email', 'clientNonce'],
          properties: {
            email: { type: 'string', minLength: 3, maxLength: 254 },
            clientNonce: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[^,\\s]+$' },
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['challengeId', 'serverNonce', 'salt', 'iterations'],
            properties: {
              challengeId: { type: 'string' },
              serverNonce: { type: 'string' },
              salt: { type: 'string' },
              iterations: { type: 'integer' },
            },
          },
          ...errorResponses,
        },
      },
    },
    async (request) => {
      const body = /** @type {{ email: string, clientNonce: string }} */ (request.body);
      const email = normalizeEmail(body.email);
      const user = await app.data.users.findByEmail(email);
      const salt = user?.scram.salt ?? (await fakeSalt(app.config.JWT_SECRET, email));
      const iterations = user?.scram.iterations ?? app.config.SCRAM_ITERATIONS;
      const combinedNonce = body.clientNonce + randomNonce();
      const challengeId = globalThis.crypto.randomUUID();
      await app.data.authChallenges.create({
        _id: challengeId,
        email,
        clientFirstBare: clientFirstBare(email, body.clientNonce),
        serverFirst: buildServerFirst({ nonce: combinedNonce, salt, iterations }),
        expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
      });
      return { challengeId, serverNonce: combinedNonce, salt, iterations };
    },
  );

  app.post(
    '/api/auth/scram/finish',
    {
      ...route,
      schema: {
        tags: ['auth'],
        summary: 'SCRAM client-final: verifies the proof, returns the server signature and a JWT',
        body: {
          type: 'object',
          required: ['challengeId', 'clientFinalWithoutProof', 'clientProof'],
          properties: {
            challengeId: { type: 'string', minLength: 1, maxLength: 100 },
            clientFinalWithoutProof: { type: 'string', minLength: 1, maxLength: 400 },
            clientProof: { type: 'string', minLength: 1, maxLength: 200 },
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['serverSignature', 'token', 'user'],
            properties: {
              serverSignature: { type: 'string' },
              token: { type: 'string' },
              user: userSchema,
            },
          },
          ...errorResponses,
        },
      },
    },
    async (request) => {
      const body =
        /** @type {{ challengeId: string, clientFinalWithoutProof: string, clientProof: string }} */ (
          request.body
        );
      // Single use: consume deletes the challenge whether or not the proof turns out to be valid.
      const challenge = await app.data.authChallenges.consume(body.challengeId);
      if (!challenge) throw generic401();
      const user = await app.data.users.findByEmail(challenge.email);

      let nonce = '';
      try {
        nonce = parseServerFirst(challenge.serverFirst).nonce;
      } catch {
        throw generic401();
      }
      const finalWithoutProof = buildClientFinalWithoutProof(nonce);
      const authMessage = buildAuthMessage(
        challenge.clientFirstBare,
        challenge.serverFirst,
        finalWithoutProof,
      );
      // For an unknown email, check against a dummy key so the work is the same, then fail.
      const stored =
        user?.scram.storedKey ?? toBase64(await hmac(app.config.JWT_SECRET, 'no-such-user'));
      const proofOk = await verifyClientProof({
        storedKey: stored,
        authMessage,
        clientProof: body.clientProof,
      });
      const nonceOk = body.clientFinalWithoutProof === finalWithoutProof;
      if (!user || !proofOk || !nonceOk) throw generic401();

      await app.data.users.update(user._id, { lastLoginAt: new Date() });
      return {
        serverSignature: await serverSignature(user.scram.serverKey, authMessage),
        token: app.jwt.sign({ sub: user._id, email: user.email, roles: user.roles }),
        user: publicUser(user),
      };
    },
  );
}
