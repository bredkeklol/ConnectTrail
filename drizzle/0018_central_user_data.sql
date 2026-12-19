CREATE TABLE IF NOT EXISTS `user_preferences` (
	`user_id` text PRIMARY KEY NOT NULL,
	`payload_json` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `club_settings` (
	`club_id` text PRIMARY KEY NOT NULL,
	`payload_json` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `member_health` (
	`user_id` text NOT NULL,
	`event_id` integer NOT NULL,
	`payload_ciphertext` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `event_id`)
);
