import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = () => new Date().toISOString();

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull().unique(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ['user', 'admin'] }).notNull().default('user'),
    status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
    mustChangePassword: integer('must_change_password', { mode: 'boolean' })
      .notNull()
      .default(true),
    tokenVersion: integer('token_version').notNull().default(0),
    createdAt: text('created_at').notNull().$defaultFn(now),
    updatedAt: text('updated_at').notNull().$defaultFn(now)
  },
  (table) => [index('users_role_idx').on(table.role)]
);

export const devices = sqliteTable(
  'devices',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: text('platform', { enum: ['windows', 'macos', 'web'] }).notNull(),
    deviceId: text('device_id').notNull(),
    name: text('name').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    revokedAt: text('revoked_at'),
    createdAt: text('created_at').notNull().$defaultFn(now)
  },
  (table) => [
    index('devices_user_idx').on(table.userId),
    uniqueIndex('devices_user_device_unq').on(table.userId, table.deviceId)
  ]
);

export const refreshTokens = sqliteTable(
  'refresh_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    revokeReason: text('revoke_reason'),
    createdAt: text('created_at').notNull().$defaultFn(now)
  },
  (table) => [
    index('refresh_tokens_user_idx').on(table.userId),
    index('refresh_tokens_device_idx').on(table.deviceId)
  ]
);

export const userRoots = sqliteTable(
  'user_roots',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    relativePath: text('relative_path').notNull().unique(),
    quotaBytes: integer('quota_bytes').notNull(),
    createdAt: text('created_at').notNull().$defaultFn(now),
    updatedAt: text('updated_at').notNull().$defaultFn(now)
  },
  (table) => [index('user_roots_path_idx').on(table.relativePath)]
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull().$defaultFn(now)
  },
  (table) => [
    index('audit_logs_created_idx').on(table.createdAt),
    index('audit_logs_actor_idx').on(table.actorId),
    index('audit_logs_action_target_idx').on(table.action, table.targetId)
  ]
);

export type UserRow = typeof users.$inferSelect;
export type DeviceRow = typeof devices.$inferSelect;
export type UserRootRow = typeof userRoots.$inferSelect;

export const folders = sqliteTable(
  'folders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    relativePath: text('relative_path').notNull(),
    parentPath: text('parent_path').notNull(),
    name: text('name').notNull(),
    mtime: text('mtime').notNull(),
    indexedAt: text('indexed_at').notNull().$defaultFn(now),
    deletedAt: text('deleted_at')
  },
  (table) => [
    uniqueIndex('folders_user_path_unq').on(table.userId, table.relativePath),
    index('folders_user_parent_idx').on(table.userId, table.parentPath, table.deletedAt)
  ]
);

export const files = sqliteTable(
  'files',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    relativePath: text('relative_path').notNull(),
    parentPath: text('parent_path').notNull(),
    name: text('name').notNull(),
    ext: text('ext').notNull(),
    kind: text('kind', { enum: ['image', 'video', 'document', 'other'] }).notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    mtime: text('mtime').notNull(),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('duration_ms'),
    useCount: integer('use_count').notNull().default(0),
    lastUsedAt: text('last_used_at'),
    thumbStatus: text('thumb_status', { enum: ['pending', 'ready', 'failed'] })
      .notNull()
      .default('pending'),
    indexedAt: text('indexed_at').notNull().$defaultFn(now),
    deletedAt: text('deleted_at')
  },
  (table) => [
    uniqueIndex('files_user_path_unq').on(table.userId, table.relativePath),
    index('files_user_parent_idx').on(table.userId, table.parentPath, table.deletedAt),
    index('files_user_kind_idx').on(table.userId, table.kind, table.mtime)
  ]
);

export const phraseFolders = sqliteTable(
  'phrase_folders',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    parentId: text('parent_id'),
    sort: integer('sort').notNull().default(0),
    createdAt: text('created_at').notNull().$defaultFn(now)
  },
  (table) => [
    index('phrase_folders_owner_parent_idx').on(table.ownerId, table.parentId, table.sort),
    index('phrase_folders_owner_name_idx').on(table.ownerId, table.name)
  ]
);

export const phrases = sqliteTable(
  'phrases',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    folderId: text('folder_id').references(() => phraseFolders.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    content: text('content').notNull(),
    // 图文混排话术的有序块；纯文字话术保持 null，老数据无需回填。
    blocksJson: text('blocks_json'),
    isFavorite: integer('is_favorite', { mode: 'boolean' }).notNull().default(false),
    useCount: integer('use_count').notNull().default(0),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull().$defaultFn(now),
    updatedAt: text('updated_at').notNull().$defaultFn(now),
    deletedAt: text('deleted_at')
  },
  (table) => [
    index('phrases_owner_folder_idx').on(table.ownerId, table.folderId, table.deletedAt),
    index('phrases_owner_favorite_idx').on(table.ownerId, table.isFavorite)
  ]
);

export const phraseTags = sqliteTable(
  'phrase_tags',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    createdAt: text('created_at').notNull().$defaultFn(now)
  },
  (table) => [uniqueIndex('phrase_tags_owner_name_unq').on(table.ownerId, table.normalizedName)]
);

export const phraseTagLinks = sqliteTable(
  'phrase_tag_links',
  {
    phraseId: text('phrase_id')
      .notNull()
      .references(() => phrases.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => phraseTags.id, { onDelete: 'cascade' })
  },
  (table) => [uniqueIndex('phrase_tag_links_unq').on(table.phraseId, table.tagId)]
);

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull().$defaultFn(now)
});

export type PhraseRow = typeof phrases.$inferSelect;
export type PhraseFolderRow = typeof phraseFolders.$inferSelect;
export type PhraseTagRow = typeof phraseTags.$inferSelect;

export type FileRow = typeof files.$inferSelect;
export type FolderRow = typeof folders.$inferSelect;
