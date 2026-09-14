# Accessibility — the keyboard and motion contract

MatChat is a keyboard-driven product (type a message, press Enter, keep
typing), so the accessibility work is about making the *other* inputs honest:
Tab, Shift+Tab, Escape and the system's reduced-motion preference. This doc is
what the `verify:ui` harness pins — §57 of that suite drives the real
components and fails if any of these promises breaks.

## The dialog contract (Modal and MenuDrawer)

Every overlay in the app follows the same four rules, enforced in
`components/ui/Modal.tsx` (which all 20 modal call sites share) and
`components/chat/MenuDrawer.tsx`:

1. **Focus moves in on open.** Opening a dialog focuses the dialog itself, so
   the next Tab lands on its first control — never on whatever follows the
   dialog in the page.
2. **Tab is trapped.** Tab cycles through the dialog's controls in a loop:
   Tab from the last wraps to the first, Shift+Tab from the first wraps to
   the last. Focus can never wander into the chat behind the overlay.
3. **Focus returns on close.** Escape (or backdrop click) closes the dialog
   and returns focus to the element that had it when the dialog opened —
   usually the button that opened it.
4. **Dialogs are named.** `Modal` accepts a `label` prop; without one it
   derives the name from the first heading it renders (each of these modals
   starts with a title, so the name announced is the one the sighted user
   reads). The menu drawer is `aria-label="Menu"`.

Why the close-callback is read through a ref: the open/close effect must not
re-run (and re-trap focus) just because a parent passed an inline arrow that
is a new identity on every render.

## Focus visibility

`app/globals.css` removes the default outline from inputs/buttons and replaces
it deliberately:

- **Text fields** keep their own border + accent ring treatment (`.mc-input`,
  the composer, the search boxes) — a field showing a ring the moment you
  click into it is correct, since fields accept typing.
- **Buttons, links and `role="button"` elements** draw a 2px accent outline on
  `:focus-visible` — visible to keyboard users, invisible to pointer users
  (buttons do not match `:focus-visible` on a mouse click).

A blanket rule would double-ring the composer, so the split is deliberate and
pinned by the harness.

## Reduced motion

All entrance/presence animation (message slide-in, sheet/modal transitions,
the auth screen's fade-up stagger, floaty orbs, pulse glows, shimmers)
collapses under `prefers-reduced-motion: reduce` to an instant final state.
The media block in `globals.css` sets `animation-duration: 0.01ms` (which
keeps `forwards`-fill animations at their visible last frame rather than
removing them back to `from`), flattens stagger delays to zero, and makes
transitions and smooth scrolling instant. The `!important` flags are the
point: inline `animationDelay` styles (AuthShell) would otherwise outrank the
stylesheet.

## Skip lane and landmarks

The very first Tab on any page surfaces a **"Skip to content"** link (clipped
out of the pointer world with `sr-only`, not `display:none`, so it stays in
the accessibility tree). It targets the `<main id="matchat-content">`
landmark in the authenticated shell — the same element a screen reader's
"jump to main" shortcut lands on.

## What is deliberately NOT done

- **No aria-live message announcements.** A busy group chat would turn a
  screen reader into a firehose; new-message audio is a notification-setting
  decision, not an accessibility one.
- **Arrow-key tab navigation** in the emoji picker / music tabs: the tabs are
  real buttons (`role="tab"`, `aria-selected`, Tab-reachable); the WAI-ARIA
  arrow-key pattern is a refinement, not a missing affordance.
- **Full RTL mirroring of the chrome** — shipped, see
  [`RTL.md`](RTL.md) for the logical-property contract and what stays
  physical on purpose.

## Verification

`npm run verify:ui` §57 drives `Modal` and `MenuDrawer` in a DOM and asserts:
focus lands inside on open, Tab/Shift+Tab loop, Escape closes and restores
focus, heading-derived and explicit dialog names, the reduced-motion media
block, and the skip-link/landmark wiring. `scripts/ui-verify.ts` also pins
the focus-ring split described above.
