ALTER TABLE `saved_routes` ADD `moving_duration_seconds` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `min_elevation_m` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `max_elevation_m` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `average_speed_kmh` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `max_speed_kmh` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `route_type` text DEFAULT 'Tek yön' NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `elevation_profile_json` text DEFAULT '[]' NOT NULL;