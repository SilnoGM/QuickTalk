import { createHash, randomUUID } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import type { AppConfig } from '../config.js';
import { AppError } from '../errors.js';

export type AccessClaims = {
  sub: string;
  role: 'user' | 'admin';
  deviceId: string;
  tokenVersion: number;
};

export type RefreshClaims = {
  sub: string;
  deviceId: string;
};

function secretKey(config: AppConfig) {
  return new TextEncoder().encode(config.jwtSecret);
}

export async function createAccessToken(
  config: AppConfig,
  input: { userId: string; role: 'user' | 'admin'; deviceId: string; tokenVersion: number }
): Promise<string> {
  return new SignJWT({
    typ: 'access',
    role: input.role,
    device_id: input.deviceId,
    ver: input.tokenVersion
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.userId)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + config.accessTokenTtlSeconds)
    .sign(secretKey(config));
}

export async function verifyAccessToken(config: AppConfig, token: string): Promise<AccessClaims> {
  try {
    const { payload } = await jwtVerify(token, secretKey(config), { clockTolerance: 5 });
    if (
      payload.typ !== 'access' ||
      typeof payload.sub !== 'string' ||
      (payload.role !== 'user' && payload.role !== 'admin') ||
      typeof payload.device_id !== 'string' ||
      typeof payload.ver !== 'number'
    ) {
      throw new Error('invalid access claims');
    }
    return {
      sub: payload.sub,
      role: payload.role,
      deviceId: payload.device_id,
      tokenVersion: payload.ver
    };
  } catch {
    throw new AppError(401, 'AUTH_REQUIRED', '登录状态已失效');
  }
}

export async function createRefreshToken(
  config: AppConfig,
  input: { userId: string; deviceId: string }
): Promise<{ token: string; expiresAt: Date }> {
  const expiresAt = new Date(Date.now() + config.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
  const token = await new SignJWT({ typ: 'refresh', device_id: input.deviceId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.userId)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(secretKey(config));
  return { token, expiresAt };
}

export async function verifyRefreshToken(config: AppConfig, token: string): Promise<RefreshClaims> {
  try {
    const { payload } = await jwtVerify(token, secretKey(config), { clockTolerance: 5 });
    if (payload.typ !== 'refresh' || typeof payload.sub !== 'string' || typeof payload.device_id !== 'string') {
      throw new Error('invalid refresh claims');
    }
    return { sub: payload.sub, deviceId: payload.device_id };
  } catch {
    throw new AppError(401, 'AUTH_REQUIRED', '登录状态已失效');
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
