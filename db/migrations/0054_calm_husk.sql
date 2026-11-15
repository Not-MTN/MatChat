ALTER TABLE "polls" ADD COLUMN "anonymous" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN "closes_at" timestamp with time zone;--> statement-breakpoint
--> Ballots cast before this migration were made under a poll that showed nobody's
--> name, and a default of false would retroactively publish them the moment the
--> tally started listing voters. Every pre-existing poll is treated as anonymous;
--> only a poll created from now on can choose otherwise.
UPDATE "polls" SET "anonymous" = true;
