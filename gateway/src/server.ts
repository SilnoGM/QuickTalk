import { promises as fs } from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.js';
import { parseConfig } from './config.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { startAuditCleanup } from './audit-cleanup.js';

const config = parseConfig(process.env);

await fs.mkdir(path.dirname(path.resolve(config.databasePath)), { recursive: true });
const client = createDb(config.databasePath);
runMigrations(client);

const app = buildApp({
  config,
  db: client.db,
  logger: { level: config.nodeEnv === 'production' ? 'info' : 'debug' }
});

const stopAuditCleanup = startAuditCleanup(client.db, app.log);

const close = async () => {
  stopAuditCleanup();
  await app.close();
  client.sqlite.close();
  process.exit(0);
};
process.on('SIGINT', close);
process.on('SIGTERM', close);

await app.listen({ host: config.host, port: config.port });
app.log.info({ host: config.host, port: config.port }, 'quicktalk gateway started');
