CREATE TABLE `live_event_settings` (
	`event_id` integer PRIMARY KEY NOT NULL,
	`club_id` text NOT NULL,
	`off_route_limit_m` integer DEFAULT 40 NOT NULL,
	`data_send_interval_s` integer DEFAULT 40 NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `live_route_tracks` (
	`event_id` integer PRIMARY KEY NOT NULL,
	`club_id` text NOT NULL,
	`started_at` integer NOT NULL,
	`points_json` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `live_safety_alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` integer NOT NULL,
	`club_id` text NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`latitude` real NOT NULL,
	`longitude` real NOT NULL,
	`distance_m` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `live_safety_alerts_event_created` ON `live_safety_alerts` (`event_id`,`created_at`);