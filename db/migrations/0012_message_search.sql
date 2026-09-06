-- Phase 5 — message search.
--
-- searchMessages does `content ILIKE '%term%'`. A leading wildcard makes a
-- normal B-tree index useless, so without help this is a sequential scan over
-- every message row the viewer can see.
--
-- pg_trgm's GIN index DOES accelerate a contains-pattern (that is its whole
-- purpose), and unlike a tsvector setup it keeps substring matching, needs no
-- generated column, and requires no change to the query. gin_trgm_ops is the
-- operator class that teaches GIN about LIKE/ILIKE patterns.
--
-- The extension is created IF NOT EXISTS and the whole thing is wrapped so a
-- database that forbids CREATE EXTENSION (a locked-down managed instance, or
-- PGlite in the verify harness) still migrates cleanly — search then falls back
-- to a scan, which is correct, just slower. Correctness never depends on the
-- index existing.
DO $$
BEGIN
	CREATE EXTENSION IF NOT EXISTS pg_trgm;

	CREATE INDEX IF NOT EXISTS "messages_content_trgm_idx"
		ON "messages" USING GIN ("content" gin_trgm_ops);
EXCEPTION
	WHEN insufficient_privilege THEN
		RAISE NOTICE 'pg_trgm unavailable — message search will use a sequential scan';
	WHEN undefined_file THEN
		RAISE NOTICE 'pg_trgm not installed — message search will use a sequential scan';
	WHEN feature_not_supported THEN
		RAISE NOTICE 'pg_trgm not supported here — message search will use a sequential scan';
	WHEN OTHERS THEN
		RAISE NOTICE 'skipping trigram index for message search: %', SQLERRM;
END $$;--> statement-breakpoint

-- Search orders by (created_at DESC, id DESC) after filtering to the viewer's
-- chats. messages_chat_created_id_idx already covers that ordering per chat,
-- and chat_participants_user_id_idx resolves "which chats is this user in".
-- Nothing further is needed for the join itself.

-- Backward pagination ("load earlier messages") walks the SAME keyset as the
-- forward path, so messages_chat_created_id_idx from migration 0008 serves it
-- unchanged. No new index is required for pagination.
SELECT 1;
