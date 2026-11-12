CREATE TABLE "chat_checklists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chat_id" uuid NOT NULL,
	"creator_id" uuid NOT NULL,
	"title" text NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_whiteboards" (
	"chat_id" uuid PRIMARY KEY NOT NULL,
	"strokes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_tournaments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chat_id" uuid NOT NULL,
	"creator_id" uuid NOT NULL,
	"title" text NOT NULL,
	"game_kind" text NOT NULL,
	"size" integer DEFAULT 4 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"participants" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rounds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"winner_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_event_rsvps" (
	"event_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'going' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_event_rsvps_event_id_user_id_pk" PRIMARY KEY("event_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "group_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chat_id" uuid NOT NULL,
	"creator_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"kind" text DEFAULT 'hangout' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_topics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chat_id" uuid NOT NULL,
	"name" text NOT NULL,
	"icon" text DEFAULT '#' NOT NULL,
	"category" text DEFAULT 'Text Channels' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"admin_only" boolean DEFAULT false NOT NULL,
	"allowed_role_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "party_game_rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chat_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'lobby' NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"total_rounds" integer DEFAULT 5 NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scores" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_stories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text DEFAULT 'text' NOT NULL,
	"caption" text,
	"media_url" text,
	"bg_gradient" text,
	"music_track" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_story_views" (
	"story_id" uuid NOT NULL,
	"viewer_id" uuid NOT NULL,
	"reaction" text,
	"viewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_story_views_story_id_viewer_id_pk" PRIMARY KEY("story_id","viewer_id")
);
--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "slowmode_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "automod_words" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "topic_id" uuid;--> statement-breakpoint
ALTER TABLE "voice_room_participants" ADD COLUMN "screen_sharing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "voice_room_participants" ADD COLUMN "dj_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_checklists" ADD CONSTRAINT "chat_checklists_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_checklists" ADD CONSTRAINT "chat_checklists_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_whiteboards" ADD CONSTRAINT "chat_whiteboards_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_whiteboards" ADD CONSTRAINT "chat_whiteboards_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_tournaments" ADD CONSTRAINT "game_tournaments_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_tournaments" ADD CONSTRAINT "game_tournaments_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_tournaments" ADD CONSTRAINT "game_tournaments_winner_user_id_users_id_fk" FOREIGN KEY ("winner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_event_rsvps" ADD CONSTRAINT "group_event_rsvps_event_id_group_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."group_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_event_rsvps" ADD CONSTRAINT "group_event_rsvps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_events" ADD CONSTRAINT "group_events_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_events" ADD CONSTRAINT "group_events_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_topics" ADD CONSTRAINT "group_topics_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_game_rooms" ADD CONSTRAINT "party_game_rooms_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_game_rooms" ADD CONSTRAINT "party_game_rooms_host_id_users_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_stories" ADD CONSTRAINT "user_stories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_story_views" ADD CONSTRAINT "user_story_views_story_id_user_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."user_stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_story_views" ADD CONSTRAINT "user_story_views_viewer_id_users_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_checklists_chat_created_idx" ON "chat_checklists" USING btree ("chat_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "chat_checklists_creator_idx" ON "chat_checklists" USING btree ("creator_id");--> statement-breakpoint
CREATE INDEX "chat_whiteboards_updated_by_idx" ON "chat_whiteboards" USING btree ("updated_by");--> statement-breakpoint
CREATE INDEX "game_tournaments_chat_created_idx" ON "game_tournaments" USING btree ("chat_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "game_tournaments_creator_idx" ON "game_tournaments" USING btree ("creator_id");--> statement-breakpoint
CREATE INDEX "game_tournaments_winner_idx" ON "game_tournaments" USING btree ("winner_user_id");--> statement-breakpoint
CREATE INDEX "group_event_rsvps_user_idx" ON "group_event_rsvps" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "group_events_chat_starts_idx" ON "group_events" USING btree ("chat_id","starts_at");--> statement-breakpoint
CREATE INDEX "group_events_creator_idx" ON "group_events" USING btree ("creator_id");--> statement-breakpoint
CREATE INDEX "group_events_starts_idx" ON "group_events" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "group_topics_chat_pos_idx" ON "group_topics" USING btree ("chat_id","position");--> statement-breakpoint
CREATE INDEX "party_game_rooms_chat_updated_idx" ON "party_game_rooms" USING btree ("chat_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "party_game_rooms_host_idx" ON "party_game_rooms" USING btree ("host_id");--> statement-breakpoint
CREATE INDEX "user_stories_user_created_idx" ON "user_stories" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "user_stories_expires_idx" ON "user_stories" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "user_story_views_viewer_idx" ON "user_story_views" USING btree ("viewer_id");--> statement-breakpoint
CREATE INDEX "messages_chat_topic_idx" ON "messages" USING btree ("chat_id","topic_id","created_at" DESC NULLS LAST);