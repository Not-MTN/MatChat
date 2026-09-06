-- Phase 1 — read state.
--
-- No new columns: `chat_participants.last_read_at` has existed since migration
-- 0000 and was simply never written to. This adds only the index that makes
-- reading it cheap.

-- The unread count joins messages to the viewer's participant row and filters
-- on (chat_id, sender_id, deleted_at, created_at). The composite index from
-- 0008 already covers (chat_id, created_at DESC, id DESC) for the ordering; this
-- partial index targets the count itself, excluding tombstones so deleted
-- messages never enter the scan.
CREATE INDEX IF NOT EXISTS "messages_unread_idx"
	ON "messages" ("chat_id", "sender_id", "created_at")
	WHERE "deleted_at" IS NULL;--> statement-breakpoint

-- Marking a chat read looks the participant row up by (chat_id, user_id), which
-- the existing unique index already serves. This one supports the reverse scan
-- used by the total-unread badge, which walks every chat a user belongs to and
-- reads its marker.
CREATE INDEX IF NOT EXISTS "chat_participants_user_read_idx"
	ON "chat_participants" ("user_id", "last_read_at");
