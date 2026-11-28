# MatChat

A private messaging web app — Telegram-style dark chat UI on Next.js.

## Run it

```bash
npm install
npm run dev          # with DATABASE_URL → Neon; without it → auto-boots a seeded in-memory demo DB
npm run dev:demo     # same, explicit demo mode (shows demo-account helpers at build time)

npm run verify       # query layer + validation against real Postgres (PGlite)
npm run verify:ui    # components in a DOM: popover/emoji-scroll behaviour
```

If `DATABASE_URL` is not set, development now falls back to the seeded
in-memory database automatically — the app never boots with an inert DB stub
that makes login/uploads fail silently. Production (`next build` / Vercel)
never uses the fallback: it requires a real `DATABASE_URL`.
`/api/health` reports which mode you're in (`checks.DATABASE_URL` = `ok` |
`demo` | `missing` | `error` | `missing_tables`).

Demo sign-in (only when running on the demo database): `demo@matchat.app` / `demo1234`

## What it supports

- Direct chats with presence, typing-style loaders, day pills and message bubbles
- **Groups**: create multi-person chats (you become owner), see member counts and
  coloured sender names, and manage them in Group info — owner can rename/add/
  remove members, anyone can leave (owner leaving transfers ownership)
- **Channels (broadcast)**: create a one-to-many channel where only you (the
  owner) can post; subscribers follow and read/react. Grow your audience in
  Channel info (add/remove subscribers, rename) and unsubscribe at any time.
  Subscriber posting is blocked server-side.
- Replies, edits, soft-delete, emoji **reactions**, categorized/searchable emoji picker
- **Edit history**: every edit remembers the version it replaced, and the sender
  can restore any older version from the message's ⋯ menu — a restore is recorded
  as another edit, so nothing is ever overwritten without being remembered
- **Advanced search**: message search narrows by sender (`from:`), attachment kind
  (photos, videos, voice, files, links) and a date window — every filter is applied
  server-side through the same membership join, so it can only ever narrow what you
  can already see, and a filter alone (with no text) is a valid search. There are
  two boxes: the sidebar searches everything you can see, and the magnifier in a
  chat's header searches that conversation only (the same endpoint with a `chatId`
  that narrows on top of the membership join, never instead of it). **A result is
  the message, not a pointer to its chat** — tapping one opens the thread, splices
  in the surrounding history if the row is outside the loaded window, scrolls to it
  and flashes it, which is the whole reason to search for something you read in May
- **Saved Messages**: a personal self-chat, always pinned above your chat list,
  for notes, links and forwarded media. It is an ordinary chat under the hood
  (forwards, search and export all work) with no counterpart, so it never shows
  presence or receipts — and it is created lazily on first tap, exactly once per
  user (a partial unique index makes racing creations collapse into one)
- **Secret chats**: end-to-end encrypted one-to-one chats, started from a
  contact's profile. Messages are encrypted on your device (X25519 → HKDF →
  AES-256-GCM) before they leave it and decrypted only on the recipient's —
  the server relays your public key and stores ciphertext, and never sees the
  plaintext. Encrypted attachments and optional local encrypted search are
  supported; forwarding and server-side search/export do not reveal plaintext.
  The chat list and push previews show a fixed lock label instead of a snippet.
  Secret chat has not had an independent security review and does not provide
  forward secrecy against compromise of the stored device keyring. See
  `docs/SECRET_CHAT_LIMITATIONS.md` before relying on it.
- **Rich text** inline in any message: `**bold**`, `__italic__`, `~~strikethrough~~`,
  `` `code` `` and `||spoiler||` (tap to reveal). Spoiler text is sealed out of the
  chat-list preview, push previews and search results — the surfaces without the
  reveal interaction — while mentions and links inside a formatted span still resolve
- **Drafts**: your un-sent message follows you across chats, tabs and devices — the
  text, a reply quote, and any photos/files you've staged all come back with the
  composer and autosave as you go. Staging an upload no longer commits it: picked
  media lands in the composer as removable chips and goes out when you press send
  (timed media still sends directly, since a self-destruct timer belongs to a send,
  not to a week-old draft)
- **Threads**: "Reply in thread" from a message's ⋯ menu (or the chip under a message
  that already has one) opens a panel with the root at the top and its replies below,
  and you answer there. Threads are one level deep — a reply to a reply joins the
  original thread, so nothing is buried three clicks from where it was said — and the
  chat line shows only the roots, with a count on each. Replies are not invisible:
  they keep the chat at the top of your list, they arrive in your export and your
  search results, and jumping to one from a notification opens the thread it lives in
