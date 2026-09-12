# MatChat Music — platforms

Player-first, provider-second, catalog-never. Free catalogs only (iTunes previews,
Internet Archive, optional Jamendo). The browser streams provider URLs; MatChat
does not rehost third-party audio.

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
