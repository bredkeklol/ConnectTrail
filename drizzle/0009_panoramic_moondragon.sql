CREATE TABLE `live_walkers` (
	`event_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`latitude` real NOT NULL,
	`longitude` real NOT NULL,
	`avatar_key` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`event_id`, `user_id`)
);
