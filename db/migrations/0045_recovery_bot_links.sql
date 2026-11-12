CREATE TABLE "recovery_bot_link_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recovery_bot_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"chat_id" text NOT NULL,
	"provider_user_id" text NOT NULL,
	"username" text,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recovery_bot_link_challenges" ADD CONSTRAINT "recovery_bot_link_challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_bot_links" ADD CONSTRAINT "recovery_bot_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_bot_link_challenges_code_hash_idx" ON "recovery_bot_link_challenges" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "recovery_bot_link_challenges_expiry_idx" ON "recovery_bot_link_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_bot_links_user_provider_idx" ON "recovery_bot_links" USING btree ("user_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_bot_links_provider_chat_idx" ON "recovery_bot_links" USING btree ("provider","chat_id");