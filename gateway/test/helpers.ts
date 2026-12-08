import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import { hashPassword } from '../src/auth/password.js';
import { createDb, type DatabaseClient } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { userRoots, users } from '../src/db/schema.js';

export type TestContext = {
  app: FastifyInstance;
  client: DatabaseClient;
  config: AppConfig;
  dir: string;
  usersRoot: string;
  initialPassword: string;
  close: () => Promise<void>;
  addUser: (input: {
    username: string;
    mustChangePassword?: boolean;
    root?: string;
    role?: 'user' | 'admin';
    quotaBytes?: number;
  }) => Promise<{ id: string; password: string }>;
  login: (input: {
    username: string;
    password: string;
    deviceId: string;
    platform?: 'windows' | 'macos';
  }) => Promise<{ statusCode: number; json: () => unknown }>;
};

export async function createTestContext(overrides: Partial<AppConfig> = {}): Promise<TestContext> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'quicktalk-gateway-'));
  const usersRoot = path.join(dir, 'users');
  await mkdir(usersRoot);

  const client = createDb(':memory:');
  runMigrations(client, path.resolve('drizzle'));

  const initialPassword = randomBytes(9).toString('base64url');
  const config: AppConfig = {
    nodeEnv: 'test',
    host: '127.0.0.1',
    port: 0,
    databasePath: ':memory:',
    nasUsersRoot: usersRoot,
    cacheDir: path.join(dir, 'cache'),
    maxUploadBytes: 5 * 1024 * 1024,
    initialPassword,
    jwtSecret: randomBytes(48).toString('base64url'),
    accessTokenTtlSeconds: 900,
    refreshTokenTtlDays: 7,
    ...overrides
  };
  const app = buildApp({ config, db: client.db });

  async function addUser(input: {
    username: string;
    mustChangePassword?: boolean;
    root?: string;
    role?: 'user' | 'admin';
    quotaBytes?: number;
  }) {
    const id = randomUUID();
    const password = randomBytes(12).toString('base64url');
    const now = new Date().toISOString();
    client.db
      .insert(users)
      .values({
        id,
        username: input.username,
        displayName: input.username,
        passwordHash: await hashPassword(password),
        role: input.role ?? 'user',
        status: 'active',
        mustChangePassword: input.mustChangePassword ?? false,
        createdAt: now,
        updatedAt: now
      })
      .run();

    if (input.root) {
      await mkdir(path.join(usersRoot, input.root), { recursive: true });
      client.db
        .insert(userRoots)
        .values({
          id: randomUUID(),
          userId: id,
          relativePath: input.root,
          quotaBytes: input.quotaBytes ?? 10 * 1024 * 1024 * 1024,
          createdAt: now,
          updatedAt: now
        })
        .run();
    }
    return { id, password };
  }

  async function login(input: {
    username: string;
    password: string;
    deviceId: string;
    platform?: 'windows' | 'macos';
  }) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'user-agent': 'QuickTalk-Test/0.1' },
      payload: {
        username: input.username,
        password: input.password,
        device_id: input.deviceId,
        device_name: '测试机',
        platform: input.platform ?? 'macos'
      }
    });
  }

  return {
    app,
    client,
    config,
    dir,
    usersRoot,
    initialPassword,
    addUser,
    login,
    async close() {
      await app.close();
      client.sqlite.close();
      await rm(dir, { recursive: true, force: true });
    }
  };
}

export function authHeader(token: string) {
  return { authorization: `Bearer ${token}` };
}

export function userRootFor(client: DatabaseClient, userId: string) {
  return client.db.select().from(userRoots).where(eq(userRoots.userId, userId)).get();
}
