# MatChat — design, UX & performance backlog

The consolidated record of everything discussed between the product owner and the
agent, with status. Nothing in this file is implemented unless it says so.

## Decisions taken (owner, 2026-11-13)

The six open questions are answered. Everything below is now **in scope** — there
is no "later" bucket; the waves in §11 are order, not deferral.

| Question | Decision |
|---|---|
| Emoji artwork | **Both** — Noto for reactions, Fluent (3D) for packs |
| Animation format | *"Whichever looks good and smoother, and not laggy"* → animated WebP/GIF first (zero new dependency, no bundle cost, plays on every device); Lottie evaluated against it before any `.tgs` work |
| Realtime | **Everything real-time** — `/api/events` becomes the primary transport; polling only as fallback |
| Persian | English first, Persian second (wave 4) |
| Visual scope | **Full token cleanup** across all files |
| Analytics / dropped list | Best free option → **self-hosted counters** (no third party under the CSP); dropped list stays dropped |

## Status legend

| Mark | Meaning |
|---|---|
| **A** | **Approved** — the owner asked for it explicitly. Build it. |
| **AI** | **Approved in principle** — the owner said "keep it in mind". Backlog, not scheduled. |
| **D** | **Decided by us** — a rule/constraint that governs how the above is built. |
| **?** | **Needs a decision from the owner** before work starts. |
| **✕** | **Dropped** — deliberately removed, usually as clutter. Kept here so it is not re-proposed. |

Status in each row describes the current implementation; historical descriptions and wave logs are context, not a substitute for the row status.

---

## Additional call and conversation upgrades (2026-11-14)

The implementation in this branch is **not yet production-validated**. Migrations
0052–0055 have not been applied to production. The following remain open:

- Byte-resumable uploads: Blob stores with a read-write token and explicitly configured access mode now have an
  8 MiB multipart path with short-lived scoped credentials and per-part integrity
  checks; interruption, file changes and cancellation pass in simulation. A
  local protocol stub exercises the actual Blob SDK and token refresh, and the
  demo checks owner/chat/file authorization. Real Blob CORS, expiry, refresh and
  cleanup remain unverified. Incomplete provider
  sessions depend on provider lifecycle cleanup. An opt-in experimental OIDC
  presigned multipart adapter is covered by a stub but not live-provider tests.
  S3, default OIDC-only or mode-unspecified Blob, proxy and secret uploads still restart; secret files are freshly sealed on each attempt.
- Long lists: more than 150 loaded messages use measured row windowing, with
  focused/playing/active rows retained and a full-list accessibility fallback.
  Headless Chromium verifies bounded DOM, jumping, keyboard-focus retention and
  anchor position across a prepended page. Dynamic media, assistive technology
  and actual phone performance still need broader real-device testing.
- Poll votes lock poll and participant and evaluate deadline and membership inside
  the ballot transaction; simulated deadline, manual-close and membership races
  are covered, but a live Neon concurrency test remains. Member views omit other
  ballots; the server stores voter identities.
- Call history is best-effort signaling history, not proof of audible media. New
  preflight, speaker selection, call-history callbacks and closed-app push need
  physical-device and cross-network verification. Local Chromium has checked
  synthetic decoded remote audio and cancellation while device permission is
  pending; this is not proof of speaker output. TURN and Web Push services
  must actually be configured. Reminders require a running scheduled job and
  notification delivery is best effort.
- Media library, activity inbox, reminders and discovery hint have partial
  integration coverage, including a phone-sized Chromium reminder and library
  flow. Accessibility, RTL/Persian copy and physical-mobile behavior still need review. Activity is a bounded recent list, not unread tracking.

## 0. The governing rules (D)

Set by the owner and applied to every item below:

1. **Minimal, not messy.** Easy to use beats feature-complete. Too many buttons
   confuse people. Every screen must survive a first-time user.
2. **One primary action per screen.**
3. **One sheet at a time** — never a modal on a sheet on a popover.
4. **Progressive disclosure** — hover / long-press / expand reveals the rest.
   Default state shows ≤ 3 controls.
5. **Gestures over chrome** — swipe to reply, long-press for menu, pull to
   refresh, instead of visible buttons.
6. **No new top-level destinations.** New things live inside an existing
   surface, not as a new tab, pane or rail item.
7. **Cap any toolbar at three icons.**
8. **Delete one control for every control we add.** The rule that keeps the app
   calm a year from now.
9. **44 px minimum tap target**, which usually forces consolidation as well.

---

## 1. Music player — the mini player (A)

Requested directly by the owner: *when minimised it should not take much space,
and you should be able to close the song fully and easily.*

Current state found in `components/music/MiniPlayerBar.tsx`: **11 controls** in one
strip (open-full, heart, share, queue, seek, shuffle, prev, play/pause, next,
mute, volume); **stop is only reachable by right-click or long-press** on
play/pause; **no visible close**; `backdrop-blur-2xl` plus a blurred artwork
glow; wraps to two rows on narrow phones.

