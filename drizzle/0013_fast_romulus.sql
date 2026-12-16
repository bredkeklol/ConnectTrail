ALTER TABLE `saved_routes` ADD `route_key` text;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `activity` text DEFAULT 'walk' NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `route_mode` text DEFAULT 'recorded' NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `status` text DEFAULT 'completed' NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `start_name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `end_name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `notes` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `step_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_routes` ADD `metadata_json` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `saved_routes_owner_key_idx` ON `saved_routes` (`club_id`,`route_key`);