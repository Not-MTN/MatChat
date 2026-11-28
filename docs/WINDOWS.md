# MatChat for Windows

A native Windows desktop app (Electron, chosen for Discord-style parity):
installs with NSIS, deep-links `matchat://`, runs the live web app at
`https://mat-chat-tau.vercel.app` with an offline fallback, and updates
itself from GitHub Releases.

| | |
|---|---|
| App id | `com.matchat.app` |
| Version | 2.0.1 |
| Installer | `MatChat-Setup-<version>.exe` (NSIS, per-user) |
| Update feed | GitHub Releases `latest.yml` + the setup exe (electron-updater) |
| Smoke gates | `npm run smoke` (source) **and** `npm run smoke:packaged` (the built `app.asar` binary) — both must print `SMOKE-OK` |

## The v2.0.0 packaging hole (fixed in 2.0.1)

The first installer crashed on launch on a real machine: `Cannot find
module 'electron-updater'`. Cause: the updater sat in `devDependencies`,
and electron-builder packs only production dependencies into `app.asar` —
the source smoke ran with full `node_modules` and could not see it. Fixes:

1. `electron-updater` is a production `dependency` — it is packed.
2. Its require is guarded — a missing update library now degrades to
   "auto-update disabled", never to a dead app.
3. `--smoke-test` requires the updater to load (SMOKE-FAIL otherwise), and
   CI runs it against the **packaged** binary after `dist` — the exact form
   that installs on a machine.

## Behavior

- Single instance; second launches focus the first.
- `matchat://` protocol links open the app (chats, invites).
- Close-to-tray: the X button hides; the tray menu restores or quits.
- Downloads land in `Downloads/MatChat/` with taskbar progress —
  server-supplied filenames are sanitised and collisions get a ` (n)`
  suffix instead of overwriting.
- Network failure shows `offline.html` with retry — never a blank window.
- Updates download silently and apply on quit, with a release-notes dialog.

## CI (`.github/workflows/windows.yml`, mirrored in `docs/windows.yml`)

`npm ci` → `npm run smoke` (real launch, source) → `npm run dist`
(electron-builder, NSIS) → `npm run smoke:packaged` (the packaged binary
must launch and carry its updater) → on `v*` tags attach the exe +
`latest.yml` to the Release.

## Notes

- The sandbox that writes this cannot download Electron's binary (CDN not
  allowlisted) — `npm install --ignore-scripts` produced the lockfile;
  the Windows CI runner installs with scripts. `build/icon.ico` is a real
  256px PNG-in-ICO generated from `public/icon-512.png`.
