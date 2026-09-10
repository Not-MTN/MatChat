-- Phase — Saved Messages.
--
-- Every user gets a private, one-participant chat for notes, links and
-- forwarded media. `chats` already carries the rows (type "saved", name
-- "Saved Messages", created_by = the owner), so this adds no columns — only
-- the uniqueness that makes two racing creations of the same user's saved
-- chat collapse into one instead of producing a duplicate.
--
-- The partial WHERE is the whole point: a plain unique index on created_by
-- would forbid a user from ever creating more than ONE chat of any kind,
-- which is nonsense (groups and channels are all created_by the user too).
-- Scoped to type = 'saved' it means exactly what `ensureSavedChat` needs.
CREATE UNIQUE INDEX IF NOT EXISTS "saved_chats_owner_idx"
	ON "chats" ("created_by")
	WHERE "type" = 'saved';--> statement-breakpoint
