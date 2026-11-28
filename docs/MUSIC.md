# MatChat Music — platforms

**The library is ours.** Music in MatChat is an admin-curated catalog: platform
admins upload real audio files with real metadata, curate playlists, and the AI
builds mixes from what exists. No external provider is part of any user flow —
there are no previews, no third-party catalogs, no licensing walls.

## How the catalog works

| Piece | Where | Rule |
| --- | --- | --- |
| Songs | `music_songs` | `title`, `artist`, `album` + cover art + audio are **required** server-side — the library can never fill with `ekxoo91.mp3`. Genre/year/track number/BPM/key optional; `audio_sha256` fingerprints the bytes for duplicate detection. |
| Uploads | `/api/uploads` → `/api/music/songs` | Bytes go through the standard pipeline (sniffed type, measured size, server-minted keys); the catalog write **verifies the upload intent completed and sniffs as the right kind** before referencing it. |
| Serving | `/api/music/files/<key>` | Every signed-in user; the key must be referenced by a catalog row. Catalog media is shared library content — private chat attachments keep their own stricter route. |
| Playlists | `music_playlists` + `music_playlist_songs` | Admin-curated, global, ordered; covers derive from the first song. |
| Likes/history | `music_saved_tracks` / `music_play_history` | Unchanged — catalog songs are `provider:"matchat"` tracks, so hearts, history, queue and chat shares all keep working. |

### Who may write the catalog

Music is the only place MatChat has real platform powers today, and they are
capabilities rather than a single "admin" flag: `music.catalog` (add and delete
songs), `music.playlists`, `music.ai`. A **Music curator** holds exactly those and
nothing else; an **admin** also reads the staff roster; an **owner** grants both.
`GET /api/music/access` reports the caller's list, and every route re-reads it.

Granting one is the owner's job — from **Staff & permissions** (the menu, or the
**Team** button beside Manage), or from a shell:

```bash
npm run admin:staff -- grant @lina curator --note "launch catalog"
```

See [`ADMIN_ROLES.md`](ADMIN_ROLES.md) for the ladder, the first-owner bootstrap
(`MATCHAT_OWNER_USERNAMES`) and why no account may change its own role.

Staff see a **Manage** button on the Music surface: add songs (file + metadata
form) and delete them. The demo seeds `demo` as an admin, `lina` as a curator and
`matin` as the owner, so all three states are demonstrable.

### Attribution: who added what

Every song and playlist carries a public credit — "Added by …" under a song,
"by …" on a playlist. The credit is resolved server-side on every catalog read
(`lib/music/catalog.ts`), in this order:

1. the uploader's **staff nickname** — the alias meant for exactly this display,
   which outlives the role (it was never their real name);
2. while they are staff: their display name, falling back to their @handle;
3. a former staff member with no nickname: the neutral **“MatChat staff”** — a
   demotion must not freeze a private person's name onto every song they added.

Nicknames live in `users.staff_nickname` (unique case-insensitively, ≤40 chars)
and have exactly one writer, `setStaffNickname` (lib/permissions.ts): **a staff
member sets their own; the owner sets anyone's** — including a former staff
member's, which is how a credit is retired. The UI for both is the
**Staff & permissions** panel (`✎ Nickname` on a row); the route is
`POST /api/admin/nickname`. Verify harness §44 holds the whole contract.

## AI — playlists and suggestions

Two engines behind one interface; the UI always says which one ran:

- **AI** (`lib/music/ai.ts`) — any OpenAI-compatible endpoint:
  `OPENAI_API_KEY` (+ optional `OPENAI_BASE_URL`, `OPENAI_MODEL`). The model
  only ever *picks ids from the real catalog*; unknown ids are dropped, so it
  cannot hallucinate songs into your library.
