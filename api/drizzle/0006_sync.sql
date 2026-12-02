CREATE TABLE `applied_ops` (
	`op_id` text PRIMARY KEY NOT NULL,
	`applied_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `changes` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity` text NOT NULL,
	`entity_id` text NOT NULL,
	`deleted` integer DEFAULT 0 NOT NULL,
	`fields` text,
	`changed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `changes_entity_idx` ON `changes` (`entity`,`entity_id`);--> statement-breakpoint
CREATE TABLE `devices` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE INDEX `devices_token_hash_idx` ON `devices` (`token_hash`);--> statement-breakpoint
CREATE TABLE `offline_pins` (
	`entity` text NOT NULL,
	`entity_id` text NOT NULL,
	`pinned_at` integer NOT NULL,
	PRIMARY KEY(`entity`, `entity_id`)
);
--> statement-breakpoint
CREATE TABLE `sync_state` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `tracks` ADD `audio_sha256` text;--> statement-breakpoint
ALTER TABLE `tracks` ADD `cover_sha256` text;--> statement-breakpoint
ALTER TABLE `tracks` ADD `cover_thumb_sha256` text;--> statement-breakpoint
ALTER TABLE `tracks` ADD `cover_mask_sha256` text;--> statement-breakpoint
ALTER TABLE `tracks` ADD `vocals_sha256` text;--> statement-breakpoint
CREATE INDEX `tracks_audio_sha256_idx` ON `tracks` (`audio_sha256`);