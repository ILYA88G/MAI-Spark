CREATE TABLE `mai_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`nickname_key` text NOT NULL,
	`birth_date` text NOT NULL,
	`password_salt` text NOT NULL,
	`password_hash` text NOT NULL,
	`verified_at` integer,
	`created_at` integer NOT NULL,
	`registration_key` text,
	`registration_expires_at` integer,
	`registration_sent_at` integer,
	FOREIGN KEY (`id`) REFERENCES `mai_profiles`(`user_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mai_accounts_nickname_key_unique` ON `mai_accounts` (`nickname_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `mai_accounts_registration_key_unique` ON `mai_accounts` (`registration_key`);--> statement-breakpoint
CREATE INDEX `mai_accounts_email` ON `mai_accounts` (`email`);--> statement-breakpoint
CREATE TABLE `mai_auth_limits` (
	`rate_key` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL,
	`count` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `mai_auth_limits_expires` ON `mai_auth_limits` (`expires_at`);--> statement-breakpoint
CREATE TABLE `mai_login_challenges` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`code_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`sent_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `mai_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mai_login_challenges_account_sent` ON `mai_login_challenges` (`account_id`,`sent_at`);--> statement-breakpoint
CREATE INDEX `mai_login_challenges_expires` ON `mai_login_challenges` (`expires_at`);--> statement-breakpoint
CREATE TABLE `mai_account_sessions` (
	`session_key` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `mai_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mai_account_sessions_expires` ON `mai_account_sessions` (`expires_at`);