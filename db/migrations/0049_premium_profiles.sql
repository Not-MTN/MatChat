CREATE TABLE "premium_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid,
	"target_id" uuid,
	"target_username" text NOT NULL,
	"action" text NOT NULL,
	"expires_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "premium_granted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "premium_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "premium_grants" ADD CONSTRAINT "premium_grants_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "premium_grants" ADD CONSTRAINT "premium_grants_target_id_users_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "premium_grants_created_idx" ON "premium_grants" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "premium_grants_target_idx" ON "premium_grants" USING btree ("target_id","created_at" DESC NULLS LAST);--> statement-breakpoint
-- Grandfather: every account that already carries a premium-gated customization
-- keeps it as a lifetime premium grant, so nobody loses a banner or theme they
-- already set. Accounts with none of them stay free. Not written to premium_grants:
-- this is a migration, not a staff decision, and the column already says when.
UPDATE "users" SET "premium_granted_at" = now()
WHERE "premium_granted_at" IS NULL
  AND ("banner_image" IS NOT NULL OR "theme_primary" IS NOT NULL OR "theme_accent" IS NOT NULL OR "avatar_decoration" IS NOT NULL);
