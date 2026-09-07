-- Timed / self-destructing media + user-controlled pinned-chat order.
--
-- messages gains two nullable columns describing an optional burn timer:
--   timed_seconds  – how long the media stays viewable once opened
--   timed_opened_at – when the first participant opened it (starts the clock)
-- chat_participants gains pinned_order, the user's 1-based position for a chat
-- inside their own pinned section (null = not pinned). Before this, pinned
-- chats re-sorted by recency on every poll and could not be reordered.
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "timed_seconds" integer;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "timed_opened_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "chat_participants" ADD COLUMN IF NOT EXISTS "pinned_order" integer;
--> statement-breakpoint
-- Backfill: chats that are pinned today keep the order users already see —
-- most recently active first — so nothing reshuffles under them at upgrade.
UPDATE "chat_participants" AS cp
SET "pinned_order" = sub.rn
FROM (
  SELECT cp2.id AS id,
         row_number() OVER (
           PARTITION BY cp2.user_id
           ORDER BY COALESCE(ch."last_message_at", ch."created_at") DESC, ch."id" DESC
         ) AS rn
  FROM "chat_participants" AS cp2
  INNER JOIN "chats" AS ch ON ch."id" = cp2."chat_id"
  WHERE cp2."is_pinned" = true
) AS sub
WHERE cp."id" = sub.id;
