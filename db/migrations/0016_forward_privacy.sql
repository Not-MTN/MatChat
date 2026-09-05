-- Phase 11: the author's "Forwarded messages" privacy scope may strip the
-- attribution from a forwarded copy. Without an explicit marker, such a copy
-- would look like an original message written by the forwarder, which
-- misattributes someone else's words. This flag keeps the "Forwarded" label
-- while the name is withheld.
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "is_forwarded" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Backfill: every existing forward is one that carries an attribution.
UPDATE "messages" SET "is_forwarded" = true WHERE "forwarded_from" IS NOT NULL;
