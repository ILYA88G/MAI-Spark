ALTER TABLE `mai_login_challenges` ADD `purpose` text DEFAULT 'login' NOT NULL;--> statement-breakpoint
ALTER TABLE `mai_login_challenges` ADD `target_locked` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `mai_login_challenges_account_purpose_sent` ON `mai_login_challenges` (`account_id`,`purpose`,`sent_at`);