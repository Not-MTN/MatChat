ALTER TABLE "polls" ADD COLUMN "anonymous" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN "closes_at" timestamp with time zone;--> statement-breakpoint
--> Ballots cast before this migration were made under a poll that showed nobody's
--> name, and a default of false would retroactively publish them the moment the
--> tally started listing voters. Every poll that already existed is treated as
--> anonymous; only a poll created after this deploy can choose otherwise.
-->
--> The cutoff is not decoration. scripts/vercel-migrate.mjs replays every file in
--> this directory on every deploy (it has no journal), so an unqualified UPDATE
--> here would anonymise every poll created since the previous release, forever.
--> A fixed timestamp makes the statement idempotent: re-running it can only touch
--> rows that were already true. Do not update this date.
UPDATE "polls" SET "anonymous" = true
  WHERE "created_at" < '2026-11-15T00:00:00Z'::timestamptz;
