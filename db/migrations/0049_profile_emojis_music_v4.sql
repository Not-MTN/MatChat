CREATE TABLE "custom_emoji_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pack_id" uuid NOT NULL,
	"shortcode" text NOT NULL,
	"label" text NOT NULL,
	"image_url" text NOT NULL,
	"animated" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "custom_emoji_packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"creator_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"kind" text DEFAULT 'emoji' NOT NULL,
	"cover_url" text,
	"is_public" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_member_profiles" (
	"chat_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"nickname" text,
	"avatar_url" text,
	"banner_url" text,
	"banner_color" text,
	"bio" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_member_profiles_chat_id_user_id_pk" PRIMARY KEY("chat_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "music_timed_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"track_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"timestamp_ms" integer NOT NULL,
	"emoji" text,
	"body" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profile_guestbook_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_user_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"kind" text DEFAULT 'reaction' NOT NULL,
	"reaction" text,
	"message" text,
	"doodle_strokes" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_saved_emoji_packs" (
	"user_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_saved_emoji_packs_user_id_pack_id_pk" PRIMARY KEY("user_id","pack_id")
);
--> statement-breakpoint
ALTER TABLE "music_songs" ADD COLUMN "bpm" integer;--> statement-breakpoint
ALTER TABLE "music_songs" ADD COLUMN "musical_key" text;--> statement-breakpoint
ALTER TABLE "music_songs" ADD COLUMN "mood" text;--> statement-breakpoint
ALTER TABLE "music_songs" ADD COLUMN "canvas_url" text;--> statement-breakpoint
ALTER TABLE "music_songs" ADD COLUMN "chorus_start_ms" integer;--> statement-breakpoint
ALTER TABLE "music_songs" ADD COLUMN "synced_lyrics" text;--> statement-breakpoint
ALTER TABLE "music_songs" ADD COLUMN "waveform_peaks" jsonb;--> statement-breakpoint
ALTER TABLE "reactions" ADD COLUMN "is_super" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "profile_style" jsonb;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "emoji_status" text;--> statement-breakpoint
ALTER TABLE "custom_emoji_items" ADD CONSTRAINT "custom_emoji_items_pack_id_custom_emoji_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."custom_emoji_packs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_emoji_packs" ADD CONSTRAINT "custom_emoji_packs_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_member_profiles" ADD CONSTRAINT "group_member_profiles_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_member_profiles" ADD CONSTRAINT "group_member_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_timed_comments" ADD CONSTRAINT "music_timed_comments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_guestbook_entries" ADD CONSTRAINT "profile_guestbook_entries_profile_user_id_users_id_fk" FOREIGN KEY ("profile_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_guestbook_entries" ADD CONSTRAINT "profile_guestbook_entries_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_saved_emoji_packs" ADD CONSTRAINT "user_saved_emoji_packs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_saved_emoji_packs" ADD CONSTRAINT "user_saved_emoji_packs_pack_id_custom_emoji_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."custom_emoji_packs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "custom_emoji_items_pack_pos_idx" ON "custom_emoji_items" USING btree ("pack_id","position");--> statement-breakpoint
CREATE INDEX "custom_emoji_items_shortcode_idx" ON "custom_emoji_items" USING btree ("shortcode");--> statement-breakpoint
CREATE UNIQUE INDEX "custom_emoji_packs_slug_idx" ON "custom_emoji_packs" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "custom_emoji_packs_creator_idx" ON "custom_emoji_packs" USING btree ("creator_id");--> statement-breakpoint
CREATE INDEX "custom_emoji_packs_public_created_idx" ON "custom_emoji_packs" USING btree ("is_public","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "group_member_profiles_user_idx" ON "group_member_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "music_timed_comments_track_time_idx" ON "music_timed_comments" USING btree ("provider","track_id","timestamp_ms");--> statement-breakpoint
CREATE INDEX "music_timed_comments_track_id_idx" ON "music_timed_comments" USING btree ("track_id");--> statement-breakpoint
CREATE INDEX "music_timed_comments_user_idx" ON "music_timed_comments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "profile_guestbook_profile_created_idx" ON "profile_guestbook_entries" USING btree ("profile_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "profile_guestbook_author_idx" ON "profile_guestbook_entries" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "user_saved_emoji_packs_pack_idx" ON "user_saved_emoji_packs" USING btree ("pack_id");