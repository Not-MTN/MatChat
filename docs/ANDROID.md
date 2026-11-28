# MatChat for Android — v2 (native)

v2 is a **real native Android app** (Kotlin + Jetpack Compose). The v1
Trusted Web Activity lives on in `android-twa/` as an archive; the launcher
icon on a user's phone now opens native screens. Where a surface is not
native yet (music player, games, calls, secret chats), the app says so and
opens the web surface **inside the app** — it never pretends.

| | |
|---|---|
| Package id | `com.matchat.app` (unchanged from v1 — updates replace the TWA in place) |
| Version | 2.0.0 (versionCode 2) |
| Min SDK | 21 (Android 5.0) — no Google Play services, no unnecessary dependencies |
| Stack | Kotlin 1.9, Jetpack Compose (BOM 2024.12), Material 3, Retrofit-free plain OkHttp, kotlinx.serialization, coroutines |
| Signing | same keystore as v1 (`android/keystore/`, alias `matchat`) — v2 installs over v1 |
| Distribution | GitHub Releases: `MatChat.apk` + `update-manifest.json` on every `v*-android` tag |

## What is native

- **Auth** — sign in / sign up / two-step verification, session cookies in an
  encrypted cookie jar (`androidx.security` crypto), lockout & validation
  errors surfaced as they are.
- **Chats** — chat list with unread badges + mute + pin states, threads with
  reactions, replies, timed messages, polls, attachments; SSE live updates
  with optimistic sends and retry.
- **Contacts / Search / Profiles** — contact list with add/remove, user
  search, profile screen with message & add-contact actions.
- **Notifications** — local notifications for messages in chats you are not
  looking at (SSE-driven, real previews, tap opens the conversation). They
  arrive **while the app runs** — there is no background push service, by
  design (no Play services). Android 13+ asks notification permission once.
- **Settings** — theme (system/light/dark), the in-app updater, account
  actions.

## What opens the web surface (honest list)

Music (FullPlayer / playlists), Games (Chess / Ludo / Monopoly), Calls, and
Secret chats are not native yet. The Settings screen links them explicitly.

## Cold start & reliability

`AppState.refreshSession()` gives the network probe a **5-second budget**;
cookies decide which door the user sees and the profile refines in the
background. A dead connection can no longer hold the UI on a splash.

## In-app updates

Self-controlled manifest at
`https://github.com/Not-MTN/MatChat/releases/latest/download/update-manifest.json`:
`versionCode`, `versionName`, `notes`, `apkUrl`, `sha256`, `mandatory`,
`minSupportedVersion`. The updater compares `versionCode`, downloads with a
progress bar, verifies SHA-256 before install, and hands off to the system
installer (`FileProvider` + `REQUEST_INSTALL_PACKAGES`). No Play services.

## CI (`.github/workflows/android.yml`, mirrored in `docs/android.yml`)

1. `assembleRelease` + `lintDebug` + `testDebugUnitTest` (JUnit: tolerant
   JSON parsing, manifest pinning, updater version compare, sha256 vector).
2. `connectedDebugAndroidTest` on an **API 23 emulator** (reactivecircus,
   KVM): `SmokeTest` proves cold start reaches an interactive sign-in form.
3. On `v*` tags: `aapt dump badging` extracts version facts from the APK
   itself; the signed `MatChat.apk` + generated `update-manifest.json` are
   attached to the GitHub Release.

Every step that can fail self-annotates with `::error::` (log + lint report +
logcat) because Actions log blobs are unreachable from this environment.

## Known gaps (v2.1 candidates)

- Composer media: `uploadFile` → `sendMessage(attachments)` is wired in the
  API layer but the pick→upload→send UI is not built yet.
- Share-into-app (Android SEND intents) is not implemented — sharing from
  other apps does not land in MatChat yet.
- Notifications with the app killed are not delivered (no FCM — by design;
  the website's web push covers that surface).
- No Play Store listing yet (the plan: same build, same signature).

## Security notes

The release keystore and its password live in `android/keystore/` so CI can
sign releases — a real, documented risk with a migration recipe in that
directory's README. Session cookies are encrypted (API 23+); updates are
SHA-256 verified and restricted to the GitHub release hosts. Full findings:
`docs/PLATFORM_AUDIT.md`.
