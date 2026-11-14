CREATE INDEX "user_stories_created_idx" ON "user_stories" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "user_stories_media_url_idx" ON "user_stories" USING btree ("media_url");