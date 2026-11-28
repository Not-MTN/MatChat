# Android release signing

This directory holds MatChat's Android release identity — the same identity
the v1 TWA shipped with, so every installed copy updates straight into the
native app.

- `matchat-release.p12` — the release keystore (PKCS#12, alias `matchat`,
  RSA-2048, 30-year certificate).
- `keystore.password.txt` — the keystore/key password.
- `signing-fingerprint.txt` — the public SHA-256 certificate fingerprint,
  the value `public/.well-known/assetlinks.json` advertises.

## ⚠️ Security note — read this

The keystore AND its password are committed to this repository so the CI
release pipeline can sign builds. That is a deliberate convenience tradeoff,
and it is a real risk: **anyone who can read this repository can sign
"MatChat" updates.** Acceptable while the repo is private and
collaborator-trust is small; before a Play Store launch or any wider
collaboration, migrate:

1. `git rm --cached android/keystore/keystore.password.txt android/keystore/matchat-release.p12`
   and add both to `.gitignore`.
2. Store the password as a CI secret (`ANDROID_KEYSTORE_PASSWORD`) and the
   keystore as a base64 secret (`ANDROID_KEYSTORE_B64`), decoded in
   `android.yml` before signing.
3. Keep local copies in a password manager — the keystore IS the app's
   identity (updates must be signed with the same key; losing it means a
   new package id).

## ⚠️ Back this up

If it is lost, every installed copy must be uninstalled before a new build
can be installed, and a future Google Play listing would need a new package
id. Keep `matchat-release.p12` + the password somewhere you control (a
password manager is fine).
