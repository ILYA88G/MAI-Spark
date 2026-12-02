CREATE TABLE `mai_maintenance_two_keeper_receipt` (
	`id` integer PRIMARY KEY NOT NULL,
	`keeper_ids` text NOT NULL,
	`ghost_ids` text NOT NULL,
	`approved` integer NOT NULL,
	`pending_objects` text NOT NULL,
	`finished` integer DEFAULT 0 NOT NULL,
	CONSTRAINT "mai_maintenance_receipt_id" CHECK("mai_maintenance_two_keeper_receipt"."id" = 1),
	CONSTRAINT "mai_maintenance_receipt_keepers_json" CHECK(json_valid("mai_maintenance_two_keeper_receipt"."keeper_ids")),
	CONSTRAINT "mai_maintenance_receipt_ghosts_json" CHECK(json_valid("mai_maintenance_two_keeper_receipt"."ghost_ids")),
	CONSTRAINT "mai_purge_confirmed" CHECK("mai_maintenance_two_keeper_receipt"."approved" = 1),
	CONSTRAINT "mai_maintenance_receipt_objects_json" CHECK(json_valid("mai_maintenance_two_keeper_receipt"."pending_objects")),
	CONSTRAINT "mai_maintenance_receipt_finished" CHECK("mai_maintenance_two_keeper_receipt"."finished" IN (0, 1))
);