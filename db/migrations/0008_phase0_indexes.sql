-- Phase 0 — indexes for the hot read paths.
--
-- Every statement is IF NOT EXISTS so the file is safe to replay (scripts/verify.ts
-- re-runs all migrations into a fresh PGlite database, and vercel-migrate applies
-- them on deploy). CONCURRENTLY is deliberately NOT used: it cannot run inside the
-- migration runner's implicit transaction, and these tables are small enough that a
-- plain build is fine.

-- hydrateMessages fetches attachments with `WHERE message_id IN (...)` for every
-- page of messages. Without this index that is a sequential scan of the whole
-- attachments table on each poll (every 2s per open client).
CREATE INDEX IF NOT EXISTS "attachments_message_id_idx" ON "attachments" ("message_id");--> statement-breakpoint

-- Account deletion, and any per-author lookup, filters messages by sender.
CREATE INDEX IF NOT EXISTS "messages_sender_id_idx" ON "messages" ("sender_id");--> statement-breakpoint

-- "Which chats am I in?" runs on the chat list, on contact resolution and on
-- every membership authorization check. The existing unique index is
-- (chat_id, user_id), whose leading column is the wrong one for this query.
CREATE INDEX IF NOT EXISTS "chat_participants_user_id_idx" ON "chat_participants" ("user_id");--> statement-breakpoint

-- The message pagination keyset: ORDER BY created_at DESC, id DESC within a chat.
-- Matching the index to the sort order lets Postgres satisfy the newest-N page
-- and the (after, afterId) cursor from the index alone, with no sort step.
CREATE INDEX IF NOT EXISTS "messages_chat_created_id_idx" ON "messages" ("chat_id", "created_at" DESC, "id" DESC);
