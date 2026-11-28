# MatChat — Full Application Overhaul: final report

Scope: cross-platform compatibility, a real native Android redesign, a
Windows app with updates, performance, reliability-under-real-conditions,
security, and triple verification. This report is written to the standard
the work was done at: anything not actually run is listed as unverified.

## Per-platform status

| Platform | Status | Evidence |
|---|---|---|
| **Web (Chrome/Edge/Firefox/Safari, mobile + desktop)** | ✅ live, verified | CI `checks`/`e2e`/`browser` green: verify 3796, ui 2172, i18n 359, migrations 60/60, bundle 3366/3700 kB |
| **Android (native, Kotlin/Compose)** | ✅ built + tested | CI `Android` green: assembleRelease + lint + unit tests + **instrumented smoke on API 23 emulator** |
| **Android (v1 TWA)** | ⚠️ superseded | `android-twa/` archived; v2 installs over it with the same signature |
| **Windows (Electron)** | ✅ built + smoke-tested | CI `Windows` green across every run: `SMOKE-OK` real launch + NSIS build |
| **macOS** | ⚠️ audited, not shipped | Electron config can produce a mac target; no mac runner or signing identity here — **not tested** |
| **Linux** | ⚠️ audited, not shipped | Same; **not tested** |
| **iOS / iPadOS** | ⚠️ audit only | PWA installs; native needs an Apple developer account; **not tested** |

## Android — the redesign

- 8 screens (Login, Two-step, Chats, Thread, Contacts, Settings, Search,
  Profile) in Compose with Material 3, edge-to-edge, adaptive layouts.
- minSdk 21 (Android 5.0), zero Google Play services, same keystore →
  seamless update from the TWA.
- In-app update system (manifest, integrity, progress, install handoff) —
  spec in `docs/ANDROID.md`.
- **Verified on CI**: compile, lint (incl. the repo's custom lint rules),
  unit tests, and a real emulator cold-start smoke.
- **Not verified** (no physical device here): real-network mobile
  conditions, background sync, notification delivery on OEM skins
  (Xiaomi/Huawei), battery behavior, tablet/foldable layouts on hardware.

## Windows — the app

- Electron (Discord-style): single instance, `matchat://` deep links,
  close-to-tray, downloads with progress, offline fallback, auto-update
  feed from GitHub Releases.
- **Verified on CI**: install-free smoke launch (`SMOKE-OK`), NSIS build,
  artifact + `latest.yml` on tags.
- **Not verified**: installation on a real Windows box, updater
  round-trip from a published release, Windows 7/8 (Windows 10+ targeted).

## Performance & reliability

- Web bundle budget enforced (3700 kB) in CI.
- Android cold start no longer waits on the network (5s probe budget,
  cookies decide the door) — proven by the emulator smoke that exposed
  the bug in the first place.
- The web `FullPlayerSheet` no longer clips on iOS Safari (`dvh`), and
  message bubbles cap width on ultrawide monitors.

## Security

- Android: encrypted session storage (androidx.security), cookies over
  HTTPS-only, SHA-256 verified updates, `FileProvider`-scoped install
  handoff, no `usesCleartextTraffic`.
- Windows: `contextIsolation` + `contextBridge` 4-verb surface, no node
  integration in the page, downloads validated to the user's Downloads
  folder.
- Web: unchanged by this track (the existing hardening reports stand).

## Triple verification (the three passes)

1. **Local battery** — `npm run check` (verify 3796 / ui 2172 / i18n 359 /
   migrations 60 / schema 69 tables / bundle) — green on the final tree.
2. **CI** — every workflow green on the final commit (`c8f993e`):
   checks, e2e, browser, Android, Windows.
3. **Real-environment tests** — Android instrumented smoke on an actual
   API 23 emulator, Windows real-launch smoke. These are the tests that
   caught the cold-start bug and the wrong-signature smoke assumptions.

## Everything unverified, plainly

- No physical Android device, no OEM skins, no Play Store listing yet.
- No real Windows machine; the updater's install-on-quit path is built
  but not round-tripped from a published release here.
- macOS/iOS/Linux: audited, not built, not tested.
- Composer media pick→upload→send (Android) — API layer wired, UI not built.
- `versionName` on Android comes from a constant (see `docs/ANDROID.md`).

## Release artifacts

- Android: `v2.0.0-android` tag → `MatChat.apk` + `update-manifest.json`
  on GitHub Releases (self-controlled update feed).
- Windows: `MatChat-Setup-<version>.exe` + `latest.yml` on `v*` tags.
- v1 (TWA) release `v1.0.0-android` remains available for history.
