CREATE TABLE mai_profiles (
  user_id TEXT PRIMARY KEY NOT NULL,
  nickname TEXT NOT NULL,
  avatar TEXT NOT NULL,
  description TEXT NOT NULL,
  roles_json TEXT NOT NULL,
  skills_json TEXT NOT NULL,
  telegram TEXT NOT NULL,
  share_telegram INTEGER NOT NULL DEFAULT 0 CHECK (share_telegram IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE mai_posts (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES mai_profiles(user_id),
  type TEXT NOT NULL CHECK (type IN ('seeks_team', 'seeks_members')),
  goal TEXT NOT NULL,
  title TEXT NOT NULL,
  roles_json TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX mai_posts_created_at ON mai_posts (created_at DESC, id DESC);