# Persian interface and RTL

Settings → Appearance → Language offers English and فارسی. Choosing Persian
mirrors the entire chrome — sidebar, headers, modals, the music surface, the
settings themselves — from right to left. Message text does not change: it
already renders per-paragraph through `dir="auto"` / `unicode-bidi: plaintext`,
so Persian and English messages sit correctly inside either chrome.

## The mechanism

1. **A `language` pref** (`en` | `fa`) in the same localStorage blob as theme
   and text size (`lib/app-prefs.ts`). An unknown stored value clamps to `en` —
   a layout the chrome was never mirrored for is a bug, not a preference.
2. **Applied before the first paint.** The boot script in `app/layout.tsx`
   sets `dir` and `lang` on `<html>` from localStorage, the same way it
   already applied day/night. `applyPrefsToDocument` keeps them in sync on
   every later change. A chrome that flips a moment after load is a flash, not
   a feature.
3. **The chrome is logical.** Directional spacing, borders, rounding and
   alignment use the logical Tailwind utilities (`ms-*`, `me-*`, `ps-*`,
   `pe-*`, `start-*`, `end-*`, `text-start`, `text-end`, `border-s/e`,
   `rounded-s/e`, corner forms `rounded-se/ee`), which follow `dir`
   automatically. `verify:ui` §58 audits every `className` in the tree: a
   physical `ml-`/`left-`/`border-l-` token fails the build unless it is in
   the two-entry allowlist below.
4. **Directional glyphs mirror.** Back arrows, reply/forward, the send
   plane, play/skip and "more" chevrons carry the `rtl-mirror` class, which
   flips them with `scaleX(-1)` under `[dir="rtl"]` — and only there. The
   glyph flips wherever the button lands, because the class is on the glyph,
   not on the button.

## What stays physical, deliberately

- **The auth screen's two decorative orbs** — symmetric decorations at fixed
  corners; mirroring them is meaningless and they are the audit's allowlist.
- **Touch gestures** (swipe-to-reply distance, image-editor pixel handles,
  trim sliders) — a finger is a finger; coordinates are physical.
- **Two 1px optical nudges** on symmetric icons in the upload preview.
- **Transform-based centering is direction-aware via `abs-center-x`**
  (`inset-inline-start: 50%` plus a translate whose sign flips under RTL) —
  transform itself is always physical, so the pairing lives in one CSS class
  rather than being re-derived at each call site.

## Translation coverage and limitations

`lib/i18n.ts` and `lib/i18n-extra.ts` provide explicit Persian translations
used across navigation, chat, settings and security, reporting, music, groups,
contacts, parts of the games and authentication screens. `useT` is used for labels and attributes, while
`Trans` marks static interface text. User names, messages, lyrics and other
user-provided content are never passed through the dictionary. Untranslated
strings fall back to English. Coverage is **not complete**: various dialogs,
dynamic messages, games, authentication screens and accessibility labels still
need translations and review by a Persian speaker.

## Verification

`npm run verify:ui` §58 pins: direction round-trips on the document, the
unknown-value clamp, the pre-paint boot script, the physical-token audit with
its allowlist, the `abs-center-x` pattern, the `rtl-mirror` glyphs, the CSS
rules backing both, and the Settings radiogroup.

`e2e/persian.spec.ts` checks a representative language switch, settings,
navigation, channel discovery, contacts and composer flow, including untranslated
user content; it does not assert complete coverage.
