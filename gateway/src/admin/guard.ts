import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { createAuthGuard } from '../auth/guard.js';

export function createAdminGuard(config: AppConfig, db: AppDb) {
  const authGuard = createAuthGuard(config, db);
  return function adminGuard(options: { allowWhenPasswordChange?: boolean } = {}) {
    const authenticate = authGuard(options);
    return async function guard(request: FastifyRequest, reply: FastifyReply) {
      await authenticate(request, reply);
      if (request.auth?.user.role !== 'admin') {
        throw new AppError(403, 'FORBIDDEN', '需要管理员权限');
      }
    };
  };
}
