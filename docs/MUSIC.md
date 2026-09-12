# MatChat Music — platforms

Player-first, provider-second, catalog-never. Free catalogs only (iTunes previews,
Internet Archive, optional Jamendo). The browser streams provider URLs; MatChat
does not rehost third-party audio.

## Providers — what you need to run

| Provider | Audio | Catalog | Setup |
| --- | --- | --- | --- |
| Internet Archive | **Full tracks** | public domain / CC / legal live recordings | **None.** Keyless, always on. |
| Jamendo | **Full tracks** | **500,000–600,000+ CC songs** by ~40,000 independent artists | **One env var**: `JAMENDO_CLIENT_ID` (free registration, non-commercial tier — remove the adapter first if MatChat goes commercial). |
| iTunes Search | 30 s previews only | mainstream catalog, clips only | **None**, but **opt-in**: excluded from default results. |
| MatChat files | Full tracks | user uploads / demo loops | Always available; plays same-origin files. |

**Previews are opt-in.** The default search ("Full songs") fans out only to
full-track catalogs — iTunes never mixes in, because it only licenses 30-second
clips. A "30s previews" chip searches iTunes explicitly; `provider=itunes` on
the API does the same. Old saved/shared iTunes refs keep playing (as previews)
via lookup/resolve.

No environment variable is required for playback by default. If search says the
catalog is unreachable, the server has no outbound internet — the UI shows this
honestly and everything local (likes, history, shared/demo files) keeps working.
`GET /api/music/providers` reports what is configured.

## Full songs vs previews

This boundary is licensing, not configuration:

- **iTunes gives 30-second previews and nothing else.** Apple's free Search API
  licenses only preview clips; there is no key or setting that unlocks full
  major-label tracks for free. That is why it is opt-in.
- **Internet Archive and Jamendo are full songs** — public-domain/CC/live
  recordings stream start to finish (`kind: "full"` in resolve). Jamendo alone
  is roughly half a million full tracks; neither catalog carries current
  commercial chart hits, because nobody legally free has those.
- Uploaded/shared audio files always play in full.

Rows are labelled `30s preview` / `full track`, and the full player shows the
same badge on the artwork.

## The surfaces (components/music/MusicSurface.tsx)

- **Home** — greeting, a **Liked Songs** hero (count + play-all), **Jump back in**
  (recently played) and **Made for you** (recommendations), each a horizontally
  scrolling shelf of square cards with hover/press play overlays and an
  equalizer marker on the playing card.
- **Search** — one box across the full-track catalogs, provider chips (Full
  songs / Internet Archive / Jamendo-when-keyed / 30s-previews opt-in),
  suggestion chips, skeleton loading, and an honest offline card instead of a
  fake empty state.
- **Library** — **Liked Songs** (hearted tracks, play-all, per-row unheart) and
  **Recently played** with relative timestamps. Likes and history are per-account
  server rows (`music_saved_tracks`, `music_play_history`) and follow the user
  across devices.

## Recommendations (lib/music/recommend.ts)

Explainable by construction — no ML, no provider recommender (the free catalogs
are search-only):

1. Seeds are the user's own top artists from **plays + likes** (likes weigh 3,
   plays 2; recency breaks ties). Generic/unknown artists are skipped.
2. Each seed artist is searched across the free catalogs; tracks the user
   already liked or played are removed; results are de-duped and interleaved
   round-robin so one artist cannot flood the shelf.
3. Cold start (nothing played/liked) uses curated seeds, labelled
   "Fresh picks for you".
4. Every item carries its reason string ("Because you liked X"), rendered on the
   card. If catalogs are unreachable the shelf says so instead of pretending.

## Demo catalog (works with zero network)

`scripts/make-demo-audio.mjs` generates four instrumental loops into
`public/demo-audio/` (committed). In demo mode (`npm run dev:demo`) they are
seeded as `matchat`-provider tracks for the demo user — some pre-liked, some in
history — so the player, queue and library are fully exercisable in sandboxes
and CI where provider catalogs are unreachable. `/demo-audio/*` is allowlisted
in `proxy.ts` (nothing private; a still-open player must survive a lapsed
session cookie).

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

- Exactly **one** `HTMLAudioElement` for the tab (`lib/player.ts`).
- Music chrome hides for voice notes (`isMusicChromeTrack`).
- Chat/voice plays do **not** wipe the music queue.
- Auto-advance only when the ended track is the current queue slot.
