import Fastify, { type FastifyServerOptions } from 'fastify';
import type { AppConfig } from './config.js';
import type { AppDb } from './db/types.js';
import { registerErrorHandler } from './errors.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerFileRoutes } from './files/routes.js';

export type BuildAppOptions = {
  config: AppConfig;
  db: AppDb;
  logger?: FastifyServerOptions['logger'];
};

export function buildApp({ config, db, logger = false }: BuildAppOptions) {
  // 网关只经 Caddy 访问；信任代理头，审计才能记录真实客户端 IP。
  const app = Fastify({ logger, trustProxy: true });
  registerErrorHandler(app);

  app.get('/health', async () => ({
    status: 'ok',
    version: '0.1.0',
    time: new Date().toISOString()
  }));

  app.register(
    async (instance) => {
      registerAuthRoutes(instance, config, db);
      registerFileRoutes(instance, config, db);
    },
    { prefix: '/api/v1' }
  );

  return app;
}
