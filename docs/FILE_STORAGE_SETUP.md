# File, photo, video & voice storage

MatChat lets you send **photos, videos, voice messages, video messages, songs/audio
and any document**. The rule that keeps your database small is simple:

> **File bytes never touch the database.** Postgres stores one tiny metadata row
> per file (type, URL, size, mime, duration). The actual bytes live in **object
> storage**.

Three storage backends are supported, chosen automatically in this order:

| Backend | When it's used | Where bytes live |
|---|---|---|
| **S3-compatible cloud** | `STORAGE_*` vars are set | AWS S3 / Cloudflare R2 / MinIO / Supabase Storage |
| **Local** (dev / demo / self-host) | No `STORAGE_*` vars, disk writable | a folder on disk (`.data/uploads`) |
| **Postgres fallback** | No `STORAGE_*` vars, disk read-only (e.g. Vercel) | the size-capped `file_blobs` table |

So the feature works out of the box everywhere — in the demo with local storage,
and on serverless deploys with the built-in Postgres fallback — nothing depends
on cloud credentials. When you're ready, adding ~6 environment variables on Vercel
switches the whole app to cloud storage with **no code changes**.

> The Postgres fallback is capped at 25 MB per upload (photos, voice notes,
> songs and documents all fit comfortably; big videos need object storage).
> It exists so uploads never hard-fail before a bucket is connected — bytes
> still prefer S3/the disk, and configuring either migrates new uploads there
> automatically.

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

For local dev with a real DB (not demo), files go to `STORAGE_UPLOAD_DIR`
(default `.data/uploads`) and are served back through the authenticated
`GET /api/files/...` route.

---

## What the UI does

- **📎 paperclip** → attach: *Photo/video*, *Document/file*, *Music/audio*, or
  *Record video message*.
- **🎤 mic** → hold-free voice recorder (tap to start, tap **Send** to finish).
- Multiple files upload in parallel and are grouped into one message; each shows
  a small *sending* spinner while uploading.

Recorded clips and uploaded files are first POSTed to `/api/uploads` (bytes →
object storage), which returns metadata. Only that metadata is then sent with
`POST /api/messages` and stored as rows in the `attachments` table.

### Automatic cleanup when a message is deleted

Deleting a message that has media removes both the `attachments` metadata rows
**and** the actual bytes from object storage — so no orphaned files pile up in
your bucket or on your database. This is best-effort: a deletion never fails just
because storage cleanup hit a transient error (the removed rows/objects just get
retried the next time, and any leftover is a harmless orphan).

## Re-adding the migration later

The schema change is migration `db/migrations/0001_*.sql` (adds `key`, `width`,
`height`, `duration` to `attachments`). To apply it to a real Postgres/Neon
database, run:

```bash
npm run db:push   # or: drizzle-kit migrate
```
