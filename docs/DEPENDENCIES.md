# Dependencies

**The rule:** a new dependency needs a line in this file, and a line here needs the
file that imports it. `npm run verify` fails if a `package.json` dependency is not
named below, and fails if a production dependency is imported by nothing — the
asymmetric version of the same idea, so both directions of drift are caught.

Why the rule exists: before it, 17 of 35 packages in `dependencies` were imported
by nothing. That is not untidiness, it is attack surface that ships on every
deploy, plus the install time of a chat app pretending to be a component library.

## Production dependencies (21)

| Package | Why it is here | Imported by |
| --- | --- | --- |
| `next` | The framework. Pinned to an exact version — a patch bump of the router is a deployment change, not a routine one. | everything |
| `react`, `react-dom` | Pinned to the version Next 16.3 was built against. | components |
| `better-auth` | Sessions, credentials, password reset, e-mail verification, account linking. See the pinning note below. | `lib/auth.ts`, `app/api/auth/[...all]` |
| `@better-auth/passkey` | WebAuthn/passkey login and management (docs/PASSKEYS.md). Split out of `better-auth` core in 1.4.0, so it is pinned to the same 1.6.x family as `better-auth` — see the pinning note. Pulls in `@simplewebauthn/server` (verification) and `@simplewebauthn/browser` (ceremonies) transitively. | `lib/auth.ts` (server), `lib/auth-client.ts` (client) |
| `@better-auth/core` | The shared endpoint-context types `@better-auth/passkey` builds on; pinned at the top level to 1.6.26 so npm cannot resolve its `^1.6.26` peer to the 1.7.x line and fight `better-auth` 1.6.26's `better-call` 1.3.7. | `lib/auth.ts` (type-only) |
| `drizzle-orm` | Query builder + migrations runtime. | `lib/db.ts`, `lib/*` queries |
| `@neondatabase/serverless` | The Postgres driver that works in a serverless function (no pooled TCP). | `lib/db.ts` |
| `pg` | **Not redundant.** Used by the deploy-time migrator, which must run before the app's own driver is available: dynamic `await import("pg")` in `app/api/migrate/route.ts` and in `scripts/vercel-migrate.mjs`. | those two files |
| `nodemailer` | Optional, low-volume Gmail SMTP transport for a deployment that has a dedicated Gmail inbox but no custom domain. It is externalized from the Next server bundle because it opens a Node TLS socket. | `lib/email.ts` |
| `zod` | Every request body and query string, plus config parsing. Version 4 — `refine`/`superRefine` semantics differ from 3, so this is not a drop-in. | `lib/api.ts`, all routes |
| `@tanstack/react-query` | Client cache, and the `pending/sent/failed` message state machine. | `components/providers.tsx`, `lib/*` hooks |
| `@vercel/blob` | The `blob` storage backend, including `issueSignedToken` for direct uploads. | `lib/storage.ts`, `lib/upload-direct.ts` |
| `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` | S3/R2/MinIO backend + presigned `PUT`. Both are dynamically imported **only** when an S3 bucket is configured, so a deployment without one never loads the SDK. | `lib/storage.ts`, `lib/upload-direct.ts` |
| `web-push` | RFC 8030/8291 push payload encryption and sending. | `lib/push.ts` |
| `framer-motion` | AnimatePresence in the chat list. Kept despite the size because removing it means rewriting list animation behaviour. | `components/chat/ChatList.tsx` |
| `sonner` | Toasts, including the offline/reconnect notices. Used in 19 files. | `components/**` |
| `qrcode` | Renders the identity-verification safety number as a QR code, so two people can check each other's keys by scanning instead of reading sixty digits aloud. Dynamically imported when the verify sheet opens, so it is not in the main bundle. | `components/chat/SecretVerifyQr.tsx` |
| `jsqr` | Decodes a verification code from a screenshot, which is the only way to scan on a desktop browser — `BarcodeDetector` is not implemented there. Runs entirely on the device; the image is never uploaded. | `components/chat/SecretVerifyQr.tsx` |
| `tsx` | **In `dependencies` on purpose.** The self-hosted cron path is `npm run jobs:cleanup`, which runs a `.ts` file; on an install without dev dependencies, `tsx` is what makes that possible. | `package.json` scripts |