| # | Change | Status |
|---|---|---|
| 1.1 | Compact bar: one **56 px row** — artwork 40 px + title/artist + play/pause + ⋯ + ✕ | **done** |
| 1.2 | Visible **✕ on the right edge** — one tap stops playback and closes the bar | **done** |
| 1.3 | **✕ stops playback** and clears the queue, matching the request to close the song fully; Stop also lives in ⋯. The earlier hide-only proposal is superseded by 1.9 | **done** |
| 1.4 | Progressive disclosure: shuffle / prev / next / volume appear on hover (desktop) or on tap-to-expand (mobile), expanding in place and never covering the composer | **done** |
| 1.5 | Drop `backdrop-blur-2xl` and the blurred artwork layer; plain `bg-panel` + 2 px progress hairline | **done** |
| 1.6 | Hide-only dismissal and a restore chip were superseded by the stop-and-close behavior in 1.9 | **superseded** |
| 1.7 | ~~Hide the bar on scroll-down in a chat, reveal on scroll-up~~ — reversed at the owner's request: the bar is pinned, as Telegram's is. A control that moves under the pointer cost more than the row it saved | **superseded** |
| 1.13 | Dock by surface: a pane-wide band **under the chat's bars** in chat and games (never on the composer's edge), a pane-wide **bottom bar in the Music section**, which has no composer. Height is published as `--mc-mini-player-h` (top) or `--mc-mini-player-b` (bottom), never both | **done** |
| 1.10 | Volume + skip + shuffle + share + queue + save moved into the ⋯ menu (from 11 controls in the strip) | **done** |
| 1.11 | Standard bar exposes prev/next/shuffle on touch, including narrow screens; the scrubber yields its space on narrow touch screens and remains in the full player. Compact mode keeps transport in ⋯. Real-device layout validation remains | **partial** |
| 1.12 | `Stop and close player` in ⋯ ends playback and clears the queue | **done** |
| 1.8 | Optional **"tiny bar"** preference: artwork + play/pause + ✕, 44 px (Settings → Other settings, and in the bar's own ⋯ menu) | **done** |
| 1.9 | `lib/player.ts` has exactly one `stop()` — it pauses, clears the source, empties the queue, resets position and media session. The mini player's ✕ and the full player's Stop both call it, and neither clears a queue by hand (**done**) | **done** |

---

## 2. Animated emoji — Telegram Premium / Discord Nitro style (AI)

The original request. What was found: built-in "premium" packs render a static
hand-drawn SVG (`BuiltinEmojiSvg`) with a CSS wobble; the `imageUrl` pointing at
Noto animations is dead code for built-ins; custom packs only accept a pasted
URL; the only real animation lives in the Stickers tab.

| # | Item | Status |
|---|---|---|
| 2.1 | Real animated assets inline (`:shortcode:`), in reactions, in jumbo messages, in the picker — animated WebP with GIF fallback, 20 px inline / 72–112 px jumbo | **done** |
| 2.2 | Built-in premium packs use self-hosted Microsoft Fluent Emoji 3D artwork (MIT), with animated Noto and system-glyph fallbacks | **done** |
| 2.3 | Pack editor uploads GIF/WebP/PNG through byte sniffing, bounded server conversion to 128px WebP (256 KB maximum), and the storage pipeline. APNG support depends on server decoder and is rejected rather than flattened when unsupported | **partial** |
| 2.4 | GIF tiles save a provider-hosted GIF into an account-owned Saved GIFs pack, selectable as emoji; provider availability still controls playback and local copying/resizing remains open | **partial** |
| 2.5 | Animated **emoji status** (currently fakes it with the same static SVG) | **done** |
| 2.6 | Fix duplicate glyphs (`nitro_boost` and `nitro_rocket` were both 🚀) — now 🚀 and 🛸, and a gate check refuses any repeated glyph across the builtin packs (**done**) | **done** |
| 2.7 | Remove the fake-brand badges ("NITRO FREE", "TG PREMIUM FREE") | **done** |
| 2.8 | Reduced-motion → still glyph (`usePrefersReducedMotion`, so the still is chosen instead of asking an `<img>` to stop), off-screen emoji still gated by `IntersectionObserver` (**done**) | **done** |
| 2.9 | Noto for reactions and self-hosted Fluent 3D for built-in packs (2.2) | **decided** |
| 2.10 | Animated WebP, without Lottie or a `.tgs` decompressor | **decided** |
| 2.11 | Meme emoji (Pepe, CatJam, parrot) must be **user-uploaded** — bundling them is copyright infringement | D |

---

## 3. Foundation — the reason "some buttons look bad" (AI)

Findings: there is **no `Button` component** (837 hand-rolled `<button>` tags);
five competing radii; 310 hardcoded `text-[11px]`-style sizes; **Inter is named
but never loaded** (no `next/font`, no `@font-face`) so every OS renders a
different fallback; 130 raw shadows vs 20 uses of the project's own tokens; only
10 `focus-visible` usages in the whole app.

| # | Item | Status |
|---|---|---|
| 3.1 | Build the missing primitives: `Button` (primary/secondary/ghost/danger × 3 sizes), `Field`, `Toggle`, `Segmented`, `Sheet`, `Skeleton` | **done** |
| 3.2 | Collapse radii to three tokens (currently `full` ×552, `xl` ×357, `lg` ×215, `2xl` ×193, `md` ×44, plus `[26px]`, `[32px]`, `[10px]`) | **done** |
| 3.3 | Replace the ad-hoc type scale with a real ramp — eleven steps (9/10/11/12/13/14/15/16/18/22/24) written down in `globals.css`, plus four declared display sizes for numerals and glyphs. 34 files snapped to the nearest step (the 10.5/11.5/12.5/13.5 half-pixels and the 8/9.5 micro-sizes all went), and `ui-verify` §63u fails on any size that is neither a step nor a declared display (**done**) | **done** |
| 3.4 | Load **Inter via `next/font`** (self-hosted, no external request) | **done** |
| 3.5 | Replace 130 raw `shadow-lg/xl/2xl` with the four existing `--mc-shadow-*` tokens | **done** |
| 3.6 | A visible focus ring on every interactive element | **done** |
| 3.7 | `transition-all` → `transition-colors`/`transition-transform` — 0 left in components/app/lib (**done**) | **done** |
| 3.8 | Full cross-file design-token cleanup: the nine repeated art values (wordmark teal, brand violet, custom-theme ink + popout, player surfaces, game-hub palette) promoted to named theme tokens, exact-match radii snapped to the scale (`rounded-sm/md` + a `--radius-sheet` for the sheet shape), zero raw hex classes left; the deliberate one-off art (logo shapes, artwork frames, coloured game lighting) is pinned by count per file in ui §67 so it cannot grow | **done** |

---

## 4. Per-section visual upgrades (AI)

### Chat list / sidebar
| # | Item | Status |
|---|---|---|
| 4.1 | One chat row supports two measured densities; unread uses a saturated pill unless the chat is quiet | **done** |
| 4.2 | Skeletons on loading lists — `RowSkeletonList` for faces, new `LineSkeletonList` for text rows and `TileSkeletonGrid` for media, all with `aria-busy` and one `sr-only` "Loading". The reaction roster, "who has seen this" and the staff roster were the last three panels answering a load with a sentence | **done** |
| 4.3 | Manage folders from the chat sidebar: create, rename, delete, reorder, choose icon/colour and assign chats; membership is persisted per chat and appearance/order in account settings. Bulk changes can partially succeed on network failure and report this for retry | **done** |
| 4.4 | Configurable swipe actions and rubber-band pull gestures: a short pull reveals the archive, a longer pull refreshes chats | **done** |

### Chat window / composer
| # | Item | Status |
|---|---|---|
| 4.5 | One elevated composer bar with a single shadow token — `shadow-composer` and `--radius-md`, and focus is a ring + border instead of a bigger shadow, so the bar no longer jumps in elevation when you click into it (**done**) | **done** |
| 4.6 | Composer schedule, self-destruct timer and attachment kinds live in the attachment menu; an armed timer remains visible and clearable | **done** |
| 4.7 | Quote + edit + scheduled + draft + attachment chips collapse into one **composer status strip** with one surface — `ComposerStatusStrip` replaces the three separately-designed cards (reply quote, attachment chips, edit state) with one: the stronger mode wins, attachments are a count until opened, and `ComposerQuote` / `DraftAttachmentChips` are deleted rather than left orphaned (**done**) | **done** |
| 4.8 | A single window-wide file-drop overlay stages files in the active chat and leaves modal-owned drops alone | **done** |
| 4.9 | Paste-to-send was already implemented in `ChatWindow` (**done**) | **done** |

1 Approved as part of the minimalism directive.

### Messages
| # | Item | Status |
|---|---|---|
| 4.10 | Date separators (Today / Yesterday / long date, exported as `dayLabel` so nothing re-invents it) and one **"Jump to latest"** pill, shown only while the reader is away from the bottom, which now also says which day it lands in. The second, round jump-down button that said the same thing was removed | **done** |
| 4.11 | Scroll-position memory per chat, in `use-thread-scroll` — only a position away from the bottom is remembered, and it expires with the tab (**done**) | **done** |
| 4.12 | Reply quotes carry a 34 px lazy thumbnail of the replied media and jump to the original on tap (`lib/queries.ts` `RawReplyPreview.thumbUrl` → `MessageList` reply quote) (**done**) | **done** |
| 4.13 | Code blocks already had a language chip and a copy button in `MessageList` (**done**) | **done** |
| 4.14 | Unified radius/gap for album tiles, photos, video, stickers, GIFs — album tiles and GIFs both take `--radius-md`, the same hairline ring and a 6px gap, so a two-photo album and a one-photo message read as the same object at different sizes (**done**) | **done** |
| 4.15 | Media viewer supports an album filmstrip, swipe, keyboard/arrows, download, click and double-tap zoom, bounded pinch/pan and reduced-motion-aware momentum; real-device gesture validation remains | **partial** |
| 4.16 | Video chrome already covers scrubber, timer, mute and PiP (`MediaViewer`, `MessageMedia`) (**done**) | **done** |
| 4.17 | Reactions: a "who reacted" sheet (`ReactionRosterSheet` + `GET /api/messages/[id]/reactions`, long-press or right-click a pill), a one-hop count bump and a one-shot super-reaction shine on arrival, and custom pack emoji picked as reactions (**done**) | **done** |
| 4.18 | Voice notes: waveform decoded from downloaded audio, 1×/1.5×/2× playback and accessible scrubbing with a time tooltip | **done** |
| 4.19 | Read-by panel exists (`ReadByPanel`) and the bubble footer reports it (**done**) | **done** |
| 4.20 | One attachment card already renders icon, name, size and download (`MessageMedia`) (**done**) | **done** |
| 4.21 | Upload progress ring with cancel, everywhere — `UploadRing` (a part-filled arc, not a spinner that only means 'wait') beside a named Cancel; `uploadFile` takes an `AbortSignal` that aborts the real PUT/XHR, and a cancelled upload toasts as a decision rather than as 'Upload failed' (**done**) | **done** |
| 4.22 | Playful but minimal illustration set for the bespoke "No X yet" states — one `EmptyState` + seven line drawings in `currentColor` (no requests), adopted by the chat list, first-run sidebar, channel discovery and games hub (**done**) | **done**
| 4.23 | Message hover: react + reply + ⋮ only — one horizontal row instead of a vertical stack, with reply as a real button rather than something only a swipe or double-click could reach (**done**) | **done** |

### Emoji / stickers / GIFs
| # | Item | Status |
|---|---|---|
| 4.24 | Search-first single sheet, rail on the side, tinted pack covers, 44px emoji targets and no promotional badges | **done** |
| 4.25 | `useDeferredValue` for the sidebar filter, the emoji picker search and the search sheet (**done**) | **done** |

### Settings
| # | Item | Status |
|---|---|---|
| 4.26 | Settings uses `/settings` and deep-linkable section routes with browser history, a desktop rail and mobile drill-down; the existing panel is reused | **done** |
| 4.27 | **Search inside settings** instead of more categories — a static index of 21 switches with the words people type, in the rail, with page names from one `PAGE_TITLES` map (**done**) | **done**
| 4.28 | One shared form kit (row / toggle / segmented / slider) — `components/ui/Field.tsx` gained a `Slider` (value shown and announced via `aria-valuetext`), `SettingRow` stopped rendering a `<label>` with no `for` (a span now, since the switch carries its own name), `Field` associates implicitly when given no id; Settings' `ToggleRow`/`SelectRow`/`Field` and the profile editor's `Field` and chorus slider all route through it, and no screen hand-rolls a switch or a raw range input (**done**) | **done** |
| 4.29 | Collapse 8 pages to ~5 | AI |
| 4.30 | "Reset appearance" — one button on the Themes page, resetting to `DEFAULT_CHAT_PREFS` for the nine appearance keys (no second copy of the defaults) | **done** |
| 4.31 | Storage screen: "cached media — 340 MB — Clear" | **done** — `CachedMediaRow` on the chat settings page: the figure comes from `navigator.storage.estimate()` (KB under a megabyte), a browser that does not report it says "This browser does not report storage use." instead of showing zero, and Clear deletes only Cache Storage keys this app created, then re-measures so the number moves if it moved | **done** |
| 4.32 | Simple mode — one switch that hides badges, folder chips and the third meta line (**done**) | **done** |

### Auth
| # | Item | Status |
|---|---|---|
| 4.33 | Login/register and recovery forms share the field kit and responsive split layout; username, email and password validation is associated with the relevant fields, and recovery password mismatch/length errors are inline. Recovery token and required-field errors are associated inline; server-wide and authentication errors remain in the form summary | **done** |

### Profile
| # | Item | Status |
|---|---|---|
| 4.34 | **Open the profile card everywhere** — `ReadByPanel` readers, message-search hits and both global-search tabs (a person, and the sender of a message) now open the shared popout. The rows became sibling targets rather than nested buttons, so one tap cannot mean two things. Message avatars, group sender names and the member sidebar were already wired | **done** |
| 4.35 | The user bar opens a self-card with bio, badges, emoji status and presence/status editing | **done** |
| 4.36 | Avatars use deterministic initials colours and a reduced-motion-aware online indicator; chat headers show last-seen copy and story/profile surfaces reuse the story-ring token | **done** |

### Stories
| # | Item | Status |
|---|---|---|
| 4.37 | Story viewer has segmented progress, reply/reactions, keyboard navigation and hold-to-pause without navigating on release; it pauses while replying or the document is hidden. Full-screen chrome, author-only swipe-up viewer list, seen-state fade and a private 30-day archive are implemented | **done** |
| 4.38 | One story ring: `.mc-story-ring`, amber→red→violet for unseen, a grey hairline for seen (weight, not hue). The tray and the profile's highlights both use it | **done** |

### Music (beyond the mini player)
| # | Item | Status |
|---|---|---|
| 4.39 | Music bar, core sheets and surface use flat backgrounds without decorative blur/glow layers; the scrubber is prominent on the bar | **done** |
| 4.40 | Now-playing bar puts artwork, title and an accessible scrubber on one line; pointer seeking respects RTL | **done** |
| 4.41 | Full player has large artwork and a lyric focus view; queue rows support drag reorder and accessible move buttons | **done** |
| 4.42 | Listening-party panel shows the track, listeners, reactions and shared voting queue, with accessible controls and visible action failures | **done** |
| 4.43 | “Made for you” and playable mood mixes appear as card shelves; mood and tempo use catalogued tags rather than fabricated values | **done** |
| 4.44 | Sleep timer — one row in ⋯ with 15 / 30 / 60 min and "end of track", reading and writing the DSP state the full player uses. No countdown label: that needs a clock, and a clock in the player bar is a render every few seconds for one word | **done** |
| 4.45 | Resume chip instead of a whole `ResumeStrip` bar — `ResumeChip` names the track and where it stopped, with a 24 px dismiss (**done**) | **done** |
| 4.46 | Queued tracks overlap with configurable crossfade; prefetched tracks get a best-effort gapless handoff, and resuming reports success. Browser buffering and device audio behavior still need real-device validation | **partial** |

### Games
| # | Item | Status |
|---|---|---|
| 4.47 | One card system for the hub so it matches the quality of the boards | **done** |
| 4.48 | Consistent "your turn / waiting" status language — one `turnBadge()` in `components/games/game-ui.ts`, used by Estates and Backgammon (**done**) | **done** |
| 4.49 | Finished-game replay has a scrubber, accessible controls and honest unavailable/loading states; chess coordinates now reconstruct and incomplete histories are rejected. New games record bounded, private event histories for all registered engines; old games without complete histories remain unavailable | **done** |
| 4.50 | Estates property cards and trade dialogs use a clearer surface, larger targets, selection states and named trade controls; real-device visual review remains | **partial** |
| 4.51 | One Games hub card opens a chat-scoped tournament and party-game sheet with creation, joins, brackets and room actions; secret chats are excluded and the APIs enforce permissions | **done** |

### Shell / chrome
| # | Item | Status |
|---|---|---|
| 4.52 | Toasts, modals and sheets moved onto the same design system | AI |
| 4.53 | Scrollbar colour follows `--color-accent` via `color-mix`; the day-mode override that existed to patch the teal is gone (**done**) | **done** |
| 4.54 | Menu drawer: six rows + a native `<details>` "More" for groups, channels, discover and staff (was ten flat rows) | **done** |
| 4.55 | Themes open with a presets grid; Advanced reveals wallpaper and reset controls plus a link to detailed appearance settings | **done** |

---

## 5. Missing surfaces (AI)

| # | Item | Status |
|---|---|---|
| 5.1 | **No `error.tsx`, `not-found.tsx` or `global-error.tsx` anywhere** — any throw is a blank white page. Design a crash screen, a 404 and a failed-search state | **done** |
| 5.2 | Offline status appears immediately; a flag-controlled, account-scoped cache retains up to 50 recent ordinary-chat messages in each of 10 chats for seven days, excludes secret/timed messages and clears at sign-out. It works in an already-open authenticated app, not an offline cold launch. Ordinary sends are durably queued with idempotent retry, visible failures and account-bound replay; secret/timed messages are not queued. Cold-launch support and browser-level reliability validation remain | **partial** |
| 5.3 | **No notification centre / Activity panel** — mentions, replies, reactions, joins | AI |
| 5.4 | Connection indicator — one dot, only after a failed reconnect, and it distinguishes "you are offline" from "we are reconnecting" (done, wave 4) | **done** |
| 5.5 | **Call screens** — the ringing toast became a full-screen answer sheet (large avatar with two rings, decline / accept / accept-with-video as 64 px targets, `Escape` declines); the in-call header gained a connection dot derived from the real peer statuses (green only when every peer is `connected`, red when one is `nat_blocked`); hanging up now leaves a `role="status"` summary — length, how many others, whether a screen was shared, how many connections never came through — instead of the panel vanishing. The video grid, presenter view and per-tile speaker framing came with Voice Lounge 2.0 (**done**) | **done** |
| 5.6 | New registrations go through skippable setup followed by an optional, one-time three-step anchored coach tour. Existing accounts are not interrupted | **done** |
| 5.7 | Global search has Chats / Messages / People and filename-backed Files tabs; hits open the original message. File queries respect chat membership and exclude secret/timed media | **done** |
| 5.8 | ⌘K command palette — jump to a chat, a surface or a settings section (done, wave 4) | **done** |
| 5.9 | Keyboard shortcuts — ⌘K, ⌘F, `j/k` + Enter over the visible list, Esc, Shift+F10, and a `?` sheet listing exactly what works (done, wave 4) | **done** |
| 5.10 | **No in-app analytics of any kind** — a local, privacy-first tally (`lib/usage-stats.ts`): a closed vocabulary of event keys in one localStorage key, no ids and no request, shown and clearable in Settings. Server-side counts already live in `lib/log` counters | **done** |
| 5.11 | Staff health section shows per-instance streams and operational failures, cleanup lag and blob usage; HTTP error rate remains unavailable until request/response counters are instrumented | **partial** |
| 5.12 | Moderation queue moved to the staff panel with an open-report count badge; server-side role checks remain in place | **done** |
| 5.13 | Feature flags, DB-backed, with a staff toggle screen | **done** |
| 5.14 | `?` help sheet consolidates keyboard guidance, including global search, both modifier conventions and the send preference; headings and descriptions are translated | **done** |

---

## 6. Performance — the lag (AI)

Ranked by likely impact.

| # | Item | Status |
|---|---|---|
| 6.1 | **Polling was the default transport**: `MESSAGES_POLL_MS = 900`, `CHATS_POLL_MS = 2500` even with the stream connected. Inverted — the stream is the update path, the poll is a 20s/30s repair pass; fast intervals only while disconnected | **done** |
| 6.2 | **Message list is not windowed** — `use-list-window` exists but only the chat list uses it | AI |
| 6.3 | Blur budget: no `backdrop-blur-xl/2xl/lg/md` left — everything is `sm` or thinner, pinned by §63b (**done**) | **done** |
| 6.4 | **Images**: every `<img>` is now `loading="lazy"` + `decoding="async"` (37 added). `next/image`/remote resizing still open — see 6.5 | **done** (lazy) / open (optimizer) |
| 6.5 | **Generated thumbnails + blurhash/dominant-colour placeholders at upload** (none today; biggest media-scroll win) | AI |
| 6.6 | Kill the **250 ms interval** in `MessageList` (line 1771) that re-renders 4×/s for a countdown | **done** |
| 6.7 | **`framer-motion` was a full dependency used in one file** — isolated in `components/chat/PinnedReorderGroup.tsx`, loaded with `next/dynamic`, so the sidebar chunk no longer carries a drag runtime it only needs in reorder mode (**done**) | **done** |
| 6.8 | `content-visibility: auto` on message rows with an intrinsic size estimate (**done**) | **done** |
| 6.9 | Split `globals.css` by SUBJECT — the 2,545-line games chrome moved to `app/styles/games.css` (rationale and the reasons cascade layers were rejected in `docs/STYLESHEET.md`) (**done**) | **done** |
| 6.10 | Lazy-load Settings / Edit Profile / Security / Contacts / Discover — five modals totalling 5,795 lines, now `dynamic({ ssr: false })` in `app/(app)/page.tsx` (**done**) | **done** |
| 6.11 | `useDeferredValue` for every search field, `startTransition` for the two surface switches (picker tabs, settings rail) — and deliberately NOT on message rendering (**done**) | **done** |
| 6.12 | React Compiler trial: opt-in production build succeeds; results and limits documented in `docs/REACT_COMPILER_TRIAL.md`. Default remains off pending runtime profiling | **done** |
| 6.13 | **Dev-only perf HUD** — `components/dev/PerfHud.tsx`, FPS + long tasks + in-flight requests, compiled out of production and gated behind `?perf=1` (**done**) | **done**
| 6.14 | `/api/events` is the intended real-time transport, with polling as repair/fallback; deployed streaming still needs verification | **partial** |

---

## 7. Signature / premium feel (AI)

| # | Item | Status |
|---|---|---|
| 7.1 | **Sound design** — four synthesised tones (no assets, no requests) in `lib/sounds.ts`, one Settings switch, off by default: send / receive / open / error (**done**) | **done** |
| 7.2 | Haptics — one `lib/haptics` vocabulary (tap/success/warn/error), off by default, wired to the Vibration preference (**done**) | **done** |
| 7.3 | **Shared-element transitions**: avatar → profile, tile → viewer, row → conversation — one FLIP engine on the Web Animations API (`components/motion/hero.ts`): sources capture the tapped element's rect, targets grow out of it in 280 ms, reduced motion renders in place. Deliberately NOT framer-motion: a transform tween doesn't need a motion runtime, so 6.7's isolation now holds tree-wide (ui §68x pins it) | **done** |
| 7.4 | Desktop chat list supports a persisted, keyboard-accessible resizable sidebar, contextual menus and density settings | **done** |
| 7.5 | `prefers-reduced-transparency` (every blurred pane goes solid) and `forced-colors` (gradients → Canvas, real borders, system focus ring) passes (**done**) | **done**
| 7.6 | Install prompt uses real `beforeinstallprompt` or iOS instructions; Android has a 512px icon and iOS startup images cover common iPhone/iPad sizes in portrait and landscape. Browser theme colour follows chat vs immersive surfaces. Unlisted device sizes and real-device validation remain | **partial** |
| 7.7 | OS **share target** — `share_target` in the manifest, the worker reads the POST into a cache and redirects to `app/share/`, which shows the payload and hands the text to the composer as a draft (**done**) | **done**
| 7.8 | Unread count in `document.title` — already implemented in `lib/use-notifications` (**done**) | **done** |
| 7.9 | Undo toasts instead of confirmation modals — remove chat (`POST /api/chats/[id]/restore` + `rejoinChat`), leave group and unsubscribe from channel all act at once and offer Undo (**done**) | **done** |
| 7.10 | Do Not Disturb suppresses message notifications, including mentions. A desktop chat-header focus toggle hides the list; Escape exits unless a dialog or menu owns it. Music/games remain immersive. Focus mode changes layout only; DND is separately controlled by presence | **done** |
| 7.11 | Snooze chat from long-press (1 h / tomorrow) | **done** |
| 7.12 | Copy link to message (`?chat=&m=` deep link the shell now jumps to) (**done**) | **done** |
| 7.13 | Swipe/tap to reply with no menu at all — `SwipeReplyRow` commits the reply the instant a leftward drag passes 56 px (vertical scroll and the iOS back-swipe are never claimed), a long hold selects, and a double-click is the pointer's version of the same gesture; the trailing click and the word the double-click selected are both dropped (**done**) | **done** |
| 7.14 | "Translate message" tap — on-device `Translator` API in `lib/on-device-translate.ts` (no request ever leaves the browser), `useMessageTranslations`, a "Translated" chip on the bubble, toggle back to the original (**done**) | **done** |

---

## 8. Localisation & accessibility (AI)

| # | Item | Status |
|---|---|---|
| 8.1 | **No Persian font is loaded** — `--font-sans` has no Arabic-script family; some text still uses `Georgia, serif`. Add Vazirmatn (or Noto Naskh) via `next/font` | **done** |
| 8.2 | Locale-aware plural, number, date and relative-time helpers added to the existing map; report counts use them. Remaining hard-coded counts and dates need migration | **partial** |
| 8.3 | Accessible names on every control — the "~500 unnamed buttons" estimate was replaced by a measurement: `scripts/a11y-names.ts` walks the real JSX and found **seven**, all icon-only ✕ close buttons on panels (stories ×2, collaborator bar ×2, topics bar, listening party) plus the role pills in StaffPanel. All fixed, and the scanner runs inside `ui-verify` (§63q) so a new icon-only button fails the build. `focus-visible` is covered by the shared `:where(button, a, [role="button"])` ring, not per-call-site classes | **done** |
| 8.4 | Add `jsx-a11y` lint rules so new code cannot regress — hard rules error; the interaction rules' warning budget is now pinned at **zero** (`eslint --max-warnings 0`): every pointer affordance carries a role and a keyboard handler, and the debt cannot return (**done**) | **done** |
| 8.5 | Day-mode core text, accent, status and danger tokens now have automated AA contrast checks on common surfaces; remaining custom colours and images need a screen-level audit | **partial** |
| 8.6 | The "Text size" preference now scales more than message bodies — `--mc-text-xs` / `-sm` are ratios of `--mc-text-size` with a clamped ceiling, plus `mc-label` / `mc-meta` for adoption (**done**) | **done**
| 8.7 | English first, Persian second; Persian copy review remains (8.2) | **decided** |

---

## 9. Dropped — do not re-propose (✕)

| Item | Why |
|---|---|
| Badges of any kind in the picker ("NITRO FREE", "TG PREMIUM FREE", caps labels) | Loudest clutter in the app |
| Desktop navigation rail | Contradicts "no new top-level destinations" |
| Full theme **builder** | Replace with presets + one "Advanced" link |
| Tournaments as a new page | A card + sheet in Games is enough |
| Spectator mode / matchmaking | Each adds a destination; park |
| More than three coach marks | Becomes the clutter it was meant to prevent |

---

## 9c. Wave log (what shipped, in order)

| Wave | Shipped |
|---|---|
| 1 | Mini player: one 56 px row, visible close, everything else in ⋯, no blur, pinned (top bar in chat, bottom bar in Music), opt-in 44 px compact mode |
| 2 | Inter + Vazirmatn self-hosted; radius scale collapsed to sm/md/full; type ramp; four shadow tokens as utilities; one global focus ring; skeleton and sheet animations; themed day-mode scrollbars |
| 2 | `Button` / `IconButton` / `Field` / `TextInput` / `Textarea` / `Select` / `Toggle` / `SettingRow` / `Segmented` / `Skeleton` / `EmptyState` / `Progress` / `Sheet` / `SheetHeader` |
| 2 | `app/error.tsx`, `app/not-found.tsx`, `app/global-error.tsx` — the app had none of the three |
| 3 | Real animated emoji: Noto animated WebP/GIF and system glyph fallback (Fluent 3D assets now supplied for built-in packs); in-view only; jumbo 72/56/44 px; animated emoji status; hand-drawn pack SVG and its six wobble classes retired |
| 3 | Fake "NITRO FREE" / sticker badges deleted |
| 3 | 37 images lazy + async-decode; timed-media countdown 4 Hz → 1 Hz; Estates ambient motion collapsed to one opacity breath (and a cascade-breaking brace fixed) |
| 3 | Real-time first: stream is the update path, poll demoted to a 20s/30s repair pass (fast intervals only while disconnected) |
| 4 | Chat cold-open skeleton (`ThreadSkeleton`); emoji status picker de-advertised and animated
| 4 | **Connection dot** (`ConnectionDot`): nothing while the stream delivers, one sentence after a 2.5 s grace period, and "offline" is never blamed on the server |
| 4 | **Sleep timer** in the mini player's ⋯ — the DSP already faded the last four seconds, but only the full player could reach it |
| 4 | **Reset appearance** — one button on Themes, not nine switches to hunt |
| 4 | **Menu drawer: six rows + "More"** — a native disclosure, so the extras keep working without React state |
| 4 | **Jump to latest** (`JumpToLatest`): appears only when the reader is away from the bottom, and never steals the composer's focus |
| 4 | **One story ring** (`.mc-story-ring`): the tray and the profile highlights had two different gradients for the same idea; seen vs unseen is now weight, not colour |
| 4 | **`RowSkeletonList`**: four lists that said "Loading…" in the middle of a panel now draw the rows they are about to show |
| 4 | **⌘⇧F global search** (`GlobalSearchSheet`): one box, tabs for chats (in-memory) / messages (server) / people (server, one tap to a chat), counts that explain the ranking |
| 4 | **Shortcuts**: `j/k` + Enter over the filtered list (`use-list-keys`), `?` → `ShortcutsSheet`, and the palette's "Keyboard shortcuts" row |
| 4 | **⌘K command palette** (`CommandPalette` + `components/use-jump.ts`): chats from the query cache, every surface, each settings section; arrows/Enter/Escape; ⌘F opens in-thread search. Settings opens on the section the palette named |
| 5 | **Batch wave**: blur and `transition-all` sweeps, accent-themed scrollbars, `content-visibility`, three `useDeferredValue` consumers, `useThreadScroll` + `useThreadMarks` extracted (ChatWindow 1,958 lines), per-chat scroll memory, copy-link + `?m=` deep links, haptics vocabulary, install prompt, simple-mode switch
| Gate | ui-verify now parses `globals.css`, bounds the estates motion scan to the estates block, and pins this wave (§60b, §70b) |
| Fix | The 404 is reachable while signed out (`/_not-found` added to the proxy's public routes) |

## 9b. Blockers fixed on the way

| Item | Status |
|---|---|
| **The app could not boot at all** on the base commit: `app/api/groups/[chatId]/` and `app/api/groups/[id]/` are sibling dynamic folders with different slug names, which Next 16 rejects at compile time (`You cannot use different slug names for the same dynamic path`). The `[id]/my-profile` route was moved under `[chatId]` and its parameter renamed | **done** |
| `docs/DESIGN_BACKLOG.md` was not discoverable from the README, which `npm run verify` fails on — linked from the Documentation table | **done** |

## 10. Open questions (?)

All six original questions are answered (see the top of this file). Nothing
blocks work. Two things are **verification**, not decisions:

1. Confirm `/api/events` streams correctly on the deployed Vercel target before
   polling is demoted to fallback (§6.1).
2. Confirm the self-hosted counter table is acceptable for the retention policy
   (it stores aggregate counts only, no identifiers).

---

## 10b. Remaining work

The individual rows above are the source of truth. Earlier wave notes and original
findings are historical; all remaining rows are in scope and prior decisions are
settled. In particular, offline cold launch, media pipeline,
settings route, accessibility audit and the other partial/open rows still need
implementation or verification. Deployed stream behavior and visual appearance
need validation in a real deployment/browser, not an assumption from static checks.

## 11. Suggested order (waves)

| Wave | Contents | Character |
|---|---|---|
| **0** | 6.13 perf HUD, visual snapshots, 5.10 analytics | measure first |
| **1** | §1 mini player (**done**), §3 primitives + Inter + radii + shadows + focus ring | visible in a day |
| **2** | 5.1 error/404/offline screens, §9 deletions, 4.6 composer consolidation | subtraction + safety |
| **3** | 6.2 windowing, 6.3 blur budget, 6.4/6.5 images, 6.6–6.10 | the actual lag |
| **4** | §2 animated emoji, 4.34 profile everywhere, 5.5 call screens | signature |
| **5** | 5.3 activity, 5.7 search, 5.8 ⌘K, 4.26 settings route | completeness |
| **6** | 6.1 event-stream transport, 5.2 offline cache | architecture, own project |

All original questions have been answered; the waves are ordering, not deferral.
