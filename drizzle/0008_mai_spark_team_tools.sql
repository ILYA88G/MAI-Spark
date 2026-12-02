CREATE TABLE `mai_applications` (
	`id` text PRIMARY KEY NOT NULL,
	`post_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`applicant_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`project_title` text NOT NULL,
	`role` text NOT NULL,
	`note` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` text NOT NULL,
	`decided_at` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `mai_conversations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`applicant_id`) REFERENCES `mai_profiles`(`user_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`) REFERENCES `mai_profiles`(`user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mai_applications_distinct_participants" CHECK("mai_applications"."applicant_id" <> "mai_applications"."owner_id"),
	CONSTRAINT "mai_applications_status" CHECK("mai_applications"."status" IN ('pending', 'accepted', 'declined')),
	CONSTRAINT "mai_applications_decision_time" CHECK(("mai_applications"."status" = 'pending') = ("mai_applications"."decided_at" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mai_applications_post_applicant` ON `mai_applications` (`post_id`,`applicant_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `mai_applications_conversation` ON `mai_applications` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `mai_applications_applicant_status_decided` ON `mai_applications` (`applicant_id`,`status`,decided_at DESC);--> statement-breakpoint
CREATE TABLE `mai_chat_poll_ballots` (
	`poll_id` text NOT NULL,
	`voter_id` text NOT NULL,
	`option_ids_json` text NOT NULL,
	PRIMARY KEY(`poll_id`, `voter_id`),
	FOREIGN KEY (`poll_id`) REFERENCES `mai_chat_polls`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`voter_id`) REFERENCES `mai_profiles`(`user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mai_chat_poll_ballots_options" CHECK(json_valid("mai_chat_poll_ballots"."option_ids_json") AND json_type("mai_chat_poll_ballots"."option_ids_json") = 'array' AND json_array_length("mai_chat_poll_ballots"."option_ids_json") <= 6)
);
--> statement-breakpoint
CREATE TABLE `mai_chat_polls` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`title` text NOT NULL,
	`options_json` text NOT NULL,
	`closed_at` text,
	FOREIGN KEY (`id`) REFERENCES `mai_messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `mai_conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "mai_chat_polls_options" CHECK(json_valid("mai_chat_polls"."options_json") AND json_type("mai_chat_polls"."options_json") = 'array' AND json_array_length("mai_chat_polls"."options_json") BETWEEN 2 AND 6)
);
--> statement-breakpoint
CREATE INDEX `mai_chat_polls_conversation` ON `mai_chat_polls` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `mai_portfolio_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`title` text NOT NULL,
	`category` text NOT NULL,
	`role` text NOT NULL,
	`event_date` text NOT NULL,
	`description` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `mai_profiles`(`user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mai_portfolio_entries_category" CHECK("mai_portfolio_entries"."category" IN ('hackathon', 'project', 'case', 'other'))
);
--> statement-breakpoint
CREATE INDEX `mai_portfolio_entries_user_event_date` ON `mai_portfolio_entries` (`user_id`,event_date DESC,created_at DESC,id DESC);