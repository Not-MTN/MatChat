# Dependencies

**The rule:** a new dependency needs a line in this file, and a line here needs the
file that imports it. `npm run verify` fails if a `package.json` dependency is not
named below, and fails if a production dependency is imported by nothing — the
asymmetric version of the same idea, so both directions of drift are caught.

Why the rule exists: before it, 17 of 35 packages in `dependencies` were imported
by nothing. That is not untidiness, it is attack surface that ships on every
deploy, plus the install time of a chat app pretending to be a component library.

## Production dependencies (32)

| Package | Why it is here | Imported by |
| --- | --- | --- |
| `@fontsource-variable/inter` | Inter as a self-hosted variable file, imported by `app/globals.css`. The app named "Inter" in `--font-sans` for months without ever shipping it, so every screen rendered in the OS fallback — three different designs depending on the viewer. Self-hosting rather than `next/font/google` because the build has no network to Google's font CDN and because a third-party origin would have to be allowed in the CSP for no benefit. | `app/globals.css` |
| `@fontsource-variable/vazirmatn` | The same treatment for the Arabic script (Persian UI). `fa` had no font of its own, so it fell back to whatever the OS offered — and to `Georgia, serif` in a few old rules. Listed after Inter in the stack so Latin runs stay Inter and Persian runs pick this by `unicode-range`. | `app/globals.css` |
| `@fontsource/roboto-slab`, `@fontsource/playfair-display`, `@fontsource/bebas-neue`, `@fontsource/permanent-marker`, `@fontsource/bangers`, `@fontsource/pixelify-sans`, `@fontsource/orbitron`, `@fontsource/caveat` | The eight display typefaces a person can pick for their profile name (Slab, Elegant, Poster, Marker, Comic, Pixel, Future, Handwritten). A name typeface that is only named in a font stack renders as whatever the viewer's device has, so the person who chose it and the person looking at it see different cards. Self-hosted for the same reasons as Inter. One weight and the Latin subset of each is imported, about 170 KB of woff2 in total, and a browser downloads a file only when a name on screen uses it. No transitive dependencies; OFL-1.1 except Roboto Slab and Permanent Marker (Apache-2.0). | `app/globals.css` |
| `sharp` | Decodes, bounds and converts uploaded emoji images to 128px WebP while preserving supported animations. | `app/api/emojis/prepare/route.ts` |
| `next` | The framework. Pinned to an exact version — a patch bump of the router is a deployment change, not a routine one. | everything |
| `react`, `react-dom` | Pinned to 19.2.8 alongside Next 16.4.6. | components |
| `better-auth` | Sessions, credentials, password reset, e-mail verification, account linking. See the versioning note below. | `lib/auth.ts`, `app/api/auth/[...all]` |
| `@better-auth/passkey` | WebAuthn/passkey login and management (docs/PASSKEYS.md). Split out of `better-auth` core in 1.4.0, so it is kept in the same 1.7.x family as `better-auth` — see the versioning note. Pulls in `@simplewebauthn/server` (verification) and `@simplewebauthn/browser` (ceremonies) transitively. | `lib/auth.ts` (server), `lib/auth-client.ts` (client) |
| `@better-auth/core` | The shared endpoint-context types `@better-auth/passkey` builds on; kept aligned with `better-auth` and the passkey plugin. | `lib/auth.ts` (type-only) |
| `drizzle-orm` | Query builder + migrations runtime. | `lib/db.ts`, `lib/*` queries |
| `@neondatabase/serverless` | The Postgres driver that works in a serverless function (no pooled TCP). | `lib/db.ts` |
| `pg` | **Not redundant.** Used by the deploy-time migrator, which must run before the app's own driver is available: dynamic `await import("pg")` in `app/api/migrate/route.ts` and in `scripts/vercel-migrate.mjs`. | those two files |
| `nodemailer` | Optional, low-volume Gmail SMTP transport for a deployment that has a dedicated Gmail inbox but no custom domain. It is externalized from the Next server bundle because it opens a Node TLS socket. | `lib/email.ts` |
| `zod` | Every request body and query string, plus config parsing. Version 4 — `refine`/`superRefine` semantics differ from 3, so this is not a drop-in. | `lib/api.ts`, all routes |
| `@tanstack/react-virtual` | Dynamically measured message-row windowing for long chat histories, with an accessible full-list alternative. | `components/chat/MessageList.tsx` |
| `@tanstack/react-query` | Client cache, and the `pending/sent/failed` message state machine. | `components/providers.tsx`, `lib/*` hooks |
| `@vercel/blob` | The `blob` storage backend, including `issueSignedToken` for direct uploads. | `lib/storage.ts`, `lib/upload-direct.ts` |
| `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` | S3/R2/MinIO backend + presigned `PUT`. Both are dynamically imported **only** when an S3 bucket is configured, so a deployment without one never loads the SDK. | `lib/storage.ts`, `lib/upload-direct.ts` |
| `web-push` | RFC 8030/8291 push payload encryption and sending. | `lib/push.ts` |
| `framer-motion` | AnimatePresence in the chat list. Kept despite the size because removing it means rewriting list animation behaviour. | `components/chat/ChatList.tsx` |
| `sonner` | Toasts, including the offline/reconnect notices. Used in 19 files. | `components/**` |
| `qrcode` | Renders the identity-verification safety number as a QR code, so two people can check each other's keys by scanning instead of reading sixty digits aloud. Dynamically imported when the verify sheet opens, so it is not in the main bundle. | `components/chat/SecretVerifyQr.tsx` |
| `jsqr` | Decodes a verification code from a screenshot, which is the only way to scan on a desktop browser — `BarcodeDetector` is not implemented there. Runs entirely on the device; the image is never uploaded. | `components/chat/SecretVerifyQr.tsx` |
| `tsx` | **In `dependencies` on purpose.** The self-hosted cron path is `npm run jobs:cleanup`, which runs a `.ts` file; on an install without dev dependencies, `tsx` is what makes that possible. | `package.json` scripts |

