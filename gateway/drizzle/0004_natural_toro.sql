CREATE TABLE `phrase_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `phrase_folders_owner_name_unq` ON `phrase_folders` (`owner_id`,`name`);--> statement-breakpoint
CREATE TABLE `phrase_tag_links` (
	`phrase_id` text NOT NULL,
	`tag_id` text NOT NULL,
	FOREIGN KEY (`phrase_id`) REFERENCES `phrases`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `phrase_tags`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `phrase_tag_links_unq` ON `phrase_tag_links` (`phrase_id`,`tag_id`);--> statement-breakpoint
CREATE TABLE `phrase_tags` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `phrase_tags_owner_name_unq` ON `phrase_tags` (`owner_id`,`normalized_name`);--> statement-breakpoint
CREATE TABLE `phrases` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`folder_id` text,
	`title` text NOT NULL,
	`content` text NOT NULL,
	`is_favorite` integer DEFAULT false NOT NULL,
	`use_count` integer DEFAULT 0 NOT NULL,
	`last_used_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`folder_id`) REFERENCES `phrase_folders`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `phrases_owner_folder_idx` ON `phrases` (`owner_id`,`folder_id`,`deleted_at`);--> statement-breakpoint
CREATE INDEX `phrases_owner_favorite_idx` ON `phrases` (`owner_id`,`is_favorite`);