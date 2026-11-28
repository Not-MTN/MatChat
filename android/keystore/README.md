# Android release signing

This directory holds MatChat's Android release identity. The app is a TWA
(Trusted Web Activity) around https://mat-chat-tau.vercel.app — see
`docs/ANDROID.md` for the whole picture.

- `matchat-release.p12` — the release keystore (PKCS#12, alias `matchat`,
  RSA-2048, 30-year certificate).
- `keystore.password.txt` — the keystore/key password.
- `signing-fingerprint.txt` — the public SHA-256 certificate fingerprint,
  the value `public/.well-known/assetlinks.json` advertises.

## ⚠️ Back this up

The keystore IS the app's identity: Android only accepts updates signed
with the same key. If it is lost, every installed copy must be uninstalled
before a new build can be installed, and a future Google Play listing would
need a new package id. Keep `matchat-release.p12` + the password somewhere
you control (a password manager is fine).

## The v1 tradeoff, deliberately

These files are committed to a public repository so the Android workflow can
sign builds with zero configuration. That means the update-signing key is
effectively public — acceptable for v1 (a sideloaded open-source app gains
update-identity, not secrecy; anyone can already ship a fake build), but it
should not stay this way. Hardening (no rebuild needed): add two Actions
secrets — `ANDROID_KEYSTORE_BASE64` (base64 of the .p12) and
`ANDROID_KEYSTORE_PASSWORD` — and delete both private files from the repo.
The workflow already prefers secrets when present. A Google Play listing
later replaces all of this with Play App Signing.
