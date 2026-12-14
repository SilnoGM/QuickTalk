import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyServerOptions } from 'fastify';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import type { AppConfig } from './config.js';
import type { AppDb } from './db/types.js';
import { registerErrorHandler } from './errors.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerFileRoutes } from './files/routes.js';
import { registerFileActionRoutes } from './files/actions.js';
import { registerPhraseRoutes } from './phrases/routes.js';
import { registerPhraseImageRoutes } from './phrases/images.js';
import { registerFolderActionRoutes } from './files/folder-actions.js';
import { registerAdminRoutes } from './admin/routes.js';
import { registerDownloadRoutes } from './downloads.js';
import { APP_VERSION } from './version.js';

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
    version: APP_VERSION,
    time: new Date().toISOString()
  }));

  app.register(multipart, {
    limits: {
      fileSize: config.maxUploadBytes,
      files: 1,
      fields: 10
    }
  });

  const adminDist = config.adminDistPath ? path.resolve(config.adminDistPath) : null;
  if (adminDist && existsSync(path.join(adminDist, 'index.html'))) {
    app.register(fastifyStatic, {
      root: adminDist,
      prefix: '/admin/',
      wildcard: false
    });
    app.get('/admin', async (_request, reply) => reply.redirect('/admin/'));
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && request.url.startsWith('/admin')) {
        return reply.sendFile('index.html');
      }
      return reply.status(404).send({ code: 'NOT_FOUND', message: '接口不存在' });
    });
  }

  // 内网官网：构建产物打进镜像，由网关在根路径 / 提供。
  // decorateReply 关闭，避免和 /admin/ 的 sendFile 装饰冲突。
  const siteDist = config.siteDistPath ? path.resolve(config.siteDistPath) : null;
  if (siteDist && existsSync(path.join(siteDist, 'index.html'))) {
    app.register(fastifyStatic, {
      root: siteDist,
      prefix: '/',
      wildcard: false,
      decorateReply: false
    });
  }

  // 桌面端更新包由管理员放到 NAS 的 updates 目录，网关只读提供 /updates/。
  // 关闭缓存，避免客户端拿到过期的 latest*.yml 清单。
  const updatesDir = config.updatesDir ? path.resolve(config.updatesDir) : null;
  if (updatesDir && existsSync(updatesDir)) {
    app.register(fastifyStatic, {
      root: updatesDir,
      prefix: '/updates/',
      index: false,
      cacheControl: false,
      decorateReply: false
    });
  }

  // 官网下载按钮始终指向更新源里的最新版安装包。
  registerDownloadRoutes(app, config);

  app.register(
    async (instance) => {
      registerAuthRoutes(instance, config, db);
      registerFileRoutes(instance, config, db);
      registerFileActionRoutes(instance, config, db);
      registerFolderActionRoutes(instance, config, db);
      registerPhraseRoutes(instance, config, db);
      registerPhraseImageRoutes(instance, config, db);
      registerAdminRoutes(instance, config, db);
    },
    { prefix: '/api/v1' }
  );

  return app;
}
