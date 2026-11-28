# MatChat for Windows

A native Windows desktop app (Electron, chosen for Discord-style parity):
installs with NSIS, deep-links `matchat://`, runs the live web app at
`https://mat-chat-tau.vercel.app` with an offline fallback, and updates
itself from GitHub Releases.

| | |
|---|---|
| App id | `com.matchat.app` |
| Installer | `MatChat-Setup-<version>.exe` (NSIS, one-click) |
| Update feed | GitHub Releases `latest.yml` + the setup exe (electron-updater) |
| Smoke gate | `electron . --smoke-test` must print `SMOKE-OK` (the window really loads) |

## Behavior

- Single instance; second launches focus the first.
- `matchat://` protocol links open the app (chats, invites).
- Close-to-tray: the X button hides; the tray menu restores or quits.
- Downloads go to `Downloads/MatChat/` with taskbar progress, or a save
  dialog when the server asks for a filename.
- Network failure shows `offline.html` with retry — never a blank window.
- Updates download silently and apply on quit, with a release-notes dialog.

## CI (`.github/workflows/windows.yml`, mirrored in `docs/windows.yml`)

`npm ci` → `npm run smoke` (real launch) → `npm run dist` (electron-builder,
NSIS) → on `v*` tags attach the exe + `latest.yml` to the Release.

## Notes

- The sandbox that writes this cannot download Electron's binary (CDN not
  allowlisted) — `npm install --ignore-scripts` produced the lockfile;
  the Windows CI runner installs with scripts. `build/icon.ico` is a real
  256px PNG-in-ICO generated from `public/icon-512.png`.
