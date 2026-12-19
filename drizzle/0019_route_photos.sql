CREATE TABLE IF NOT EXISTS `route_photos` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`club_id` text,
	`event_id` integer,
	`route_name` text NOT NULL,
	`owner_id` text,
	`owner_name` text,
	`owner_role` text,
	`guide_name` text,
	`r2_key` text NOT NULL,
	`captured_at` text NOT NULL,
	`latitude` real NOT NULL,
	`longitude` real NOT NULL,
	`accuracy` integer NOT NULL DEFAULT 0,
	`altitude` integer,
	`x` real NOT NULL DEFAULT 50,
	`y` real NOT NULL DEFAULT 50,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `route_photos_user_route_idx` ON `route_photos` (`user_id`, `route_name`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `route_photos_event_idx` ON `route_photos` (`event_id`);
