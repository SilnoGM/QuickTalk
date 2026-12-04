import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { and, eq, isNull, like, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { writeAudit } from '../audit.js';
import { files, folders } from '../db/schema.js';
import type { AppDb } from '../db/types.js';
import { AppError } from '../errors.js';
import { createAuthGuard } from '../auth/guard.js';
import { assertInsideRoot } from './paths.js';
import { parentPathOf, resolveDirectory, userRootRealPath } from './fs.js';
import { indexDirectory } from './indexer.js';
import { safeEntryName } from './naming.js';

const createSchema = z.object({
  path: z.string().optional(),
  name: z.string().trim().min(1).max(180)
});

const renameSchema = z.object({
  path: z.string().min(1),
  name: z.string().trim().min(1).max(180)
});

function updateDescendantPaths(
  db: AppDb,
  userId: string,
  oldPath: string,
  newPath: string
) {
  const fileRows = db
    .select()
    .from(files)
    .where(and(eq(files.userId, userId), or(eq(files.relativePath, oldPath), like(files.relativePath, `${oldPath}/%`))))
    .all();
  const folderRows = db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.userId, userId),
        or(eq(folders.relativePath, oldPath), like(folders.relativePath, `${oldPath}/%`))
      )
    )
    .all();

  db.transaction((tx) => {
    for (const row of fileRows) {
      if (row.relativePath !== oldPath && !row.relativePath.startsWith(`${oldPath}/`)) continue;
      const next = row.relativePath === oldPath ? newPath : newPath + row.relativePath.slice(oldPath.length);
      tx.update(files)
        .set({ relativePath: next, parentPath: parentPathOf(next) })
        .where(eq(files.id, row.id))
        .run();
    }
    for (const row of folderRows) {
      if (row.relativePath !== oldPath && !row.relativePath.startsWith(`${oldPath}/`)) continue;
      const next = row.relativePath === oldPath ? newPath : newPath + row.relativePath.slice(oldPath.length);
      tx.update(folders)
        .set({ relativePath: next, parentPath: parentPathOf(next) })
        .where(eq(folders.id, row.id))
        .run();
    }
  });
}

export function registerFolderActionRoutes(app: FastifyInstance, config: AppConfig, db: AppDb) {
  const authGuard = createAuthGuard(config, db);

  app.post('/folders', { preHandler: authGuard() }, async (request, reply) => {
    const input = createSchema.parse(request.body);
    const userId = request.auth!.user.id;
    const rootReal = await userRootRealPath(config, db, userId);
    const parent = await resolveDirectory(rootReal, input.path ?? '');
    const name = safeEntryName(input.name.trim());
    const target = path.join(parent.realPath, name);
    assertInsideRoot(rootReal, target);

    try {
      await fs.mkdir(target);
    } catch (error) {
      if ((error as { code?: string }).code === 'EEXIST') {
        throw new AppError(409, 'CONFLICT', '同名文件夹已存在');
      }
      throw new AppError(500, 'FOLDER_CREATE_FAILED', '文件夹创建失败');
    }

    await indexDirectory(config, db, userId, parent.relative);
    const relative = parent.relative ? path.posix.join(parent.relative, name) : name;
    writeAudit(db, request, {
      actorId: userId,
      action: 'folder_create',
      targetType: 'folder',
      targetId: relative,
      metadata: { path: relative }
    });
    return reply.status(201).send({ name, path: relative });
  });

  app.patch('/folders', { preHandler: authGuard() }, async (request) => {
    const input = renameSchema.parse(request.body);
    const userId = request.auth!.user.id;
    const rootReal = await userRootRealPath(config, db, userId);
    const source = await resolveDirectory(rootReal, input.path);
    if (!source.relative) throw new AppError(400, 'PATH_INVALID', '不能重命名根目录');
    const name = safeEntryName(input.name.trim());
    const parent = parentPathOf(source.relative);
    const targetRelative = parent ? path.posix.join(parent, name) : name;
    const target = path.join(path.dirname(source.realPath), name);
    assertInsideRoot(rootReal, target);

    if (await fs.access(target).then(() => true).catch(() => false)) {
      throw new AppError(409, 'CONFLICT', '目标名称已存在');
    }
    try {
      await fs.rename(source.realPath, target);
    } catch {
      throw new AppError(500, 'FOLDER_RENAME_FAILED', '文件夹重命名失败');
    }

    updateDescendantPaths(db, userId, source.relative, targetRelative);
    await indexDirectory(config, db, userId, parent);
    writeAudit(db, request, {
      actorId: userId,
      action: 'folder_rename',
      targetType: 'folder',
      targetId: source.relative,
      metadata: { from: source.relative, to: targetRelative }
    });
    return { name, path: targetRelative };
  });

  app.delete('/folders', { preHandler: authGuard() }, async (request, reply) => {
    const query = z.object({ path: z.string().min(1) }).parse(request.query);
    const userId = request.auth!.user.id;
    const rootReal = await userRootRealPath(config, db, userId);
    const directory = await resolveDirectory(rootReal, query.path);
    if (!directory.relative) throw new AppError(400, 'PATH_INVALID', '不能删除根目录');

    const entries = await fs.readdir(directory.realPath);
    if (entries.length > 0) {
      throw new AppError(409, 'FOLDER_NOT_EMPTY', '文件夹不为空');
    }

    const trashDir = path.join(rootReal, '.quicktalk-trash');
    await fs.mkdir(trashDir, { recursive: true });
    const trashPath = path.join(trashDir, `folder-${randomUUID()}-${path.basename(directory.realPath)}`);
    assertInsideRoot(rootReal, trashPath);
    try {
      await fs.rename(directory.realPath, trashPath);
    } catch {
      throw new AppError(500, 'FOLDER_DELETE_FAILED', '文件夹删除失败');
    }

    db.update(folders)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(folders.userId, userId), eq(folders.relativePath, directory.relative), isNull(folders.deletedAt)))
      .run();
    await indexDirectory(config, db, userId, parentPathOf(directory.relative));
    writeAudit(db, request, {
      actorId: userId,
      action: 'folder_delete',
      targetType: 'folder',
      targetId: directory.relative,
      metadata: { path: directory.relative }
    });
    return reply.status(204).send();
  });
}
