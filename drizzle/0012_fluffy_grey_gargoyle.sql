DROP INDEX `club_memberships_club_email_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `club_memberships_club_email_idx` ON `club_memberships` (`club_id`,`email`);