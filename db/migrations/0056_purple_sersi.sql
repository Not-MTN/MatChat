ALTER TABLE "music_songs" ADD COLUMN "track_number" integer;--> statement-breakpoint
ALTER TABLE "music_songs" ADD COLUMN "audio_sha256" text;--> statement-breakpoint
CREATE UNIQUE INDEX "music_songs_audio_sha_idx" ON "music_songs" USING btree ("audio_sha256");