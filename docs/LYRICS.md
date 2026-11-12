# Lyrics

Open the full player and choose **Show lyrics**. MatChat looks up the track's
artist, title, and (when available) album and duration using LRCLIB. Those
metadata are sent to LRCLIB; audio and chat contents are not. The request goes
through the existing authenticated Vercel API and does not need another server
or database table. It is limited under the music-search rate limit. LRCLIB is a
third-party service and may be unavailable or may not have a matching song.

Exact lookup is tried when the metadata allow it, followed by a search for the
same title and artist. Matching avoids substituting a different artist; when
multiple recordings match, album and duration take precedence. Synced LRC is
shown with animated words and clickable lines; ordinary LRC has estimated word
timing. Plain lyrics, instrumentals, no result, and network failures are shown
separately. Preview clips can start in the middle of a song, so their timing can
be inaccurate. LRCLIB's lyrics and timing are provided by its community and can
also be wrong.

Results are cached locally in the browser for seven days, with at most 100
entries. Failed requests aren't cached; use **Try again**. Once lyrics have
been opened, the next queued song's lyrics are prefetched at 75% playback, even
if the full player is subsequently closed. This can send the next song's
metadata to LRCLIB. Clearing site data removes this cache. Secret-chat content
is never sent for lyric lookups.

`npm run verify:lyrics` tests parsing and provider behavior with mock responses;
`e2e/lyrics.spec.ts` exercises the player with mocked lyrics in Chromium. Live
LRCLIB availability is not covered by those tests.

## Listen together

A host can explicitly invite one chat to follow playback. Each participant plays
the track on their own device. Only participants in that non-secret chat can
read the host's short-lived state; the server resolves catalog/provider identities
rather than trusting an invitation's URL. The host can stop sharing, and a
listener can leave. This is not a shared audio stream or a call. Browser autoplay
restrictions, unavailable tracks, network and provider delays may prevent or
delay playback. Updates use the existing SSE stream with a 15-second client
reconciliation fallback, so synchronization is best-effort rather than
sample-accurate. The host sends a heartbeat every ten seconds; each follower
polls as a fallback, with database and function usage dependent on activity.
No additional server is required, but free-tier quotas are not guaranteed.

`e2e/listening.spec.ts` checks membership and forged-track rejection, a real
browser music event and missed-event replay on the local demo, and host/follower
controls. It does not test Vercel or live Neon latency, service availability,
or behavior under distributed load.
