import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { AppDb } from '../db/types.js';
import { devices, users } from '../db/schema.js';
import { AppError } from '../errors.js';
import { verifyAccessToken } from './tokens.js';

export type AuthContext = {
  user: typeof users.$inferSelect;
  deviceId: string;
};

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

type GuardOptions = {
  allowWhenPasswordChange?: boolean;
};

export function createAuthGuard(config: AppConfig, db: AppDb) {
  return function authGuard(options: GuardOptions = {}) {
    return async function authenticate(request: FastifyRequest, _reply: FastifyReply) {
      const header = request.headers.authorization;
      if (!header?.startsWith('Bearer ')) {
        throw new AppError(401, 'AUTH_REQUIRED', '请先登录');
      }

      const claims = await verifyAccessToken(config, header.slice('Bearer '.length));
      const user = db.select().from(users).where(eq(users.id, claims.sub)).get();
      if (!user || user.status !== 'active' || user.tokenVersion !== claims.tokenVersion) {
        throw new AppError(401, 'AUTH_REQUIRED', '登录状态已失效');
      }

      const device = db
        .select()
        .from(devices)
        .where(and(eq(devices.id, claims.deviceId), eq(devices.userId, user.id), isNull(devices.revokedAt)))
        .get();
      if (!device) {
        throw new AppError(401, 'DEVICE_REVOKED', '本机登录已失效，请重新登录');
      }

      if (user.mustChangePassword && !options.allowWhenPasswordChange) {
        throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', '首次登录请先修改密码');
      }

      request.auth = { user, deviceId: device.id };
    };
  };
}
