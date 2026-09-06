-- Phase 0 — shared rate-limit counters.
--
-- The previous limiter kept its sliding window in a per-process Map. On the
-- serverless deployment this app targets, each concurrent instance therefore
-- had its OWN allowance: an attacker spraying passwords simply gets N times the
-- limit, and instances are recycled constantly, which resets the counters for
-- free. A limit that resets when the attacker retries is not a limit.
--
-- Counters live in the database the app already has, so nothing new has to be
-- provisioned and no external credentials are invented. One row per bucket,
-- updated with a single atomic INSERT .. ON CONFLICT .. RETURNING — which
-- matters because the Neon HTTP driver has no multi-statement transactions, so
-- read-then-write would race.
CREATE TABLE IF NOT EXISTS "rate_limits" (
	-- Bucket identity, e.g. "signin:account:a@b.com" or "send:<uuid>".
	"key" text PRIMARY KEY NOT NULL,
	-- Start of the current fixed window, as epoch milliseconds.
	"window_start" bigint NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

-- Lets stale buckets be swept cheaply without scanning the whole table.
CREATE INDEX IF NOT EXISTS "rate_limits_updated_at_idx" ON "rate_limits" ("updated_at");
