ALTER TABLE "chat_participants" ADD COLUMN IF NOT EXISTS "is_archived" boolean DEFAULT false;--> statement-breakpoint
ALTER TABLE "chat_participants" ADD COLUMN IF NOT EXISTS "folder" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN IF NOT EXISTS "two_step_hash" text;
