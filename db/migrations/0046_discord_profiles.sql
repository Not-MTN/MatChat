CREATE TABLE "user_profile_notes" (
	"author_id" uuid NOT NULL,
	"target_user_id" uuid NOT NULL,
	"note" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_profile_notes_author_id_target_user_id_pk" PRIMARY KEY("author_id","target_user_id")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "status_emoji" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "status_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "presence_status" text DEFAULT 'online' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "banner_image" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "banner_color" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "theme_primary" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "theme_accent" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_decoration" text;--> statement-breakpoint
ALTER TABLE "user_profile_notes" ADD CONSTRAINT "user_profile_notes_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_profile_notes" ADD CONSTRAINT "user_profile_notes_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_profile_notes_target_idx" ON "user_profile_notes" USING btree ("target_user_id");