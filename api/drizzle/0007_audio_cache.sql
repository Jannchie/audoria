CREATE TABLE `audio_cache` (
	`track_id` text PRIMARY KEY NOT NULL,
	`size` integer NOT NULL,
	`cached_at` integer NOT NULL,
	`last_used_at` integer NOT NULL
);