- **Smart** — the deterministic offline fallback (token overlap on
  genre/artist/album/title + popularity + the user's likes). Zero config.

"Made for you" ranks catalog songs you have not heard, seeded by your own plays
and likes ("Because you like X"). Admins can build a playlist from a prompt
("late night coding session") in the New-playlist dialog; AI-built playlists
carry an honest `AI` badge, smart-built ones are labelled `smart`.

### Sharing songs to chats

Catalog songs share like any track — the snapshot (title/artist/art/sourceUrl)
travels with the message and any recipient can play it from the shared library.
Loose chat file uploads still stay with their chat.

## Legacy providers (kept only for old data)

The iTunes / Internet Archive / Jamendo adapters (`lib/music/providers.ts`)
are no longer reachable from any user flow. They exist so messages and liked
tracks saved before the catalog existed keep resolving. New deployments never
need `JAMENDO_CLIENT_ID`; `OPENAI_API_KEY` is the only music env var worth
setting.

## The surfaces (components/music/MusicSurface.tsx)

- **Home** — greeting, **Liked Songs** hero, **Jump back in**, **Made for you**
  (badged `AI` or `Smart`), and the **Playlists** shelf (AI playlists badged).
- **Search** — the local catalog only: title / artist / album / genre, with
  server-side sorting, exact genre filtering, paging and skeleton loading.
- **Library** — Playlists (with + New for admins), **All songs** (browse
  newest, play-all), **Liked Songs**, **Recently played**.
- **Playlist sheet** (`PlaylistSheet.tsx`) — cover, description, ordered songs;
  play-all drives the global queue. Admins add songs by inline catalog search,
  remove them, rename, delete.
- **Manage sheet** (`AdminMusicSheet.tsx`, admins) — the add-song form
  (required metadata enforced client- AND server-side) and the delete list.
  **Metadata is auto-detected**: picking an audio file reads its own tags
  (`lib/music/audio-tags.ts` — ID3v2.2/2.3/2.4 + ID3v1, MP4 `ilst`, FLAC
  Vorbis comments, OGG/Opus comment headers) and fills name, artist, album,
  genre, year, BPM and key; the **embedded cover art is extracted and uploaded
  as the song's artwork** too. Detected fields are badged "from file" and the
  form only asks for what the file does not answer (filename heuristics and
  remembered metadata fill the same gaps). Track numbers from the tags land in
  the new **Track #** field, and when no tag carries BPM or key the form runs
  a real analysis over the decoded audio (`lib/music/analyze.ts` — pure
  FFT/chroma/tempo DSP, `lib/music/analyze-client.ts` decodes via
  `OfflineAudioContext`) and fills them badged "analyzed" (bulk keeps tag
  values only, by design). **Junk names are caught, not
  copied**: `lib/music/name-quality.ts` treats `ekxoo91`, "Untitled",
  "track01" and other file residue as *not found* — real names are never
  second-guessed ("blink-182", "M83", "Untitled (How Does It Feel)" all pass).
  When a name is missing or junk, the form searches LRCLIB for the real one
  (`lib/music/track-lookup.ts` via `GET /api/music/identify` — staff-only,
  `musicIdentify` rate bucket, same fixed-host/size-capped hardening as the
  lyrics provider) using whatever trustworthy anchors exist plus the measured
  duration, and accepts only a duration-confirmed (±3s) match — never a guess.
  Matches are badged "found online"; if the search fails or the provider is
  down, the fields simply ask the uploader. **Missing cover art is found
  online too**: the same call (`art=1`) searches the iTunes catalog with the
  same confidence rules, downloads the 600px art from Apple's CDN (fixed
  `*.mzstatic.com` host, 2MB cap, sniffed image type) and stages it through
  the normal verified upload pipeline — a picked cover always wins over an
  automatic one. **Duplicates are refused at the door**: every create computes
  the audio's SHA-256 and `lib/music/catalog.ts#findDuplicateSong` rejects
  identical bytes or the same song under the same name (same album or
  durations within 5s) with "Already in catalog: …" — per item in bulk.
  **Synced lyrics come with the match**: the same verified LRCLIB row donates
  its LRC text (`syncedLyrics`) when the song is created, so the karaoke lyric
  view (`Lyrics.tsx`) works from the first play — never lyrics of a different
  take, and "no lyrics online" is simply left empty. **Bulk add** runs the same
  pipeline per track: each file's embedded cover is used when there is no
  shared cover, and the shared artist/album fields only need typing when no
  file knows them. Its **Album pass** button unifies slightly-off album/artist
  spellings to the dominant variant of each name-group, lets the dominant tag
  year answer the shared year, spreads the first cover over rows that have
  none, and numbers tracks from filename leading digits where the tags were
  silent. The **Catalog** list has a **Scan & fix** tool: a client-side junk
  scan over the loaded rows (same name-quality rules) flags file residue, and
  each row's **Fix** re-runs the lookup to pre-fill the edit form with the
  real name (plus verified lyrics, and the online cover as a one-click,
  verified replacement). The same scan flags **duplicate rows** — identical
  audio hashes, or the findDuplicateSong name rule — in a panel with
  one-click removal, and a **Missing analysis** panel offers per-row
  **Analyze**: the stored audio is fetched and decoded client-side and real
  BPM/key/waveform peaks/SHA-256 (plus tag track number and online lyrics)
  fill only the gaps, never overwriting curated values; a hash that collides
  with another row is refused with the same "already in the catalog" honesty.
  Albums play
  in **track-number order** (`AlbumSheet`). `npm run verify:audio-tags` parses
  synthetic tagged files byte-by-byte to prove every container above is read
  correctly; `npm run verify:track-lookup` pins the junk detector, the
  lookup's no-guess confidence rules and the art-fetch hardening;
  `npm run verify:audio-analyze` checks the DSP against synthetic signals
  (120 BPM click, A-minor chord).
- **New playlist dialog** — "Build with AI" from a mood prompt (with
  suggestion chips) or "Start empty".

Every row keeps the heart / add-to-queue / share controls; playback goes
through the global player (`lib/player.ts`), so leaving the surface never
stops the music.

