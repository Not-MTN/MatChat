# File, photo, video & voice storage

MatChat lets you send **photos, videos, voice messages, video messages, songs/audio
and any document**. The rule that keeps your database small is simple:

Attachments keep one tiny metadata row in Postgres (type, URL, size, mime,
duration). The **bytes** live in an object store, picked automatically from
whatever the environment offers — most capable first:

| # | Backend | Used when | Where bytes live | Per-file limit |
|---|---|---|---|---|
| 1 | **S3-compatible** | `STORAGE_*` vars set | AWS S3 / Cloudflare R2 / MinIO / Supabase | 20–200 MB by type |
| 2 | **Vercel Blob** | `BLOB_READ_WRITE_TOKEN` set | Vercel Blob store (public **or private**) | 20–200 MB by type |
| 3 | **Local disk** (dev / demo) | the upload folder is writable | `.data/uploads` (or `STORAGE_UPLOAD_DIR`) | 20–200 MB by type |
| 4 | **Postgres** `file_objects` | none of the above | a `bytea` row in your existing DB | **4 MB** |

So the feature works **out of the box everywhere**, with no storage account:

* in local dev / the demo it writes to disk (fast, and files survive restarts);
  `npm run dev` with no `DATABASE_URL` now auto-boots the seeded in-memory
  database too, so a bare `npm run dev` has both a working database and working
  uploads — no `MATCHAT_DEMO=1` needed;
* on a serverless host (Vercel, Lambda, …) the filesystem is read-only — and even
  a writable `/tmp` is thrown away between invocations — so it falls back to the
  `file_objects` table instead of failing. **This is what used to break every
  upload**: the local-disk backend was the only fallback, so `POST /api/uploads`
  returned `500 Upload failed` on Vercel and images/voice notes never sent.

The Postgres fallback is capped at 4 MB per file (serverless platforms reject
larger request bodies anyway, before your code ever runs). To send big videos,
connect backend 1 or 2 — it is an env-var change, no code changes.

If a configured S3/Blob backend is present but unhealthy (bad token, missing
bucket permissions, transient outage), MatChat now falls through to the next
backend instead of failing the upload outright. And if an older database is
missing the `file_objects` migration, the Postgres fallback will create that
single table on first use and continue.

`GET /api/uploads` reports the active backend and its limits, and the client asks
it before uploading so an oversized file is refused with a useful message instead
of after a slow upload. Force a backend for testing with
`STORAGE_BACKEND=s3|blob|local|db`.

---

## Recommended on Vercel: Vercel Blob (one click)

1. Vercel dashboard → **Storage** → create a Blob store.
2. Connect it to this project in the intended environment. Configure the
   supplied read-write token, or store ID with Vercel OIDC as described below.
3. Set `STORAGE_BACKEND=blob` to require Blob rather than silently falling back
   to Postgres or another backend, and set `BLOB_ACCESS` to match the store.
   A forced backend also restricts reads: migrate old files first if they live
   in Postgres, S3 or local disk.
4. Redeploy and verify an upload and authorized download. A configured variable
   is not proof the store is reachable. See `docs/DEPLOYMENT_STORAGE_REALTIME.md`.

### Public and private stores

Stores can be created with **public** or **private** access. Set each store's
access mode explicitly to match the store. Direct uploads default to private if
it is unset; a public store therefore needs `BLOB_ACCESS=public`. Proxied writes
may retry an access-mode mismatch when the mode is not configured, but that is
not a substitute for configuring direct uploads correctly.

Where the bytes are *read* from is the part that used to be wrong, and it is
controlled by one variable:

```bash
# Optional. public|private. Default: private (serve through the app).
BLOB_ACCESS=public
```

* **Unset, or `private`** — attachment URLs are `/api/files/<key>`. Every open
  goes through MatChat, which checks the caller is a participant of the chat the
  attachment belongs to before streaming it with `BLOB_READ_WRITE_TOKEN`. This is
  the default because it is the only choice that is correct for a store you did
  not create yourself.
* **`public`** — attachment URLs are the store's own CDN URL. Nothing is served
  through the app, so media loads with no session, no latency and no bandwidth on
  your functions — and **anyone with the URL can read the file**, which for a chat
  app means a message you can already see is readable by whoever you send the link
  to. Choose it deliberately, for a store that only ever holds what you are happy
  to make public.

