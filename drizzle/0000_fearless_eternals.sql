CREATE TABLE `saved_routes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`club_id` text NOT NULL,
	`name` text NOT NULL,
	`completed_at` text NOT NULL,
	`distance_km` real NOT NULL,
	`duration_seconds` integer NOT NULL,
	`elevation_gain_m` integer DEFAULT 0 NOT NULL,
	`guide_name` text NOT NULL,
	`points_json` text NOT NULL,
	`created_at` text NOT NULL
);