## Demo catalog (works with zero network)

`scripts/make-demo-audio.mjs` generates four instrumental loops into
`public/demo-audio/` (committed, with AI-drawn cover art under `covers/`). In
demo mode they are seeded as catalog rows with full metadata — the demo account
is the admin — so search, playlists, likes, history and the smart engine are
all exercisable offline. `/demo-audio/*` is allowlisted in `proxy.ts`.

## Playback and library controls

Playback starts the browser's audio request directly from the play gesture when
no offline copy needs resolving. A late audio-unlock probe cannot pause a newer
track, and an adaptive switch during a real buffering wait resumes playback.
The mini player reports failures and offers retry in the full player. Playback
still depends on network latency, browser autoplay policy and the audio format;
instant sound is not guaranteed on every device or connection.

The queue separates earlier entries, the current entry and later entries. When
shuffle is on, the displayed list is not a promise of playback order. Playlist
editors can move adjacent songs up or down in playlists of any size. Playlist
membership changes serialize on a per-playlist database lock; stale moves are
rejected and refreshed. Older full-list reorder requests remain limited to 200
and are rejected if membership changed. Search and Library use server-side
sorting and load-more pagination across the catalog. Playback queues and album
groups contain the songs loaded so far. Catalog edits while paging can change
subsequent results.

Offline downloads show progress when the server supplies a usable content
length, otherwise an indeterminate state. Library shows the cached audio size
and allows removing one or all downloads. Users can ask the browser for persistent
storage, but support and approval vary. Browser storage can be evicted and
is not a guarantee of offline cold launch. When playback encounters an evicted
file, its stale download entry is removed and playback can fall back to the
network; entries are not proactively checked until playback. Curators can edit song title, artist,
album, genre, year and track number, may replace the cover with another
upload from the pipeline (re-verified server-side before it references
anything), and may enrich rows with analysis values, the content hash and
synced lyrics — verified audio is never editable. Bulk uploads
reuse successfully uploaded files after known item failures; when a batch result
is unknown, check the catalog before adding those items again to avoid duplicates.

## What works where

| Surface | Chrome/Edge (Win/macOS/Linux) | Safari macOS | Chrome Android | Safari iOS/iPadOS | Firefox |
| --- | --- | --- | --- | --- | --- |
| Play / pause in-app | Yes | Yes | Yes | Yes (needs tap) | Yes |
| Queue + next/prev | Yes | Yes | Yes | Yes | Yes |
| Mini player + full sheet | Yes | Yes | Yes | Yes | Yes |
| Scrub / seek | Yes | Yes | Yes | Yes | Yes |
| Media Session (lock screen / OS keys) | Yes | Limited | Yes | **Installed PWA only** | Yes |
| Background when screen locked | Usually | Sometimes | Usually | **Installed PWA** | Usually |
| Share / invite to chat | Yes | Yes | Yes | Yes | Yes |
| Voice notes via same engine | Yes | Yes | Yes | Yes | Yes |

### Honest limits (by design of the platform, not MatChat)

1. **User gesture** — Mobile browsers block `audio.play()` until a tap/click in the
   same gesture chain. We call `unlockAudio()` on `pointerdown` before any slow
   resolve/fetch so iOS still counts the play as user-initiated.
2. **iOS background** — Safari tabs are suspended aggressively. Install via
   Share → Add to Home Screen (standalone display in `manifest.webmanifest`) for
   the best lock-screen and background behaviour. Web Push on iOS also requires install.
3. **CORS** — We never set `crossOrigin` on the audio element. Provider CDNs often
   omit CORS headers; streaming still works, but Web Audio analysis would not.
4. **Formats** — iTunes previews are typically AAC/M4A (fine on Apple + modern
   Android). Archive files vary (MP3/OGG/FLAC). Unsupported formats surface as
   “Audio format not supported here” rather than a generic failure.
5. **Tablets** — Same code path as phones; mini strip is measured with
   `ResizeObserver` so composer clearance tracks wrapped layouts and orientation
   changes. `viewport-fit=cover` + `safe-area-inset-bottom` handle notched iPads
   and Android gesture bars.
6. **Windows** — Desktop Media Session + keyboard (Space, J/K, arrows) work in
   Chromium and Firefox. Edge matches Chrome.
7. **No native apps** — This is a Progressive Web App. There is no separate
   App Store / Play Store binary; “install” means the browser’s install / A2HS flow.

## Engine guarantees

- One active playback engine per tab (`lib/player.ts`), with temporary additional audio elements for next-track prefetch and crossfade.
- Music chrome hides for voice notes (`isMusicChromeTrack`).
- Chat/voice plays do **not** wipe the music queue.
- Auto-advance only when the ended track is the current queue slot.

Listening-party writes use bounded optimistic retries so simultaneous actions do
not silently overwrite one another; a busy party may return a conflict to retry.
This is tested locally, not yet against production Neon or across real networks.
