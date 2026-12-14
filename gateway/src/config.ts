import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  DATABASE_PATH: z.string().min(1).default('./data/quicktalk.db'),
  NAS_USERS_ROOT: z.string().min(1),
  CACHE_DIR: z.string().min(1).default('./cache'),
  MAX_UPLOAD_BYTES: z.coerce.number().int().min(1024).default(500 * 1024 * 1024),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET 至少需要 32 个字符'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  INITIAL_PASSWORD: z.string().min(6).optional(),
  CADDY_CERT_PATH: z.string().min(1).optional(),
  ADMIN_DIST_PATH: z.string().min(1).optional(),
  SITE_DIST_PATH: z.string().min(1).optional(),
  UPDATES_DIR: z.string().min(1).optional()
});

export type AppConfig = {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  databasePath: string;
  nasUsersRoot: string;
  cacheDir: string;
  maxUploadBytes: number;
  jwtSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlDays: number;
  initialPassword?: string;
  caddyCertPath?: string;
  adminDistPath?: string;
  siteDistPath?: string;
  updatesDir?: string;
};

export function parseConfig(env: NodeJS.ProcessEnv): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`配置无效：${detail}`);
  }
  const value = parsed.data;
  return {
    nodeEnv: value.NODE_ENV,
    host: value.HOST,
    port: value.PORT,
    databasePath: value.DATABASE_PATH,
    nasUsersRoot: value.NAS_USERS_ROOT,
    cacheDir: value.CACHE_DIR,
    maxUploadBytes: value.MAX_UPLOAD_BYTES,
    jwtSecret: value.JWT_SECRET,
    accessTokenTtlSeconds: value.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlDays: value.REFRESH_TOKEN_TTL_DAYS,
    ...(value.INITIAL_PASSWORD ? { initialPassword: value.INITIAL_PASSWORD } : {}),
    ...(value.CADDY_CERT_PATH ? { caddyCertPath: value.CADDY_CERT_PATH } : {}),
    ...(value.ADMIN_DIST_PATH ? { adminDistPath: value.ADMIN_DIST_PATH } : {}),
    ...(value.SITE_DIST_PATH ? { siteDistPath: value.SITE_DIST_PATH } : {}),
    ...(value.UPDATES_DIR ? { updatesDir: value.UPDATES_DIR } : {})
  };
}