Set it to `public` on a store that is actually private and every attachment fails
to open; set it on a store that is actually public and you pay for bandwidth you
did not need to.

Direct uploads do not auto-detect access; they use the configured mode, or
private when unset. Proxied writes can retry a mode mismatch, but URL generation
must not guess that an unknown store is public. The mode is a property of the
store, so configure it explicitly in each environment.

Private blobs are never handed to the browser directly (their URLs require a
bearer token), so MatChat serves them through the authenticated
`GET /api/files/...` route instead — the same route that already checks the
caller is a participant of the chat the attachment was sent in. The bytes are
fetched from Vercel with `BLOB_READ_WRITE_TOKEN` and streamed to the viewer.

> **I created my Blob store as Private and uploads say "Couldn't send your
> recording"?** That is this exact configuration interacting with an older
> release of MatChat, which hardcoded public access. Configure `BLOB_ACCESS` to
> match the store and redeploy. For a public store, set `BLOB_ACCESS=public`.

---

## Two stores: chat media and the song catalog

A second Vercel Blob store — the **"songs" store** — can hold the song
catalog so the original store stops accumulating music. Connect it in the
Vercel dashboard (Storage → create a Blob store, e.g. named `songs`, connect
it to this project) and set its token:

```bash
SONGS_BLOB_READ_WRITE_TOKEN=<read-write token for the songs store>
# Optional, same public|private rule as BLOB_ACCESS — but for THIS store only.
SONGS_BLOB_ACCESS=private
```

How the split works:

- **Who decides.** New catalog audio and album covers are uploaded with
  `store: "songs"`. The server re-checks the caller's `music.catalog`
  capability and the kind (audio or cover image only) before minting a single
  key — a client that names the store without the right is refused. Chat
  media never sets it, so it keeps using the original store.
- **Keys carry their store.** Objects minted for the songs store get keys
  under `songs/…` (e.g. `songs/audio/<uuid>.mp3`); everything else stays
  `attachments/…`. The storage layer routes reads, writes, deletes and URL
  minting by that prefix, so a key alone answers "where do these bytes live?".
- **Existing songs are untouched.** Old songs keep their `attachments/…` keys
  and URLs in the original store. The music-serving route reads the songs
  store first for `songs/…` keys and the original store for everything else,
  so the player plays both old and new songs with no per-song configuration.
- **Fallback.** With `SONGS_BLOB_READ_WRITE_TOKEN` unset (dev/demo, or before
  you connect it), catalog uploads fall back to the primary chain exactly as
  before — nothing breaks, nothing is forced.
- **Tokens stay server-side.** Both read-write tokens are used only in
  server-side functions; the browser gets either a short-lived presigned PUT
  URL or an authenticated app route, never a store token.

This is a **new-upload** split, not a migration: nothing already in the
original store moves. To free space later you can copy `attachments/audio/…`
and `attachments/photo/…` objects out of the original store into the songs
store and re-point the catalog rows — a separate, deliberate operation.

---

## Several stores: one pool per purpose, filled in order

The songs split generalises. Stores are grouped into **pools** by what they
hold, and a pool can have **several stores that fill up in order**: when the
first is full, new uploads go to the second, then the third. A pool with no
store of its own keeps using the original store, so you can add pools one at
a time and nothing changes until a store is connected.

| Pool      | Holds                                   | Key prefix          | Env family                     |
|-----------|-----------------------------------------|---------------------|--------------------------------|
| `primary` | everything written before pools existed; the fallback for any pool without a store | `attachments/` | `BLOB_READ_WRITE_TOKEN` |
| `photos`  | photos, stickers, GIFs, avatars         | `photos/`, `photos2/`… | `PHOTOS_BLOB_READ_WRITE_TOKEN` |
| `videos`  | videos, video messages                  | `videos/`, `videos2/`… | `VIDEOS_BLOB_READ_WRITE_TOKEN` |
| `audio`   | voice notes, audio attachments          | `audio/`, `audio2/`…   | `AUDIO_BLOB_READ_WRITE_TOKEN`  |
| `files`   | documents and anything else             | `files/`, `files2/`…   | `FILES_BLOB_READ_WRITE_TOKEN`  |
| `songs`   | the music catalog (opt-in, capability-gated as above) | `songs/`, `songs2/`… | `SONGS_BLOB_READ_WRITE_TOKEN` |

