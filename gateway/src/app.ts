import Fastify, { type FastifyServerOptions } from 'fastify';
import multipart from '@fastify/multipart';
import type { AppConfig } from './config.js';
import type { AppDb } from './db/types.js';
import { registerErrorHandler } from './errors.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerFileRoutes } from './files/routes.js';
import { registerFileActionRoutes } from './files/actions.js';
import { registerPhraseRoutes } from './phrases/routes.js';
import { registerFolderActionRoutes } from './files/folder-actions.js';
import { registerAdminRoutes } from './admin/routes.js';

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

  app.register(multipart, {
    limits: {
      fileSize: config.maxUploadBytes,
      files: 1,
      fields: 10
    }
  });

  app.register(
    async (instance) => {
      registerAuthRoutes(instance, config, db);
      registerFileRoutes(instance, config, db);
      registerFileActionRoutes(instance, config, db);
      registerFolderActionRoutes(instance, config, db);
      registerPhraseRoutes(instance, config, db);
      registerAdminRoutes(instance, config, db);
    },
    { prefix: '/api/v1' }
  );

  return app;
}
