import path from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { DatabaseClient } from './client.js';

export function runMigrations(client: DatabaseClient, migrationsFolder = path.resolve('drizzle')) {
  migrate(client.db, { migrationsFolder });
}
