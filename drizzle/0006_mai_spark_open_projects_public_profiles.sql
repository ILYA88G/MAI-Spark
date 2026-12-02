ALTER TABLE `mai_posts` ADD `open_to_projects` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `mai_profiles` ADD `public_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `mai_profiles_public_id_unique` ON `mai_profiles` (`public_id`);