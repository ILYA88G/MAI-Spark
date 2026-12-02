CREATE TABLE `mai_conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`post_id` text NOT NULL,
	`post_title` text NOT NULL,
	`initiator_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`initiator_seen` integer DEFAULT 0 NOT NULL,
	`owner_seen` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`initiator_id`) REFERENCES `mai_profiles`(`user_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`) REFERENCES `mai_profiles`(`user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mai_conversations_distinct_participants" CHECK("mai_conversations"."initiator_id" <> "mai_conversations"."owner_id")
);
--> statement-breakpoint
CREATE INDEX `mai_conversations_initiator` ON `mai_conversations` (`initiator_id`);--> statement-breakpoint
CREATE INDEX `mai_conversations_owner` ON `mai_conversations` (`owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `mai_conversations_listing_initiator` ON `mai_conversations` (`post_id`,`initiator_id`);--> statement-breakpoint
CREATE TABLE `mai_messages` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`sender_id` text NOT NULL,
	`client_id` text NOT NULL,
	`text` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `mai_conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sender_id`) REFERENCES `mai_profiles`(`user_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mai_messages_id_unique` ON `mai_messages` (`id`);--> statement-breakpoint
CREATE INDEX `mai_messages_conversation_sequence` ON `mai_messages` (`conversation_id`,`sequence`);--> statement-breakpoint
CREATE UNIQUE INDEX `mai_messages_sender_client_id` ON `mai_messages` (`conversation_id`,`sender_id`,`client_id`);