A pool's second, third … store is the same variable with a numeric suffix,
and every companion variable follows the same rule:

```bash
VIDEOS_BLOB_READ_WRITE_TOKEN=<store "matchat-videos-1">
VIDEOS_BLOB_READ_WRITE_TOKEN_2=<store "matchat-videos-2">
VIDEOS_BLOB_ACCESS=private          # optional, per store: VIDEOS_BLOB_ACCESS_2 for the second
VIDEOS_BLOB_CAPACITY_MB_2=950       # optional, per store; BLOB_STORE_CAPACITY_MB sets the default
```

### Two credentials: a token, or the store id

A store is configured by **either** of these, whichever the Vercel dashboard
gave you:

- **A read-write token** — `<POOL>_BLOB_READ_WRITE_TOKEN[_n]`. The long-lived
  secret (`vercel_blob_rw_…`) older stores were connected with; it also works
  from outside Vercel.
- **The store id alone** — `<POOL>_BLOB_STORE_ID[_n]`. This is what
  **Connect Project** sets up today: it adds `…_STORE_ID` and
  `…_WEBHOOK_PUBLIC_KEY`, and *no token*. On Vercel the SDK then signs every
  call with the OIDC token each function invocation carries, so nothing else
  is needed. Off Vercel a store id only counts after `vercel env pull` has
  put a development `VERCEL_OIDC_TOKEN` in `.env.local`; without one the store
  is left out of its pool rather than tried and failed on every upload.

When both are present the token is used. The health report says which
credential holds each store (`"auth": "token"` or `"oidc"`) and which
variable set it.

**The dashboard's spelling for a second store is accepted.** Creating a store
with the environment-variable prefix `VIDEOS2_BLOB` yields
`VIDEOS2_BLOB_STORE_ID`; the app reads that as `VIDEOS_BLOB_STORE_ID_2`. The
same alias applies to every companion (`VIDEOS2_BLOB_ACCESS`,
`VIDEOS2_BLOB_CAPACITY_MB`, `VIDEOS2_BLOB_READ_WRITE_TOKEN`). The primary
pool has no prefix and therefore no alias.

So, per store, the prefix to type into **Advanced Options** when connecting:

| Store                | Prefix         | What Vercel creates              |
|----------------------|----------------|----------------------------------|
| photos               | `PHOTOS_BLOB`  | `PHOTOS_BLOB_STORE_ID`, …        |
| videos (first)       | `VIDEOS_BLOB`  | `VIDEOS_BLOB_STORE_ID`, …        |
| videos (second)      | `VIDEOS2_BLOB` | `VIDEOS2_BLOB_STORE_ID`, …       |
| audio                | `AUDIO_BLOB`   | `AUDIO_BLOB_STORE_ID`, …         |
| files                | `FILES_BLOB`   | `FILES_BLOB_STORE_ID`, …         |
| songs (second)       | `SONGS2_BLOB`  | `SONGS2_BLOB_STORE_ID`, …        |

The OIDC token is handed to the SDK explicitly, per call, together with the
store id. That matters: left to find its own credentials, the SDK falls back
to `BLOB_READ_WRITE_TOKEN` when no OIDC token is present, and a `videos/…`
object would quietly land in the *primary* store while the ledger charged it
to the videos store. Instead, an id-held store that cannot be signed for is
refused before the SDK is called (`BlobCredentialError` in the logs, code
`blob_credential_missing` / `storage_write_fallback`), and the upload takes
the ordinary overflow route — next store in the pool, then the primary chain
— accounted to wherever it really lands. If you see that error on Vercel,
OIDC is switched off for the project: **Project → Settings → Security →
Secure Backend Access with OIDC Federation → Enabled**, then redeploy.

What *"full"* means and how the next store is chosen:

