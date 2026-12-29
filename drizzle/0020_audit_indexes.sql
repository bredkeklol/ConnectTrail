CREATE INDEX IF NOT EXISTS `event_responses_user_idx` ON `event_responses` (`user_id`,`event_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shared_events_club_idx` ON `shared_events` (`club_id`,`updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `club_records_club_kind_idx` ON `club_records_clean_v535` (`club_id`,`kind`,`updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `club_records_kind_phone_idx` ON `club_records_clean_v535` (`kind`,`target_phone`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `phone_verifications_phone_idx` ON `phone_verifications` (`phone`,`status`);
