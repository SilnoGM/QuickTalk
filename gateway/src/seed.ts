import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { userRoots, users } from './db/schema.js';
import { hashPassword } from './auth/password.js';

const envSchema = z.object({
  DATABASE_PATH: z.string().min(1).default('./data/quicktalk.db'),
  NAS_USERS_ROOT: z.string().min(1),
  INITIAL_PASSWORD: z.string().min(6, 'INITIAL_PASSWORD 至少 6 位'),
  SEED_ADMINS: z.string().default('SilnoGM,admin2')
});

const env = envSchema.parse(process.env);
const withDemo = process.argv.includes('--demo');

await fs.mkdir(path.dirname(path.resolve(env.DATABASE_PATH)), { recursive: true });
const client = createDb(env.DATABASE_PATH);
runMigrations(client);

const passwordHash = await hashPassword(env.INITIAL_PASSWORD);
const now = new Date().toISOString();

function ensureUser(input: {
  username: string;
  displayName: string;
  role: 'user' | 'admin';
}) {
  const existing = client.db.select().from(users).where(eq(users.username, input.username)).get();
  if (existing) {
    console.log(`skip user ${input.username} (exists)`);
    return existing;
  }
  const user = {
    id: randomUUID(),
    username: input.username,
    displayName: input.displayName,
    passwordHash,
    role: input.role,
    status: 'active' as const,
    mustChangePassword: true,
    createdAt: now,
    updatedAt: now
  };
  client.db.insert(users).values(user).run();
  console.log(`created user ${input.username} (${input.role})`);
  return user;
}

for (const username of env.SEED_ADMINS.split(',').map((item) => item.trim()).filter(Boolean)) {
  ensureUser({ username, displayName: username, role: 'admin' });
}

if (withDemo) {
  const demo = ensureUser({ username: 'zhangsan', displayName: '张三', role: 'user' });
  const root = client.db.select().from(userRoots).where(eq(userRoots.userId, demo.id)).get();
  if (!root) {
    client.db.insert(userRoots)
      .values({
        id: randomUUID(),
        userId: demo.id,
        relativePath: 'zhangsan',
        quotaBytes: 10 * 1024 * 1024 * 1024,
        createdAt: now,
        updatedAt: now
      })
      .run();
    console.log('mapped zhangsan -> zhangsan');
  } else {
    console.log(`skip root for ${demo.username} (exists)`);
  }
}

client.sqlite.close();
console.log('seed done；演示目录需另行创建');
