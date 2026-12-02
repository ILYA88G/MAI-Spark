ALTER TABLE `mai_messages` ADD `attachment_type` text;--> statement-breakpoint
ALTER TABLE `mai_messages` ADD `attachment_size` integer;--> statement-breakpoint
ALTER TABLE `mai_messages` ADD `deleted_at` text;--> statement-breakpoint
CREATE INDEX `mai_messages_recent_deletions` ON `mai_messages` (`conversation_id`,`deleted_at`,`sequence`) WHERE "mai_messages"."deleted_at" is not null;