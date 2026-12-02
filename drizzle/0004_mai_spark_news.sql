CREATE TABLE `mai_feed_items` (
	`id` text PRIMARY KEY NOT NULL,
	`item_json` text NOT NULL,
	`archived` integer DEFAULT 0 NOT NULL,
	`revision` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "mai_feed_items_archived_boolean" CHECK("mai_feed_items"."archived" IN (0, 1)),
	CONSTRAINT "mai_feed_items_valid_json" CHECK(json_valid("mai_feed_items"."item_json"))
);