- **Decided before the bytes move.** Vercel has no cheap "how full is this
  store" call, so the app keeps its own ledger (`blob_store_usage`, one row per
  store): every write adds its size, every delete subtracts, and the nightly
  cleanup job replaces the estimate with the store's own `list()` count. At
  upload time the first store in the pool whose remaining room fits the file
  wins. The budget is `<POOL>_BLOB_CAPACITY_MB[_n]`, else
  `BLOB_STORE_CAPACITY_MB`, else **950 MB** (a Hobby store is 1 GB). Set it to
  `0` for a Pro store, where "full" is a bill rather than a failure.
- **Refusals overflow too.** If a store refuses a write anyway, the write moves
  on to the next store in the pool (then down the ordinary chain), the store is
  marked full in the ledger when the error says so, and it is skipped for a
  while otherwise. A browser whose presigned PUT was refused asks
  `/api/uploads/init` again with `retryOf`, and gets a URL for the next store.
- **Keys name their store.** `photos2/photo/<uploader>/<uuid>.jpg` lives in
  the photos pool's second store; reads, deletes and URL minting follow the
  prefix, and a read walks the rest of the pool (then the original store) if
  the object is not where its key says — the overflow case. Not one existing
  key or URL changes meaning.
- **Nothing moves.** This is a new-upload split. The original store stops
  growing once every pool it used to serve has a store of its own.
- **See how full each store is:** `GET /api/health` (with `HEALTH_REPORT_TOKEN`
  in production) lists every configured store with its used MB, budget and
  whether it is marked full.

> **Vercel quota reality check.** On the Hobby plan the 1 GB of Blob storage
> is an *account-wide* allowance shared by all your stores — creating more
> stores does not create more free space. Splitting still buys you isolation
> (a video burst cannot block avatars) and a clean overflow path, but genuine
> extra capacity comes from the Pro plan (usage-billed, `BLOB_STORE_CAPACITY_MB=0`),
> from stores that belong to another Vercel account (their tokens work the
> same way), or from an S3-compatible bucket such as Cloudflare R2 (below).

---

## Recommended: Cloudflare R2 (free tier, S3-compatible)

1. Create a Cloudflare account → **R2 Object Storage** → **Create bucket**
   (e.g. `matchat-attachments`).
2. Optional but recommended: set the bucket to **Public** (bucket settings →
   *Public access*) so media URLs are directly loadable. If you keep it private,
   you'll instead want a Worker to sign URLs.
3. R2 → **Manage R2 API Tokens** → create a token with *Object Read & Write*
   on that bucket. Copy the **Access Key ID** and **Secret Access Key**.
4. On your dashboard the **Endpoint** looks like
   `https://<accountid>.r2.cloudflarestorage.com`.

On Vercel (**Project → Settings → Environment Variables**), add:

```bash
STORAGE_ACCESS_KEY_ID=<your access key id>
STORAGE_SECRET_ACCESS_KEY=<your secret access key>
STORAGE_BUCKET=matchat-attachments
STORAGE_ENDPOINT=https://<accountid>.r2.cloudflarestorage.com
STORAGE_REGION=auto
# Public bucket URL so the app can build media links:
STORAGE_PUBLIC_URL=https://pub-<hash>.r2.dev
```

For **AWS S3** just set `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`,
`STORAGE_BUCKET` and `STORAGE_REGION` (e.g. `us-east-1`); make the bucket public
or set `STORAGE_PUBLIC_URL` to your CloudFront/CDN domain.

For **MinIO / self-hosted** add `STORAGE_ENDPOINT` plus `STORAGE_FORCE_PATH_STYLE=true`.

## Bucket CORS rule — required for direct uploads

Large uploads do **not** pass through the app server. `/api/uploads/init`
authorises the upload and returns a presigned address; the browser then
`PUT`s the bytes straight at the bucket. That is the only way a ~200 MB video
survives on a platform that caps a function request body at a few megabytes.

Because it is the *browser* making that cross-origin request, the bucket must say
the request is allowed. This is not optional and not detectable from the app's
side: without the rule, the preflight fails, the browser reports nothing useful,
and the user sees "the storage service refused the upload".

Add this to the bucket (R2: **Settings → CORS policy**; AWS S3: **Permissions →
CORS**):

```json
[
  {
    "AllowedOrigins": [
      "https://matchat.app",
      "https://www.matchat.app",
      "http://localhost:3000"
    ],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "MaxAgeSeconds": 86400
  }
]
```

