# Motion & micro-interactions

MatChat's motion layer is small on purpose. Every animation is CSS (no spring-physics
library for entrances), reads from one shared set of timing/easing tokens, and answers
one of three questions: *where did this come from*, *what happened when I pressed it*,
or *is this thing alive*. If an animation does not answer one of those, it does not
belong in the app. `scripts/ui-verify.ts` §59 pins the contract below.

## The token layer

All timing and easing live in `app/globals.css` on `:root`, and every entrance /
micro-interaction consumes them — nothing hardcodes its own curve:

| Token | Value | Used for |
| --- | --- | --- |
| `--mc-dur-press` | `0.12s` | press feedback — controls must feel mechanical, not laggy |
| `--mc-dur-fast` | `0.2s` | fades, popovers, message drop-in, reaction pop |
| `--mc-dur-med` | `0.28s` | side drawer, tab indicator, toast bars |
| `--mc-dur-slow` | `0.3s` | centered modals, orchestrated hero fades |
| `--mc-ease-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | the single shared curve |

**The clamp:** no token may exceed 0.3s. Motion signals; it does not stall. §59 parses
the tokens out of the stylesheet and fails if any value drifts above the clamp or away
from its pinned number.

## Entrance set

Each entrance is a *class → keyframe → token* triple, and §59 verifies all three match:

| Class | Keyframe | Token | Where |
| --- | --- | --- | --- |
| `message-enter` | `messageSlideIn` | fast | incoming message bubbles |
| `modal-in` | `modalIn` | slow | centered dialogs, floating bars |
| `fade-in` | `fadeIn` | fast | backdrops, the media viewer |
| `popover-in` | `popoverIn` | fast | popovers, emoji picker, panels |
| `mc-drawer-in` | `mcDrawerInLtr` / `mcDrawerInRtl` | med | the chat menu drawer |
| `fade-up` | `fadeUp` | slow | auth hero, empty states (staggered via inline delays) |
| `mc-pop` | `mcPop` | fast | reaction pill appearing |
| `mc-toast-in` | `mcToastIn` | med | undo-send / status bars |
| `tab-indicator-anim` | `tabSlide` | med | emoji/sticker panel tab underline |

**Hygiene rules**, all enforced by §59:

- Entrance keyframes animate **opacity and/or transform only** — never layout
  properties (no width/height/top/left/margin/padding in any entrance keyframe).
  Layout animations jank; this rule keeps every entrance on the compositor.
- Horizontal slides must pair a base keyframe with an `[dir="rtl"]` override so the
  drawer enters from the correct edge in Persian. `mcDrawerInLtr` / `mcDrawerInRtl`
  is the canonical pair. §59 scans the whole stylesheet: any class whose animation
  slides on the X axis without a differing RTL counterpart fails the gate.
- Dead motion CSS is deleted, not left to rot. When this layer was introduced,
  `sheetIn`, `slideUpFade`, `slideDownFade`, `scaleIn`, `breathe`, `shimmer`,
  `cursorBlink`, `vinylSpin`, `gradientShift`, `smooth-scroll` and `stagger-children`
  were removed because no component applied them; `tabSlide` and the waveform were
  kept because they are live.

## Press feedback: `mc-press`

One utility, one weight: `transform: scale(0.96)` over `--mc-dur-press`. It ships on
the compact controls — composer send/emoji/attach, recorder send/lock/camera/discard/
cancel, reaction pills, GIF tiles, the music transport (prev/play/next/shuffle/repeat),
and the primary CTA buttons (join channel, add contact, invite, start messaging).
`press-scale` (the previous, separate press class) was folded into `mc-press` so there
is exactly one press vocabulary.

`mc-press` declares transitions for transform *plus* the hover properties those
controls already animate (background, color, shadow, opacity), so adding it never
degrades an existing hover transition.

## Ambient animation (the exception category)

Some motion exists to say "this is alive", not to signal cause/effect. These are
deliberately outside the 0.3s entrance clamp and the opacity/transform entrance rule:

- `typingDot` (typing indicator), `pulseGlow` (hero accent), `tileShimmer` (GIF
  loading), `float` (auth orbs), `heartFloat` / `noteFloat` / `artGlow` /
  `playerArtGlow` / `waveBar` (music surface), `animate-ping` (live badges).

They still answer the "is this thing alive" question and still collapse to their
final state under reduced motion.

## Reduced motion

`prefers-reduced-motion: reduce` globally collapses **every** animation, transition
and smooth scroll to its final state (`animation-duration: 0.01ms`, zero delays,
single iteration, instant transitions, `scroll-behavior: auto`) with `!important` so
the inline `animationDelay` styles in `AuthShell` and utility classes cannot win.
§59 asserts all five overrides are present. See also `docs/ACCESSIBILITY.md`.

## Deliberately not done

- **No page/route transitions.** App Router navigation is instant by design; adding
  transition orchestration would tax the message list for no signal.
- **No spring-physics entrance library.** CSS keyframes on shared tokens cover the
  three questions above. `framer-motion` is in the dependency tree only for the
  drag-to-reorder interaction on pinned chats, which is user-driven motion, not an
  entrance.
- **No parallax, scroll-jacking, or scroll-triggered reveals.**
- **No per-component easing variants.** One curve. If a designer asks for a second
  curve, the right move is to argue about the first one in this file.