## Declared development dependencies (19)

`typescript`, `eslint`, `eslint-config-next`, `tailwindcss`, `@tailwindcss/postcss`,
`drizzle-kit`, `@electric-sql/pglite`, `jsdom`, `@playwright/test`, `@types/node`,
`@types/react`, `@types/react-dom`, `@types/pg`, `@types/jsdom`, `@types/web-push`,
`@types/qrcode`, `pngjs`, `@types/pngjs`, `babel-plugin-react-compiler`.

`babel-plugin-react-compiler` supports the opt-in Next.js build trial documented in
[REACT_COMPILER_TRIAL.md](REACT_COMPILER_TRIAL.md); it is not enabled by default.

`pngjs` is named explicitly even though `qrcode` already pulls it in: the UI suite
decodes the verification code's PNG to prove the rendered image is actually
scannable, and importing a transitive package on trust is how an install layout
change becomes a broken test.

`@playwright/test` drives the browser tests in `e2e/` (`npm run verify:e2e`). It is
kept out of `npm run check` because it needs a real Chromium. Install the browser
and run it locally with:

    npx playwright install chromium && npm run verify:e2e

The suite covers browser WebCrypto, verification QR images, real countdowns,
notifications and two-device secret chats. It has been run in Chromium against a
production demo build. The browser job in `docs/ci.yml` builds that fixture and
runs the suite separately; it must be pushed and run before remote CI is verified.
For an already-running server, set `E2E_BASE_URL`.

Two of these are worth explaining, because both are the kind of decision that gets
"fixed" wrongly later:

* **`drizzle-kit` is declared as a dev dependency but is also a Better Auth peer.**
  Migration *generation* is authoring; migration *application* uses
  `scripts/vercel-migrate.mjs` and committed SQL with `pg`. npm may still install
  `drizzle-kit` with `--omit=dev` to satisfy the peer, and its ESM loader is the
  source of the accepted advisory below. The current lockfile has 0.31.10.
* **`@types/web-push` is needed, not decorative.** `web-push` ships no `.d.ts`
  (`node_modules/web-push/` contains `src/`, `package.json`, `LICENSE`), so without
  this package `lib/push.ts` does not typecheck.

## Removed (17)

