-- Phase 2 — Music library + play history.
--
-- Two tables only. MatChat is not a catalog: (provider, track_id) is the durable
-- identity, and `snapshot` is render-only fallback data (title/artist/art) that
-- travels with the row the way link_previews and forwardedFromName do. No songs/
-- artists/albums/playlists/queues/now_playing tables — those belong to the provider.
--
-- music_saved_tracks: the save toggle is an idempotent upsert on the unique
-- (user_id, provider, track_id). Cascade on user delete.
--
-- music_play_history: insert-only. The read path IS the (user_id, played_at desc)
-- index. Pruned to the newest 500 rows per user inside the existing cleanup job
-- (lib/jobs.ts), never on the request path.
CREATE TABLE IF NOT EXISTS "music_saved_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"track_id" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "music_play_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"track_id" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"played_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "music_saved_tracks" ADD CONSTRAINT "music_saved_tracks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "music_play_history" ADD CONSTRAINT "music_play_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "music_saved_tracks_user_provider_track_idx" ON "music_saved_tracks" USING btree ("user_id","provider","track_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "music_play_history_user_played_idx" ON "music_play_history" USING btree ("user_id","played_at" DESC);
