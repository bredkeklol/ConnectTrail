CREATE TABLE `club_records_clean_v535` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`payload_json` text NOT NULL,
	`target_user_id` text,
	`target_phone` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `club_records_kind_target_idx` ON `club_records_clean_v535` (`kind`,`target_user_id`,`target_phone`);