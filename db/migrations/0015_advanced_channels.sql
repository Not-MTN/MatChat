-- Phase 9: advanced channels.
--
-- Adds a public/private flag and per-post view counting. `is_public` defaults
-- to true so every channel that already exists keeps appearing in the discovery
-- directory exactly as it does today.

ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "is_public" boolean DEFAULT true NOT NULL;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "message_views" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "message_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "viewed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "message_views" ADD CONSTRAINT "message_views_message_id_messages_id_fk"
    FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "message_views" ADD CONSTRAINT "message_views_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint

-- One view per person per post: makes recording a view idempotent.
CREATE UNIQUE INDEX IF NOT EXISTS "message_views_unique" ON "message_views" ("message_id", "user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_views_message_idx" ON "message_views" ("message_id");