- **Undo send** (off by default, in Settings → Other settings): give yourself 3, 5
  or 10 seconds before a send leaves the device, with **Undo** on the strip above the
  composer. It is a delay, not a retract — nothing is stored, counted, exported or
  notified until the window closes, so cancelling one leaves no trace anywhere; and a
  strip that said "sent" while the request was still in the tab would be the kind of
  confirmation this app refuses to print. Leaving the tab while a send is waiting
  *sends* it rather than dropping it; only Undo stops it
- **Pinned messages**: pin from a message's ⋯ menu or the chat's list entry, and a
  bar at the top of the thread jumps to the pinned message or unpins it. The pin is a
  link to the message, not a copy — an edited or deleted target stays honest instead
  of showing a stale snapshot
- **Polls**: "Create poll" in the attachment sheet — a question, 2–10 distinct
  options, single- or multi-choice. One ballot per person; voting again replaces your
  previous vote rather than adding to the tally, and the counts are computed from the
  votes so a message's stored text can never disagree with them
- **Location**: a map pin with the coordinates the sender actually had, rendered as a
  link out to the map rather than an embedded tile, so no third-party map script or
  key is needed to read a message
- **Scheduled send**: queue a message for a specific minute (at least half a minute
  out, at most a year). It lives in a queue table, not in the thread, so nothing can
  leak it early; a strip above the composer lists what is waiting and cancels it.
  Delivery no longer waits for you to point a cron at the app — a queue nobody
  drains is a message that never arrives, so the app drains its own: a timer in any
  long-lived process (container, VM, `npm run dev`), and the realtime stream's own
  tick, which is what covers a serverless deployment with no scheduler at all. All
  of them share the database lease with the HTTP endpoint and the CLI, so a message
  is delivered once however many fire. It goes out through the same path as a live
  send — same participant check, same push fan-out — and a row that cannot be sent
  is retried up to five times and then reported with the reason
  (`docs/JOB_SCHEDULING.md`)
- **Export a chat**: JSON or plain text, from the chat's menu. It walks the same
  paginated reader the thread uses, so an export can never contain a message the
  person exporting could not already read, and it carries attachment filenames and
  sizes but no storage keys and no signed URLs
- **Delivery state on your own bubbles**: a clock while the send is in flight, a tick
  when the server has it, a double tick when they have read it, and a tap-to-retry mark
  when it failed. A retry repeats the same *attempt* rather than the message — each send
  carries an idempotency key, so a lost response cannot turn into a duplicate that
  everyone in the chat has to read past
  with a Telegram-style **Frequently used** section (most-used emoji and reactions
  float to the top; the quick-reaction strip adapts to what you actually use)
- **Stickers**: built-in animated packs (Reactions, Love, Hands, Party, Animals,
  Cats, Food — Google's Noto animated emoji) with pack tabs, search and recents
- **GIFs**: trending + search via GIPHY or Tenor when `GIPHY_API_KEY` /
  `TENOR_API_KEY` is set (see [`docs/GIF_SETUP.md`](docs/GIF_SETUP.md)); otherwise a curated "famous GIFs" grid. Keys stay
  server-side (`/api/gifs`), and the tab remembers your most-used GIFs
- **Staff & permissions**: a role ladder (owner → admin → curator) with an
  auditable grant trail, an owner-only panel, an env-var bootstrap for the first
  owner, and a public **official tick** worn by the owner alone
  ([`docs/ADMIN_ROLES.md`](docs/ADMIN_ROLES.md))
- **Music**: an **admin-curated catalog** — platform admins upload songs whose
  name/artist/album/cover are auto-detected from the file's own tags (typed in
  only when the file can't answer; junk names like `ekxoo91.mp3` are caught
  and looked up online, missing covers and synced lyrics are fetched online
  too, duplicates are refused by content hash, BPM/key/track numbers are
  analysed from the audio, and a Scan & fix tool cleans junk and duplicate
  rows and backfills analysis on old ones), build playlists, and the **AI**
  (any OpenAI-compatible key, or a labelled offline fallback) generates mood
  playlists and a personalised "Made for you" shelf. Home / Search / Library
  tabs, a global player with queue, and **Liked Songs** + history that follow
  your account across devices. No external providers, no previews —
  see [`docs/MUSIC.md`](docs/MUSIC.md). Demo mode ships four offline-playable,
  fully-labelled songs so everything works without any network
