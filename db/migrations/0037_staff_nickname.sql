ALTER TABLE "users" ADD COLUMN "staff_nickname" text;--> statement-breakpoint
CREATE UNIQUE INDEX "users_staff_nickname_lower_idx" ON "users" USING btree (lower("staff_nickname"));