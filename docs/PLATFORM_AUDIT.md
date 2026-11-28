# Platform audit — native Android, Windows desktop, release pipeline

Full audit of the overhaul deliverable (2026-11-28), after the v2.0.1
Windows hotfix. Every finding below was located in the actual tree, fixed
in this pass where it is a defect, and re-verified (unit tests, the
packaged-binary smoke, the emulator suite, the web battery). Findings that
are risks we accept say so plainly.

## Android

| # | Severity | Finding | Status |
|---|----------|---------|--------|
| A1 | **High (accepted risk)** | The release keystore **and its password** are committed to the repo so CI can sign builds. Anyone with repo access can sign "MatChat" updates. | **Documented** with a migration recipe (`android/keystore/README.md`); the CI-secret migration itself needs repo-admin action outside this environment |
| A2 | **High (bug)** | `Updater.download` targeted the app's **internal** `cacheDir` — the DownloadManager provider is a separate process and cannot write there; every real-device update download would fail | **Fixed**: app-specific external files (internal fallback), `filepaths.xml` covers both |
| A3 | **High (bug)** | `AppState.versionCode` was never initialised (stayed `0`) — the updater compared against 0 and offered an "update" on every Settings open, forever | **Fixed**: `BuildConfig.VERSION_CODE` |
| A4 | Medium (bug) | Failed sends were invisible: `sendMessage`'s callback was ignored (`{ }`) and the optimistic bubble stayed as if sent | **Fixed**: the phantom bubble is removed and a snackbar reports the failure |
| A5 | Medium (security) | The updater downloaded from whatever `apkUrl` the manifest named — no scheme/host enforcement | **Fixed**: https-only, `github.com`/`objects.githubusercontent.com` allowlist; unit-pinned (`apkUrlAllowlistIsStrict`) |
| A6 | Medium (bug) | FileProvider authority was a constant — release and `.debug` builds (applicationIdSuffix) collide at install time | **Fixed**: `${applicationId}.fileprovider` placeholder + `packageName` in code |
| A7 | Low (bug) | `versionName` was a hardcoded string in Settings | **Fixed**: `BuildConfig.VERSION_NAME` |
| A8 | Medium (gap→implemented) | Manifest declares `POST_NOTIFICATIONS` and comments claimed stream-driven local notifications — nothing posted notifications and no runtime permission was ever requested | **Implemented**: `messages` channel, SSE-driven notifications with real previews, tap routes through the deep link, one-time Android 13+ permission request. Honest limit: notifications arrive **while the app runs** (SSE); there is no background push service — by design (no Play services) |
| A9 | Low (robustness) | SSE frames were parsed by regex, dropping the embedded message payload | **Fixed**: real JSON parse (previews survive escaping) |

Verified after the fixes: `assembleRelease` + `lintDebug` + unit tests
(ModelsTest now includes the URL allowlist vectors) + the API-23 emulator
smoke, all on CI.

## Windows

| # | Severity | Finding | Status |
|---|----------|---------|--------|
| W1 | Medium (security) | `will-navigate` allowed `file://` navigation inside the app window | **Fixed**: the window navigates only within the app origin |
| W2 | Medium (security) | `setWindowOpenHandler`/`will-navigate` handed **any** URL to `shell.openExternal` — `file://`, `smb:`, custom protocol handlers reachable from a crafted page | **Fixed**: https/mailto allowlist |
| W3 | Medium (bug) | Downloads saved to the Downloads root with unsanitised server-supplied names and silently overwrote collisions (docs claimed `Downloads/MatChat/`) | **Fixed**: sanitised basename into `Downloads/MatChat/`, `name (n).ext` collision suffix — code now matches the documented behavior |
| W4 | Medium (bug) | Deep links: only `second-instance` handled (cold-start links dropped), and `matchat://` was forwarded to a renderer bridge the web app never consumed — links opened the window but never navigated | **Fixed**: cold-start argv handled; `matchat://chat/<id>` maps to the web route `/c/<id>` and navigates |
| W5 | High (bug, fixed in 2.0.1) | v2.0.0 packaged `electron-updater` as a devDependency — the installed app crashed on launch | **Fixed** (previous pass) + the packaged-binary smoke now gates releases |

Verified after the fixes: `npm run smoke` (source) and `npm run smoke:packaged`
(the packaged `app.asar` binary) on CI.

## Release pipeline

- `update-manifest.json` version facts come from `aapt dump badging` of the
  built APK — never from prose; the manifest is generated inside the tag
  job and attached next to the APK. ✓
- Both workflows mirror byte-identically into `docs/`. ✓
- The Windows release assets of the broken v2.0.0 were deleted so the crash
  build is not downloadable. ✓

## Known gaps (unchanged by this audit, listed in OVERHAUL.md)

- Composer media pick→upload→send (Android): API layer wired, UI not built.
- Share-into-app (Android SEND intents): not implemented.
- Background notifications with the app killed: not delivered (no FCM —
  by design; the website's web push covers that surface).
- macOS/iOS/Linux: audited, not built, not tested.
