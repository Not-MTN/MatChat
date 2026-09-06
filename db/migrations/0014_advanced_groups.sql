-- Phase 8: advanced groups.
--
-- Adds group-wide permissions and revocable invite links. Both additions are
-- backwards compatible: the permission flags default to false, which encodes
-- exactly today's behaviour (everyone posts, only moderators edit), so no
-- existing group changes until an owner deliberately adjusts it.

ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "only_admins_post" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "allow_members_edit" boolean DEFAULT false NOT NULL;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "chat_invites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "chat_id" uuid NOT NULL,
  "code" text NOT NULL,
  "created_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone,
  "max_uses" integer,
  "uses" integer DEFAULT 0 NOT NULL,
  "revoked_at" timestamp with time zone
);
--> statement-breakpoint

-- Wrapped so re-running against a database that already has the constraints is
-- not an error; Neon has no "ADD CONSTRAINT IF NOT EXISTS".
DO $$ BEGIN
  ALTER TABLE "chat_invites" ADD CONSTRAINT "chat_invites_chat_id_chats_id_fk"
    FOREIGN KEY ("chat_id") REFERENCES "chats"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "chat_invites" ADD CONSTRAINT "chat_invites_created_by_users_id_fk"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint

-- The code is the lookup key for every join attempt, and must be unique.
CREATE UNIQUE INDEX IF NOT EXISTS "chat_invites_code_idx" ON "chat_invites" ("code");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_invites_chat_idx" ON "chat_invites" ("chat_id");
