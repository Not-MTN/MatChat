# Secret-chat security and compatibility

Secret chat encrypts content on devices, but it has **not received an independent
security review**. Do not represent it as audited or as equivalent to a mature
messaging protocol. In particular, the stored long-term keyring can derive old
chain keys: it does **not** provide forward secrecy against keyring compromise.
Device rotation, access to old attachments after peer-device removal, and roster
changes during sends need further design and review. New per-device attachment
markers are validated against the current roster and a stale upload is rejected
with instructions to attach it again. This check, like the text-envelope roster
check, is not atomic with every device change.

A browser needs persistent storage, WebCrypto, a secure HTTPS context and Web
Locks. Direct-chat key generation, publication, restore and ratchet updates use
cross-tab locks; unsupported browsers now fail closed rather than silently using
only a per-page lock. Key publication and keyring restore are coordinated with
each other; tabs invalidate local key caches when the shared keyring changes.
This does not establish safety across different browser profiles or devices, or
replace a protocol review. Browser versions without Web Locks must be updated.

Backups are encrypted locally, but restoring one starts new send epochs rather
than reusing an old counter. Keep backup passwords and backup files safe; the
server cannot recover a lost private key.
