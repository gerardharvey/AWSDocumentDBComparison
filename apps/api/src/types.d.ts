import 'fastify';
import type { DataLayer } from '@poc/data-layer-core';
import type { Timings } from './timing.js';
import type { QueryEmbedder, UserClaims } from './app.js';

declare module 'fastify' {
  interface FastifyInstance {
    config: Readonly<import('@poc/config').Config>;
    data: DataLayer;
    dataLayerInfo: { name: string; serverVersion: string };
    embedder: QueryEmbedder;
    authenticate: (request: FastifyRequest) => Promise<void>;
    requireAdmin: (request: FastifyRequest) => Promise<void>;
  }
  interface FastifyRequest {
    timings?: Timings;
  }
}
declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: UserClaims;
    user: UserClaims;
  }
}
