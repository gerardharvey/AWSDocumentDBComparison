// @ts-check
// Builds the Fastify application. Dependencies are injected so tests never mock modules.
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { AppError, registerErrorHandling } from './errors.js';
import { timingStorage, newTimings, withTiming, serverTimingHeader } from './timing.js';
import { registerRoutes } from './routes/index.js';

/**
 * Embeds free-text queries for vector search.
 * @typedef {object} QueryEmbedder
 * @property {(text: string) => Promise<number[]>} embedQuery Vector for a search query (input_type "query").
 */

/**
 * @typedef {object} UserClaims
 * @property {string} sub User id.
 * @property {string} email
 * @property {('customer' | 'admin')[]} roles
 */

/**
 * Build the API.
 * Decorates the app with `data` (the data layer, timed per request), `embedder` (timed), `config`,
 * `authenticate` (401 without a valid bearer token) and `requireAdmin` (403 unless the user has the admin role).
 * Every response carries `X-Data-Layer` and `Server-Timing: db;dur=<ms>` (plus `embed;dur=<ms>` when Voyage was called).
 * @param {object} deps
 * @param {Readonly<import('@poc/config').Config>} deps.config Validated configuration.
 * @param {import('@poc/data-layer-core').DataLayer} deps.dataLayer A connected data layer.
 * @param {QueryEmbedder} deps.embedder
 * @returns {Promise<import('fastify').FastifyInstance>} A ready-to-inject app (call `app.ready()` or `app.listen()`).
 * @throws {Error} When the data layer cannot describe itself.
 */
export async function buildApp({ config, dataLayer, embedder }) {
  const dataLayerInfo = await dataLayer.describe();
  const layerName = dataLayerInfo.name;
  const app = Fastify({
    logger: config.LOG_LEVEL === 'silent' ? false : { level: config.LOG_LEVEL },
    bodyLimit: 1_048_576,
    routerOptions: { maxParamLength: 200 },
    // Reject unknown fields where a schema says additionalProperties:false, instead of silently dropping them.
    // Query strings still get type coercion (page=2 arrives as a string).
    ajv: { customOptions: { removeAdditional: false, coerceTypes: 'array' } },
  });

  registerErrorHandling(app);
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: config.CORS_ORIGIN });
  await app.register(jwt, {
    secret: config.JWT_SECRET,
    sign: { expiresIn: config.JWT_TTL_SECONDS },
  });
  // Rate limiting is opt-in per route (only /api/auth/* sets `config.rateLimit`), so benchmarks are never throttled.
  await app.register(rateLimit, { global: false });
  if (config.SWAGGER_ENABLED) {
    await app.register(swagger, {
      openapi: {
        info: {
          title: 'Retail eCommerce PoC API',
          version: '0.1.0',
          description: `Data layer: ${layerName}`,
        },
        components: {
          securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
        },
      },
    });
    await app.register(swaggerUi, { routePrefix: '/docs' });
  }

  app.decorate('config', config);
  app.decorate('dataLayerInfo', dataLayerInfo);
  app.decorate('data', withTiming(dataLayer, 'dbMs'));
  app.decorate('embedder', withTiming(embedder, 'embedMs'));
  app.decorateRequest('timings', undefined);

  app.addHook('onRequest', (request, _reply, done) => {
    const timings = newTimings();
    request.timings = timings;
    timingStorage.run(timings, done);
  });
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Data-Layer', layerName);
    reply.header('Server-Timing', serverTimingHeader(request.timings ?? newTimings()));
    return payload;
  });

  app.decorate('authenticate', async (/** @type {import('fastify').FastifyRequest} */ request) => {
    try {
      await request.jwtVerify();
    } catch {
      throw new AppError('UNAUTHORIZED', 401, 'Authentication required');
    }
  });
  app.decorate('requireAdmin', async (/** @type {import('fastify').FastifyRequest} */ request) => {
    await /** @type {any} */ (app).authenticate(request);
    const user = /** @type {UserClaims} */ (/** @type {any} */ (request).user);
    if (!user.roles?.includes('admin')) throw new AppError('FORBIDDEN', 403, 'Admin role required');
  });

  await registerRoutes(app);
  return app;
}
