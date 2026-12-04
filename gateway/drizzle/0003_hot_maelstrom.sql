CREATE TABLE `files` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`relative_path` text NOT NULL,
	`parent_path` text NOT NULL,
	`name` text NOT NULL,
	`ext` text NOT NULL,
	`kind` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`mtime` text NOT NULL,
	`width` integer,
	`height` integer,
	`duration_ms` integer,
	`thumb_status` text DEFAULT 'pending' NOT NULL,
	`indexed_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `files_user_path_unq` ON `files` (`user_id`,`relative_path`);--> statement-breakpoint
CREATE INDEX `files_user_parent_idx` ON `files` (`user_id`,`parent_path`,`deleted_at`);--> statement-breakpoint
CREATE INDEX `files_user_kind_idx` ON `files` (`user_id`,`kind`,`mtime`);--> statement-breakpoint
CREATE TABLE `folders` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`relative_path` text NOT NULL,
	`parent_path` text NOT NULL,
	`name` text NOT NULL,
	`mtime` text NOT NULL,
	`indexed_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `folders_user_path_unq` ON `folders` (`user_id`,`relative_path`);--> statement-breakpoint
CREATE INDEX `folders_user_parent_idx` ON `folders` (`user_id`,`parent_path`,`deleted_at`);