ALTER TABLE `mai_posts` ADD `capacity` integer
  CHECK(`capacity` IS NULL OR (typeof(`capacity`) = 'integer' AND `capacity` BETWEEN 1 AND 100));
--> statement-breakpoint
DROP INDEX `mai_applications_conversation`;
--> statement-breakpoint
CREATE INDEX `mai_applications_conversation` ON `mai_applications` (`conversation_id`);
--> statement-breakpoint
CREATE INDEX `mai_applications_post_status` ON `mai_applications` (`post_id`, `status`);
--> statement-breakpoint
CREATE TABLE mai_conversation_links (
  post_id TEXT NOT NULL,
  initiator_id TEXT NOT NULL REFERENCES mai_profiles(user_id),
  conversation_id TEXT NOT NULL REFERENCES mai_conversations(id) ON DELETE CASCADE,
  alias_id TEXT,
  PRIMARY KEY (post_id, initiator_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX mai_conversation_links_alias ON mai_conversation_links (alias_id);
--> statement-breakpoint
CREATE INDEX mai_conversation_links_conversation ON mai_conversation_links (conversation_id, alias_id);
--> statement-breakpoint
CREATE TABLE mai_conversation_unread (
  reader_id TEXT NOT NULL REFERENCES mai_profiles(user_id),
  message_id TEXT NOT NULL REFERENCES mai_messages(id) ON DELETE CASCADE,
  PRIMARY KEY (reader_id, message_id)
);
--> statement-breakpoint
WITH ranked AS (
  SELECT id, post_id, initiator_id, FIRST_VALUE(id) OVER (
    PARTITION BY MIN(initiator_id, owner_id), MAX(initiator_id, owner_id)
    ORDER BY CASE WHEN post_id LIKE 'profile:%' THEN 0 ELSE 1 END, created_at, id
  ) AS canonical_id
  FROM mai_conversations
)
INSERT INTO mai_conversation_links (post_id, initiator_id, conversation_id, alias_id)
SELECT post_id, initiator_id, canonical_id, id FROM ranked WHERE id <> canonical_id;
--> statement-breakpoint
WITH sources AS (
  SELECT source.*, COALESCE(link.conversation_id, source.id) AS canonical_id
  FROM mai_conversations AS source
  LEFT JOIN mai_conversation_links AS link ON link.alias_id = source.id
), readers AS (
  SELECT id, canonical_id, initiator_id AS reader_id, initiator_seen AS seen FROM sources
  UNION ALL
  SELECT id, canonical_id, owner_id AS reader_id, owner_seen AS seen FROM sources
), merged AS (
  SELECT canonical_id, reader_id, MAX(seen) AS seen
  FROM readers GROUP BY canonical_id, reader_id
)
INSERT INTO mai_conversation_unread (reader_id, message_id)
SELECT reader.reader_id, message.id
FROM readers AS reader
JOIN merged ON merged.canonical_id = reader.canonical_id AND merged.reader_id = reader.reader_id
JOIN mai_messages AS message ON message.conversation_id = reader.id
WHERE message.sender_id <> reader.reader_id AND message.deleted_at IS NULL
  AND message.sequence > reader.seen AND message.sequence <= merged.seen;
--> statement-breakpoint
WITH sources AS (
  SELECT source.*, COALESCE(link.conversation_id, source.id) AS canonical_id
  FROM mai_conversations AS source
  LEFT JOIN mai_conversation_links AS link ON link.alias_id = source.id
), readers AS (
  SELECT canonical_id, initiator_id AS reader_id, initiator_seen AS seen FROM sources
  UNION ALL
  SELECT canonical_id, owner_id AS reader_id, owner_seen AS seen FROM sources
), merged AS (
  SELECT canonical_id, reader_id, MAX(seen) AS seen
  FROM readers GROUP BY canonical_id, reader_id
)
UPDATE mai_conversations AS conversation
SET initiator_seen = (SELECT seen FROM merged WHERE canonical_id = conversation.id AND reader_id = conversation.initiator_id),
    owner_seen = (SELECT seen FROM merged WHERE canonical_id = conversation.id AND reader_id = conversation.owner_id)
WHERE conversation.id IN (SELECT conversation_id FROM mai_conversation_links);
--> statement-breakpoint
WITH sources AS (
  SELECT message.*, COALESCE(link.conversation_id, message.conversation_id) AS canonical_id
  FROM mai_messages AS message
  LEFT JOIN mai_conversation_links AS link ON link.alias_id = message.conversation_id
), ranked AS (
  SELECT id, ROW_NUMBER() OVER (
    PARTITION BY canonical_id, sender_id, client_id
    ORDER BY (conversation_id = canonical_id) DESC, sequence
  ) AS occurrence
  FROM sources
)
UPDATE mai_messages
SET client_id = 'legacy:' || conversation_id || ':' || client_id
WHERE id IN (SELECT id FROM ranked WHERE occurrence > 1);
--> statement-breakpoint
UPDATE mai_messages
SET conversation_id = (SELECT conversation_id FROM mai_conversation_links WHERE alias_id = mai_messages.conversation_id)
WHERE conversation_id IN (SELECT alias_id FROM mai_conversation_links);
--> statement-breakpoint
UPDATE mai_applications
SET conversation_id = (SELECT conversation_id FROM mai_conversation_links WHERE alias_id = mai_applications.conversation_id)
WHERE conversation_id IN (SELECT alias_id FROM mai_conversation_links);
--> statement-breakpoint
UPDATE mai_chat_polls
SET conversation_id = (SELECT conversation_id FROM mai_conversation_links WHERE alias_id = mai_chat_polls.conversation_id)
WHERE conversation_id IN (SELECT alias_id FROM mai_conversation_links);
--> statement-breakpoint
DELETE FROM mai_conversations WHERE id IN (SELECT alias_id FROM mai_conversation_links);
--> statement-breakpoint
CREATE UNIQUE INDEX mai_conversations_participant_pair
ON mai_conversations (MIN(initiator_id, owner_id), MAX(initiator_id, owner_id));