- **Games**: turn-based games anchored to the chat they were started in —
  challenge anyone from a direct chat's attach menu, and the invite, the live
  board and the final result are ONE card in the thread (no separate result
  messages, no transcript refetch per move). The server owns every rule: the
  engine judges moves, a compare-and-swap serializes races, and only the
  invited person can accept. A **Games hub** pane beside Music lists what is
  waiting on your move, your history and your lifetime record. Realtime rides
  the existing SSE stream — pointer frames, no polling, no new infrastructure.
  Nine registry kinds ride one engine contract — Tic-Tac-Toe, Connect 4,
  8-Ball Pool, Hokm (four-player and duel), Chess, UNO (four-player and duel),
  whose other hands, draw-pile order and open Wild are redacted per viewer, and
  Backgammon, whose dice are rolled from the same stored seed the dealt games
  use for their deals; each one added a rules module, a board and a registry
  line rather than infrastructure. See [`docs/GAMES.md`](docs/GAMES.md); the
  8-ball architecture/feasibility study lives in
  [`docs/POOL_FEASIBILITY.md`](docs/POOL_FEASIBILITY.md), and the in-progress
  MatChat Estates (property-trading) architecture audit and phase plan live in
  [`docs/MONOPOLY_AUDIT.md`](docs/MONOPOLY_AUDIT.md). Demo mode seeds nine
  games, including an invite waiting for you, live boards to move on (Connect 4,
  8-ball, chess, a hokm duel, a four-seat UNO table and a backgammon race with
  you on the bar) and one you already won
- Sending **files, photos, videos, voice messages, video messages and songs/audio**
- **Timed media (self-destructing)**: send a single photo, video or video message
  with a 5/10/30/60s timer. Recipients see a sealed "Timed photo" tile until they
  open it; the first recipient to open it starts the one shared countdown, and
  when it reaches zero the server deletes the row and its bytes for everyone.
  The sender always sees their own media and looking at it never starts the
  clock — the window belongs to the recipient. Sealed content is withheld from
  thread reads, the chat-list preview, search and push previews alike
- **Settings → Privacy & security**: who can see your last-seen/online (everyone,
  contacts, nobody) and read receipts — enforced server-side
- **Notifications** preference and a lightweight presence heartbeat
- **Settings → Security**: change your password (requires the current one) and
  manage **active sessions** — review/revoke devices and "log out everywhere else"
- **Passkeys**: sign in with your face, fingerprint or a security key
  (WebAuthn), with browser autofill (conditional UI) on the login page, and
  register/remove passkeys in Settings → Security. Registration requires the
  live session AND a cleared two-step gate, so a locked or stolen shell cannot
  plant a credential on the account — see [`docs/PASSKEYS.md`](docs/PASSKEYS.md)
- **Reporting and moderation**: people can report users and non-timed messages;
  admins and owners can review and resolve reports in Settings → Privacy &
  security → Password & sessions → Moderation. Secret-message content remains
  unavailable to the server. Admins and owners can separately suspend and
  reinstate eligible accounts; resolving a report alone does not suspend anyone.
  See [`docs/MODERATION.md`](docs/MODERATION.md) for enforcement and limits.

## Sending media & storage

Uploads work with **no storage account configured**: the backend is chosen
automatically — S3-compatible → Vercel Blob → local disk (dev) → a Postgres
`file_objects` table for serverless hosts, where the filesystem is read-only.
If a configured S3/Blob backend is temporarily broken, uploads now fall through
to the next backend instead of hard-failing, and the Postgres fallback can
self-create its `file_objects` table if an older deployment is missing that
migration. The database keeps only small metadata rows for attachments; add
`BLOB_READ_WRITE_TOKEN` (one click on Vercel) or the `STORAGE_*` variables to
move the bytes into a real object store and lift the 4 MB fallback cap.

Vercel Blob stores may be **public or private**. The access mode is detected
automatically on first upload (or pinned with `BLOB_ACCESS=public|private`).
Private blobs are served through the authenticated `/api/files` route rather
than a direct CDN URL, so chat-participant checks still apply on every read.

See [`docs/FILE_STORAGE_SETUP.md`](docs/FILE_STORAGE_SETUP.md).

Profile photos are uploaded the same way (Edit profile → tap the avatar); images
are downscaled in the browser before they are sent.

## Documentation

Everything an operator needs, in `docs/`:

