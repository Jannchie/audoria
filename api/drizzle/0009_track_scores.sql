CREATE TABLE `track_scores` (
	`id` text PRIMARY KEY NOT NULL,
	`track_id` text NOT NULL,
	`name` text NOT NULL,
	`format` text NOT NULL,
	`source` text NOT NULL,
	`parts` text NOT NULL,
	`sync` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `track_scores_track_idx` ON `track_scores` (`track_id`);