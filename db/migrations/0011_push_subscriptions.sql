-- Phase 3 — Web Push subscriptions.
--
-- One row per browser/device a user has granted notification permission on. A
-- user legitimately has several (laptop, phone, second browser), so the table is
-- keyed by the endpoint URL the push service hands us, which is globally unique
-- per subscription.
--
-- `endpoint` is UNIQUE rather than (user_id, endpoint): if the same browser is
-- later signed in as a different user, the push service reissues the SAME
-- endpoint, and the row must move to the new owner instead of duplicating and
-- delivering someone else's messages to it.
--
-- p256dh/auth are the client's public encryption keys. They are not secrets of
-- ours — they are required to encrypt a payload TO that browser, and are useless
-- without the browser's private key, which never leaves the device.
CREATE TABLE IF NOT EXISTS "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone
);--> statement-breakpoint

-- Deleting an account must take its push endpoints with it, or a later user of
-- the same browser could keep receiving pushes addressed to a dead account.
DO $$ BEGIN
	ALTER TABLE "push_subscriptions"
		ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk"
		FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_endpoint_idx"
	ON "push_subscriptions" ("endpoint");--> statement-breakpoint

-- Sending a notification fans out over every endpoint belonging to the
-- recipients of one chat, so lookup is always by user.
CREATE INDEX IF NOT EXISTS "push_subscriptions_user_idx"
	ON "push_subscriptions" ("user_id");
