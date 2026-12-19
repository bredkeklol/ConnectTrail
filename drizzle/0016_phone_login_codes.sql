CREATE TABLE `phone_login_codes` (
	`phone` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`email` text NOT NULL,
	`code_salt` text,
	`code_hash` text,
	`expires_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_sent_at` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
