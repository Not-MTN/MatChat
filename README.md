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
  with a Telegram-style **Frequently used** section (most-used emoji and reactions
  float to the top; the quick-reaction strip adapts to what you actually use)
- **Stickers**: built-in animated packs (Reactions, Love, Hands, Party, Animals,
  Cats, Food — Google's Noto animated emoji) with pack tabs, search and recents
- **GIFs**: trending + search via GIPHY or Tenor when `GIPHY_API_KEY` /
  `TENOR_API_KEY` is set (see [`docs/GIF_SETUP.md`](docs/GIF_SETUP.md)); otherwise a curated "famous GIFs" grid. Keys stay
  server-side (`/api/gifs`), and the tab remembers your most-used GIFs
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
