import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

export type DatabaseClient = ReturnType<typeof createDb>;

export function createDb(filename: string) {
  const sqlite = new Database(filename);
  sqlite.pragma('foreign_keys = ON');
  if (filename !== ':memory:') {
    sqlite.pragma('journal_mode = WAL');
  }
  const db = drizzle(sqlite, { schema });
  return { db, sqlite };
}