## Development-only (18)

`typescript`, `eslint`, `eslint-config-next`, `tailwindcss`, `@tailwindcss/postcss`,
`drizzle-kit`, `@electric-sql/pglite`, `jsdom`, `@playwright/test`, `@types/node`,
`@types/react`, `@types/react-dom`, `@types/pg`, `@types/jsdom`, `@types/web-push`,
`@types/qrcode`, `pngjs`, `@types/pngjs`.

`pngjs` is named explicitly even though `qrcode` already pulls it in: the UI suite
decodes the verification code's PNG to prove the rendered image is actually
scannable, and importing a transitive package on trust is how an install layout
change becomes a broken test.

`@playwright/test` drives the browser tests in `e2e/` (`npm run verify:e2e`). It is
kept out of `npm run check` on purpose: it needs a real Chromium, which a
browser-less CI container cannot provide, and a suite that fails for want of a
download teaches people to ignore failures. Run it where a browser exists:

    npx playwright install chromium && npm run verify:e2e

Six specs cover what the jsdom suite structurally cannot: a real image the browser
decoded, a countdown on a real clock, a real service-worker registration, and
WebCrypto in a page. **They have not been executed yet** — both browser download
hosts were unreachable where they were written, so no binary could be installed.
They parse (`npx playwright test --list` finds all six) and they typecheck, but
"has not been run" is not "passes"; treat the first run as a first run.

Two of these are worth explaining, because both are the kind of decision that gets
"fixed" wrongly later:

* **`drizzle-kit` is dev-only.** Migration *generation* is authoring; migration
  *application* at deploy time is `scripts/vercel-migrate.mjs` running the committed
  SQL in `db/migrations/` with `pg`. So the deploy pipeline never needs the CLI, and
  a `npm ci --omit=dev` container has one less bundler in it. It is `latest`
  (0.31.10) at the time of writing, and its ESM loader is the source of the accepted
  advisory below.
* **`@types/web-push` is needed, not decorative.** `web-push` ships no `.d.ts`
  (`node_modules/web-push/` contains `src/`, `package.json`, `LICENSE`), so without
  this package `lib/push.ts` does not typecheck.

## Removed (17)

`pusher`, `pusher-js`, `socket.io`, `socket.io-client` — realtime is Postgres
LISTEN/NOTIFY plus the event-cursor replay in `lib/realtime.ts`; these were leftovers
from a design that was never deployed. `lucide-react`, `clsx`, `tailwind-merge`,
`class-variance-authority`, `@hookform/resolvers`, `react-hook-form`, `date-fns`,
`nanoid`, `dotenv` — nothing imported them (icons are inline SVG, forms are
controlled inputs with `lib/api.ts` validation, date formatting is
`lib/chat-format.ts`, secrets come from the platform).
`@radix-ui/react-avatar`, `@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`,
`@radix-ui/react-scroll-area` — `components/ui/*` look like Radix wrappers and are
not: `Avatar.tsx`, `Modal.tsx` and `IconButton.tsx` are hand-rolled, and
`grep -rl radix .` found the packages only in `package.json`.

`dotenv` removal is safe because nothing relies on it: Next loads `.env.local`
itself, and the standalone scripts (`scripts/*.mjs`) run under `tsx` or take their
environment from the platform.

**How to audit usage without lying to yourself:** grep for `from "pkg"` *and*
`import("pkg"`, include `scripts/*.mjs` (a `--include=*.ts` filter hid `pg` and made
it look unused), and remember that `@types/*` and CLI packages are referenced by
tooling rather than by import.

## `overrides`

```json
"overrides": { "nanoid": "^3.3.18" }
```

`nanoid < 3.3.18` is **high** severity (GHSA-2v37-7h3g-55p8, an unbounded loop in the
custom-generator path). It reaches us only transitively — `next → postcss → nanoid`
and `@tailwindcss/postcss → postcss → nanoid` — and Next does not use the affected
code path, but a `high` in the production tree fails the CI audit gate, and a gate
with documented exceptions rots. This is a patch-level pin inside the range postcss
already allows, so the fix is `overrides` rather than vendoring or waiting.

