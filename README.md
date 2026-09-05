# MatChat

A private messaging web app — Telegram-style dark chat UI on Next.js.

## Run it

```bash
npm install
npm run dev          # needs DATABASE_URL
npm run dev:demo     # runs fully in-browser with a seeded in-memory DB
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

File bytes are kept **out of the hot path** and stored in object storage (cloud
or a local backend; a size-capped Postgres fallback keeps uploads working on
read-only serverless filesystems). The DB only holds small metadata rows. See
[`docs/FILE_STORAGE_SETUP.md`](docs/FILE_STORAGE_SETUP.md) to connect AWS S3,
Cloudflare R2, MinIO or Supabase Storage — copy `.env.example` for all variables.
