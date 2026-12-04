import type { FastifyRequest } from 'fastify';
import { auditLogs } from './db/schema.js';
import type { AppDb } from './db/types.js';

export type AuditInput = {
  actorId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
};

export function writeAudit(db: AppDb, request: FastifyRequest, input: AuditInput) {
  const metadata = {
    ...input.metadata,
    ip: request.ip,
    ua: request.headers['user-agent']?.slice(0, 512)
  };
  db.insert(auditLogs)
    .values({
      id: crypto.randomUUID(),
      actorId: input.actorId ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      metadataJson: JSON.stringify(metadata)
    })
    .run();
}