| File | What it covers |
| --- | --- |
| [`EMAIL_SETUP.md`](docs/EMAIL_SETUP.md) | Provider setup (Resend / Postmark / SendGrid / local outbox), what the verification and reset tokens are, and the rate limits around them |
| [`FILE_STORAGE_SETUP.md`](docs/FILE_STORAGE_SETUP.md) | Backends, the **bucket CORS rule** direct uploads need, and what happens when no object store is configured |
| [`OBSERVABILITY.md`](docs/OBSERVABILITY.md) | Log format, `MATCHAT_LOG_LEVEL`, how `requestId` correlation is bound, what the logger refuses to print, and how to read the in-process counters |
| [`JOB_SCHEDULING.md`](docs/JOB_SCHEDULING.md) | Both scheduled jobs (cleanup, scheduled-send delivery) on Vercel, containers and locally; the lease, the status codes, and how to tell each one is actually running |
| [`MODERATION.md`](docs/MODERATION.md) | What a report contains, what an operator is shown and logged, and the enforcement MatChat deliberately does not fake |
| [`ADMIN_ROLES.md`](docs/ADMIN_ROLES.md) | The owner / admin / curator ladder, how the first owner is bootstrapped, how roles are granted and audited, and what the official tick does and does not mean |
| [`PUSH_NOTIFICATIONS_SETUP.md`](docs/PUSH_NOTIFICATIONS_SETUP.md) | VAPID keys and how delivery is tracked |
| [`CSP.md`](docs/CSP.md) | The nonce-based shell Content-Security-Policy: what it allows, what it forbids, and how to verify it live |
| [`STYLESHEET.md`](docs/STYLESHEET.md) | How `app/globals.css` is organised, why the games chrome is a subject sheet in `app/styles/`, why cascade layers were rejected, and how a check should read CSS |
| [`PASSKEYS.md`](docs/PASSKEYS.md) | WebAuthn passkeys: the two-step-gated management model, how the RP id is derived, and the host-binding caveat |
| [`ACCESSIBILITY.md`](docs/ACCESSIBILITY.md) | The dialog focus contract, the focus-visibility split, reduced-motion behaviour and the skip lane — and what the harness pins |
| [`RTL.md`](docs/RTL.md) | Persian interface language: the logical-property mirroring contract, what stays physical on purpose, and what a full translation layer would still add |
| [`MOTION.md`](docs/MOTION.md) | The motion token layer, the entrance set, press feedback (`mc-press`), reduced-motion interplay, and the dead-CSS policy — all pinned by ui §59 |
| [`GIF_SETUP.md`](docs/GIF_SETUP.md) | Tenor/Giphy keys and the keyless fallback |
| [`LYRICS.md`](docs/LYRICS.md) | LRCLIB lookup, synced lyrics, local caching, privacy and limitations |
| [`MUSIC.md`](docs/MUSIC.md) | Free music player: providers, zero-cost rules, and what works on iOS / Android / desktop |
| [`ANDROID.md`](docs/ANDROID.md) | The native Android app (Kotlin/Compose): screens, cold-start & reliability rules, the in-app updater, the CI pipeline, and the known gaps |
| [`WINDOWS.md`](docs/WINDOWS.md) | The Windows desktop app (Electron): install, deep links, tray, downloads, the update feed, and the CI pipeline |
| [`OVERHAUL.md`](docs/OVERHAUL.md) | The cross-platform overhaul final report: per-platform status, the honest support matrix, and everything unverified |
| [`PLATFORM_AUDIT.md`](docs/PLATFORM_AUDIT.md) | The full audit of the native Android app, Windows app and release pipeline: findings, severities, fixes, and accepted risks |
| [`GAMES.md`](docs/GAMES.md) | Turn-based games: the two-table model, one card per session, server-authoritative play, the No-Polling Rule, and the four touches that add a game |
| [`ESTATES_PLAYABILITY_REVIEW.md`](docs/ESTATES_PLAYABILITY_REVIEW.md) | The Monopoly (Estates) playability pass: what was found and fixed across moves, races, dice, ownership, controls and context, and what still needs a deployed multi-device soak |
| [`CALLS.md`](docs/CALLS.md) | WebRTC signalling, TURN, and the mesh limit |
| [`DESIGN_BACKLOG.md`](docs/DESIGN_BACKLOG.md) | The agreed design, UX and performance backlog: status of every item, the minimalism rules that govern them, the dropped list, and the wave order |
| [`REACT_COMPILER_TRIAL.md`](docs/REACT_COMPILER_TRIAL.md) | Opt-in compiler build trial, results and limitations |
| [`DEPENDENCIES.md`](docs/DEPENDENCIES.md) | Every dependency and why it is installed, what was removed, and the advisories accepted with reasons |
| [`HARDENING_PLAN.md`](docs/HARDENING_PLAN.md) | The production-hardening plan, phase by phase, with what each phase verified |
| [`HARDENING_REPORT.md`](docs/HARDENING_REPORT.md) | The finished hardening report: exact test results, every environment variable, what was and was not verified, and the honest score per subsystem |
| [`ci.yml`](docs/ci.yml) | The CI pipeline itself (typecheck → lint → migrations → parity → limits → all five suites → prod-dependency audit → build → four e2e suites). Copied to `.github/workflows/ci.yml` by a human, because a GitHub App is not allowed to write workflow files |

`cp docs/ci.yml .github/workflows/ci.yml` installs the gate; `npm run verify` fails if the two
ever differ, so a working tree cannot run a CI file that is not the documented one.

Environment variables all live in [`.env.example`](.env.example), which links to the
doc that explains each one. `npm run verify` fails if any of those links stops
resolving, so the docs cannot quietly drift away from the code.