* `AllowedHeaders` only needs `Content-Type`: the presigned S3 `PUT` signs `host`
  and the client sends exactly one header, the type the server chose. Adding an
  `x-amz-*` header would break the signature, so an over-broad `*` here buys
  nothing.
* `AllowedOrigins` must list every origin that serves the app, including preview
  URLs if you test uploads there. `*` works and is not dangerous for a
  `PUT`-only rule to a bucket that is not listable — cookies are deliberately not
  sent to the bucket, since the URL itself is the authorisation — but it does let
  any site push objects into your bucket while your presign rate limits are the
  only thing counting, so list your origins.
* `GET`/`HEAD` are included because `STORAGE_PUBLIC_URL` is normally the same
  host; a rule for the host the **PUT** goes to is what matters, i.e. the host in
  `STORAGE_ENDPOINT`, not the read-only CDN host.
* `MaxAgeSeconds` keeps the preflight off every single file: a user sending four
  photos in a row should pay for one preflight, not four.

**Vercel Blob needs nothing**: its `PUT` endpoint accepts cross-origin writes with
a signed token, and the token here is scoped to one pathname, one operation, the
size ceiling and the allowed content types (`issueSignedToken`), so the store
itself rejects an oversized or mis-typed write.

**When the presign path is unavailable** (`STORAGE_BACKEND=fs`, or the Postgres
fallback) `/api/uploads/init` answers `mode: "proxy"` and the file is posted to
`/api/uploads` as it always was, with a lower size ceiling. That is a deployment
fact, not an error, and the UI behaves identically apart from the limit. A
**failed** `PUT` does not silently fall back — the failure is shown instead. The
proxied path cannot carry a file that size, so retrying through it would just
fail again a minute later while the user waits.

A presigned address is short-lived by design: 15 minutes
(`PRESIGN_TTL_SECONDS`), which is longer than any upload on a reasonable
connection and shorter than a forgotten tab. It writes exactly one key, under the
prefix this user's intent reserved, and nothing else.

---

For local dev with a real DB (not demo), files go to `STORAGE_UPLOAD_DIR`
(default `.data/uploads`) and are served back through the authenticated
`GET /api/files/...` route — which also serves the Postgres fallback backend
(and proxies remote stores, so rows written before you connected one still load).

---

## What the UI does

- **📎 paperclip** → attach: *Photo/video*, *Document/file*, *Music/audio*, or
  *Record video message*.
- **🎤 mic** → hold-free voice recorder (tap to start, tap **Send** to finish).
- Multiple files upload together in one message, with a progress strip showing
  the current file and percentage (uploads report real progress via XHR).
- **Photos are shrunk in the browser first** (longest edge 1920px, quality 0.85)
  so a 9 MB phone photo uploads as ~300 KB.
- **Profile photos** are uploaded the same way — *Edit profile* → tap the avatar
  (or drop a file on it). Those are downscaled to 512px. Pasting a URL is still
  available behind "Use a picture link instead".

Recorded clips and uploaded files are first POSTed to `/api/uploads` (bytes →
object storage), which returns metadata. Only that metadata is then sent with
`POST /api/messages` and stored as rows in the `attachments` table.

### Automatic cleanup when a message is deleted

Deleting a message that has media removes both the `attachments` metadata rows
**and** the actual bytes from object storage — so no orphaned files pile up in
your bucket or on your database. This is best-effort: a deletion never fails just
because storage cleanup hit a transient error (the removed rows/objects just get
retried the next time, and any leftover is a harmless orphan).

## Migrations

Attachment metadata columns came in `db/migrations/0001_*.sql`; the Postgres
fallback store is `db/migrations/0005_file_objects.sql`:

```sql
CREATE TABLE "file_objects" (
  "key" text PRIMARY KEY NOT NULL,
  "content_type" text NOT NULL,
  "size" integer NOT NULL,
  "data" bytea NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
```

`npm run build` applies every file in `db/migrations` to `DATABASE_URL` (that is
how Vercel migrates on deploy). Locally: `npm run db:push`.

> Watching database size? `SELECT pg_size_pretty(sum(size)) FROM file_objects;`
> shows what the fallback store is holding, and connecting S3/Blob stops it
> growing — new uploads go to the object store from then on.
