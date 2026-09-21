ALTER TABLE "games" ADD COLUMN "ai_mode" text;
--> statement-breakpoint
-- The computer opponent's user row: a fixed id every code path can compare
-- against, a real user so the games table's user foreign keys and the whole
-- name-joining read path work with zero special cases. Guarded INSERT: if a
-- human happened to register the username or email first, the row is simply
-- not created here and the on-demand ensure in lib/games/queries.ts takes a
-- suffixed name instead of failing the deploy. Re-running is a no-op.
WITH candidates AS (
  SELECT 'b305274c-d01b-4434-a617-39d5f6337499'::uuid AS id,
         'computer@matchat.local' AS email,
         'matchat-computer' AS username
  WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = 'matchat-computer')
    AND NOT EXISTS (SELECT 1 FROM users WHERE email = 'computer@matchat.local')
)
INSERT INTO users (id, email, username, name, display_name, email_verified)
SELECT id, email, username, 'Computer', 'Computer', true
FROM candidates
ON CONFLICT (id) DO NOTHING;