`pusher`, `pusher-js`, `socket.io`, `socket.io-client` — realtime uses
an in-process bus plus durable event polling and cursor replay (Neon HTTP has no
LISTEN/NOTIFY); these were leftovers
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
"overrides": { "@vercel/cli-config": "0.3.8", "nanoid": "^3.3.18", "sharp": "0.35.5" }
```

`nanoid < 3.3.18` is **high** severity (GHSA-2v37-7h3g-55p8, an unbounded loop in the
custom-generator path). It reaches us only transitively — `next → postcss → nanoid`
and `@tailwindcss/postcss → postcss → nanoid` — and Next does not use the affected
code path, but a `high` in the production tree fails the CI audit gate, and a gate
with documented exceptions rots. This is a patch-level pin inside the range postcss
already allows, so the fix is `overrides` rather than vendoring or waiting.

## Accepted moderate advisories

| Advisory | Path | Why it is accepted rather than silenced |
| --- | --- | --- |
| `@fontsource-variable/inter` | Inter as a self-hosted variable file, imported by `app/globals.css`. The app named "Inter" in `--font-sans` for months without ever shipping it, so every screen rendered in the OS fallback — three different designs depending on the viewer. Self-hosting rather than `next/font/google` because the build has no network to Google's font CDN and because a third-party origin would have to be allowed in the CSP for no benefit. | `app/globals.css` |
| `@fontsource-variable/vazirmatn` | The same treatment for the Arabic script (Persian UI). `fa` had no font of its own, so it fell back to whatever the OS offered — and to `Georgia, serif` in a few old rules. Listed after Inter in the stack so Latin runs stay Inter and Persian runs pick this by `unicode-range`. | `app/globals.css` |
| GHSA-67mh-4wv8-2f99 — `esbuild <= 0.24.2`, moderate: its dev server lets any website read responses | `drizzle-kit → @esbuild-kit/esm-loader → @esbuild-kit/core-utils → esbuild@0.18.20` (a nested copy) | The vulnerable behaviour is `esbuild serve`, which MatChat never starts; the loader is used for `drizzle-kit generate/push`. npm also includes this chain in `--omit=dev` audit because of the Better Auth peer, so it must not be described as absent from the production dependency tree. `@esbuild-kit/core-utils` pins `esbuild ~0.18.20` exactly, and `drizzle-kit@0.31.10` *is* the latest stable release, so no fixed version exists to move to. |
| The same chain, re-attributed to `better-auth` | `better-auth` declares `drizzle-kit` as a **peer** dependency, so npm auto-installs it | The Better Auth 1.7.20 upgrade did not remove this peer chain. npm suggests a breaking downgrade of drizzle-kit to 0.18.1, which has not been accepted. |

An override forcing the nested esbuild up was tried and **rejected**: `overrides` on
the nested key left the installed tree reporting `invalid: esbuild@0.18.20 …
overridden`, i.e. a broken `npm ls`, which is worse than a documented moderate
toolchain advisory. A top-level `esbuild` override resolves the conflict by
*downgrading* `tsx`'s esbuild from 0.28 to 0.25 — trading a runtime toolchain's
bundler for a dev-tool advisory. Both were judged worse than recording the issue.

**CI stance:** `npm audit --omit=dev --audit-level=high` is a hard gate (lint job),
so the production tree must stay clean at high and above. The four moderates reported even with `--omit=dev` are
documented here instead of being added to an ignore file: an ignore list is where
vulnerabilities go to become permanent and invisible.

## Better Auth version alignment

The lockfile currently resolves `better-auth`, `@better-auth/core`, and
`@better-auth/passkey` to 1.7.20. Their package.json ranges are `^1.7.20`, not
exact pins. Upgrade the three together and rerun the auth, browser and recovery
suites; the local test results are not a substitute for remote CI or real-device
passkey testing. The 1.7 upgrade does not eliminate the moderate drizzle-kit
peer advisory described above.

## Telemetry

`better-auth` ships `@better-auth/telemetry`. In the installed 1.7.20 package it is **opt-in**: enabled only
if `BETTER_AUTH_TELEMETRY=1` or `telemetry: { enabled: true }` is set, and it has no
destination unless `BETTER_AUTH_TELEMETRY_ENDPOINT` is configured. MatChat sets
neither, so a deployment sends nothing out. Do not add those variables to a private
deployment: the payload includes hashed project identity, runtime and database type.

## Adding a dependency

1. Can it be left out? Every line below exists because something imports it, and the
   17 removals above happened because nothing did.
2. Review version ranges and commit the lockfile. Next and React are exact pins;
   Better Auth uses aligned caret ranges and is locked by `package-lock.json`. Use
   `npm ci` for repeatable deployments rather than assuming ranges are exact pins.
3. Check what it drags in: `npm install <p> --dry-run | tail -1`, then
   `npm ls <p>` and `npm audit --omit=dev --audit-level=high`.
4. Is it a **peer** dependency of something already installed? If so, installing it
   in `devDependencies` does not remove it from a production install (`better-auth`'
   `drizzle-kit` above proves it).
5. Add the row here with the importing file, or the gate fails.
