DROP INDEX `phrase_folders_owner_name_unq`;--> statement-breakpoint
ALTER TABLE `phrase_folders` ADD `parent_id` text;--> statement-breakpoint
CREATE INDEX `phrase_folders_owner_parent_idx` ON `phrase_folders` (`owner_id`,`parent_id`,`sort`);--> statement-breakpoint
CREATE INDEX `phrase_folders_owner_name_idx` ON `phrase_folders` (`owner_id`,`name`);