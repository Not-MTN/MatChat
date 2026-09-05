# MatChat

A private messaging web app — Telegram-style dark chat UI on Next.js.

## Run it

```bash
npm install
npm run dev          # needs DATABASE_URL
npm run dev:demo     # runs fully in-browser with a seeded in-memory DB

npm run verify       # query layer + validation against real Postgres (PGlite)
npm run verify:ui    # components in a DOM: popover/emoji-scroll behaviour
```

Demo sign-in (only in demo mode): `demo@matchat.app` / `demo1234`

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
- Sending **files, photos, videos, voice messages, video messages and songs/audio**
- **Settings → Privacy & security**: who can see your last-seen/online (everyone,
  contacts, nobody) and read receipts — enforced server-side
- **Notifications** preference and a lightweight presence heartbeat
- **Settings → Security**: change your password (requires the current one) and
  manage **active sessions** — review/revoke devices and "log out everywhere else"

## Sending media & storage

Uploads work with **no storage account configured**: the backend is chosen
automatically — S3-compatible → Vercel Blob → local disk (dev) → a Postgres
`file_objects` table for serverless hosts, where the filesystem is read-only.
The database keeps only small metadata rows for attachments; add
`BLOB_READ_WRITE_TOKEN` (one click on Vercel) or the `STORAGE_*` variables to
move the bytes into a real object store and lift the 4 MB fallback cap.

See [`docs/FILE_STORAGE_SETUP.md`](docs/FILE_STORAGE_SETUP.md).

Profile photos are uploaded the same way (Edit profile → tap the avatar); images
are downscaled in the browser before they are sent.