## Accepted advisories (dev-only, with reasons)

| Advisory | Path | Why it is accepted rather than silenced |
| --- | --- | --- |
| GHSA-67mh-4wv8-2f99 — `esbuild <= 0.24.2`, moderate: its dev server lets any website read responses | `drizzle-kit → @esbuild-kit/esm-loader → @esbuild-kit/core-utils → esbuild@0.18.20` (a nested copy) | The vulnerable behaviour is `esbuild serve`, which MatChat never starts and which is not part of the deployed surface: the loader runs only inside `drizzle-kit generate/push`, on a developer machine. `@esbuild-kit/core-utils` pins `esbuild ~0.18.20` exactly, and `drizzle-kit@0.31.10` *is* the latest stable release, so no fixed version exists to move to. |
| The same chain, re-attributed to `better-auth` | `better-auth` declares `drizzle-kit` as a **peer** dependency, so npm auto-installs it | Fixing this means either omitting peers at install time (`--omit=peer`, which would also drop peers the app does use) or upgrading the auth library wholesale — see the pinning note. |

An override forcing the nested esbuild up was tried and **rejected**: `overrides` on
the nested key left the installed tree reporting `invalid: esbuild@0.18.20 …
overridden`, i.e. a broken `npm ls`, which is worse than a documented moderate
dev-only advisory. A top-level `esbuild` override resolves the conflict by
*downgrading* `tsx`'s esbuild from 0.28 to 0.25 — trading a runtime toolchain's
bundler for a dev-tool advisory. Both were judged worse than recording the issue.

**CI stance:** `npm audit --omit=dev --audit-level=high` is a hard gate (lint job),
so the production tree must stay clean at high and above. Dev-tree moderates are
documented here instead of being added to an ignore file: an ignore list is where
vulnerabilities go to become permanent and invisible.

## Pinning `better-auth` at 1.6.x

1.7.3 exists. It is not installed, deliberately and temporarily:

* the two moderate advisories above are **not** fixed by it (same peer chain), so the
  upgrade buys nothing on the audit;
* it is the component that decides who is logged in — an 1.6 → 1.7 jump changes
  session and password-reset semantics, which is its own regression project
  (`verify:auth`, `e2e-smoke`, `e2e-recovery` green across a full session matrix),
  not a line in a hardening pass;
* mid-hardening dependency churn makes any behavioural difference impossible to
  attribute.

When it is upgraded, do it alone, and re-run `npm run check` plus all three e2e
suites. The same discipline applies to `@better-auth/passkey` and
`@better-auth/core`: they are versioned in lockstep with `better-auth` and are
pinned to the matching 1.6.x release — a passkey upgrade alone would drag in a
newer `better-call` peer and the same 1.7 chain this section refuses.

## Telemetry

`better-auth` ships `@better-auth/telemetry`. In 1.6.26 it is **opt-in**: enabled only
if `BETTER_AUTH_TELEMETRY=1` or `telemetry: { enabled: true }` is set, and it has no
destination unless `BETTER_AUTH_TELEMETRY_ENDPOINT` is configured. MatChat sets
neither, so a deployment sends nothing out. Do not add those variables to a private
deployment: the payload includes hashed project identity, runtime and database type.

## Adding a dependency

1. Can it be left out? Every line below exists because something imports it, and the
   17 removals above happened because nothing did.
2. `npm install --save-exact`? Not by default — but anything that changes request or
   routing behaviour (`next`, `better-auth`, `react`) is pinned exactly, so a deploy
   cannot include an unreviewed minor.
3. Check what it drags in: `npm install <p> --dry-run | tail -1`, then
   `npm ls <p>` and `npm audit --omit=dev --audit-level=high`.
4. Is it a **peer** dependency of something already installed? If so, installing it
   in `devDependencies` does not remove it from a production install (`better-auth`'
   `drizzle-kit` above proves it).
5. Add the row here with the importing file, or the gate fails.
