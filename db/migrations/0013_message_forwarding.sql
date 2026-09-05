-- Phase 6: forwarding provenance.
--
-- Both columns are nullable and unconstrained by defaults, so existing rows are
-- untouched and a plain message simply has NULL in both. forwarded_from is ON
-- DELETE SET NULL rather than CASCADE: deleting the original author must not
-- delete other people's forwarded copies, which are their own messages.
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "forwarded_from" uuid;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "forwarded_from_name" text;
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "messages"
    ADD CONSTRAINT "messages_forwarded_from_users_id_fk"
    FOREIGN KEY ("forwarded_from") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
