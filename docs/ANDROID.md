# MatChat for Android — v1

The Android app is a **Trusted Web Activity (TWA)** around the live site:
`https://mat-chat-tau.vercel.app`. One codebase, one product — the wrapper is
the installable shell (launcher icon, splash, no browser chrome, notifications
permission, share-into-app), and every feature — chats, calls, music, games —
runs at full Chrome speed inside it.

| | |
|---|---|
| Package id | `com.matchat.app` |
| App name | MatChat |
| Version | 1.0.0 (code 1) |
| Engine | Chrome (TWA) — voice calls, Web Push, media all native-supported |
| Host | `mat-chat-tau.vercel.app` |
| Signing | `android/keystore/matchat-release.p12`, alias `matchat` (see its README — back it up!) |
| Distribution | GitHub Releases: the Android workflow attaches `*.apk` to every `v*` tag |

## Why TWA

"Fast to ship, competitive with Telegram" meant the web app had to run at full
speed with nothing stubbed. A TWA is Chrome: `getUserMedia` (voice calls),
service workers (push), downloads, media — all behave exactly as in the
browser, with none of a WebView's permission quirks. The shell exists so the
app installs, launches, and shares like an app.

## How a release ships

1. `public/.well-known/assetlinks.json` binds the site to the signing
   certificate, so the installed app shows no browser bar. (If the keystore
   is ever re-minted, its fingerprint must replace the one there.)
2. `android/twa-manifest.json` is the app manifest Bubblewrap builds from.
3. `docs/android.yml` (installed at `.github/workflows/android.yml`) builds
   and signs the APK on every push to `main`/`arena/**`, uploads it as a
   workflow artifact, and attaches it to the GitHub Release on `v*` tags.
4. Ship: `git tag v1.0.0-android && git push origin v1.0.0-android` →
   the release page gains `MatChat.apk` → that URL is the download link.

Bump `appVersionName` + `appVersionCode` in `android/twa-manifest.json` for
every release.

## Installing

Android blocks installs from outside the Play Store by default. The install
flow: download the APK → allow "install unknown apps" for the browser/file
manager when prompted → install. The app updates in place (same signing key).

## Google Play — later, no rebuild

Listing on Google Play costs a one-time **$25** developer registration
(free hosting after that) — that fee is why v1 ships on GitHub Releases.
When you register: create the app with package id `com.matchat.app`, upload
the SAME APK (or an AAB built from the same project), paste the store
listing from the app's own descriptions, and the existing
`assetlinks.json` already covers the Play-installed copy. Nothing rebuilds.

## Not in v1 (deliberately)

- Native FCM push — web push runs inside the TWA; a Capacitor-style native
  shell with FCM is the v2 candidate if background push reliability ever
  needs it.
- Tablet/landscape-specific layouts — the web app is already responsive.
