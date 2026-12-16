CREATE TABLE `club_memberships` (
	`id` text PRIMARY KEY NOT NULL,
	`club_id` text NOT NULL,
	`user_id` text,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `club_memberships_club_email_idx` ON `club_memberships` (`club_id`,`email`);--> statement-breakpoint
CREATE INDEX `club_memberships_user_email_idx` ON `club_memberships` (`user_id`,`email`);--> statement-breakpoint
CREATE TABLE `clubs` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `club_records_clean_v535` ADD `club_id` text DEFAULT 'primary-club-clean-v433' NOT NULL;--> statement-breakpoint
ALTER TABLE `shared_events` ADD `club_id` text DEFAULT 'primary-club-clean-v433' NOT NULL;