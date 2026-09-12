CREATE TABLE "music_playlist_songs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"playlist_id" uuid NOT NULL,
	"song_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "music_playlists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"created_by" uuid NOT NULL,
	"origin" text DEFAULT 'manual' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "music_songs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"artist" text NOT NULL,
	"album" text NOT NULL,
	"genre" text,
	"year" integer,
	"audio_key" text,
	"audio_url" text NOT NULL,
	"artwork_key" text,
	"artwork_url" text NOT NULL,
	"audio_mime" text,
	"duration_ms" integer,
	"plays" integer DEFAULT 0 NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "music_playlist_songs" ADD CONSTRAINT "music_playlist_songs_playlist_id_music_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."music_playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_playlist_songs" ADD CONSTRAINT "music_playlist_songs_song_id_music_songs_id_fk" FOREIGN KEY ("song_id") REFERENCES "public"."music_songs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_playlist_songs" ADD CONSTRAINT "music_playlist_songs_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_playlists" ADD CONSTRAINT "music_playlists_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_songs" ADD CONSTRAINT "music_songs_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "music_playlist_songs_unique_idx" ON "music_playlist_songs" USING btree ("playlist_id","song_id");--> statement-breakpoint
CREATE INDEX "music_playlist_songs_order_idx" ON "music_playlist_songs" USING btree ("playlist_id","position");--> statement-breakpoint
CREATE INDEX "music_playlists_created_idx" ON "music_playlists" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "music_songs_audio_key_idx" ON "music_songs" USING btree ("audio_key");--> statement-breakpoint
CREATE INDEX "music_songs_artist_idx" ON "music_songs" USING btree ("artist");--> statement-breakpoint
CREATE INDEX "music_songs_title_idx" ON "music_songs" USING btree ("title");--> statement-breakpoint
CREATE INDEX "music_songs_created_idx" ON "music_songs" USING btree ("created_at" DESC NULLS LAST);