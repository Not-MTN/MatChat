# Reporting and moderation

## Current status

Reporting, review, and manual account suspension and reinstatement are implemented.
Marking a report actioned records a disposition; it does not itself suspend an
account. Use the separate account action on a user or message report.

## Filing a report

Users can report another user from their profile, or a non-timed message from its
More actions menu. A reason is required; an optional note is limited to 500
characters. An open report is deduplicated per reporter and target; filing it
again updates the note and reason. The server validates membership for messages
and chats, refuses deleted and timed messages and limits report creation. The
only acknowledgement is receipt, not an outcome or queue count.

Secret chats remain encrypted. The server cannot show secret message content to
moderators; a reporter should include only information they choose to disclose
in their note. Reports do not automatically forward plaintext, media, or nearby
messages.

## Review

Admins and owners can open the report queue under Settings → Privacy & security
→ Password & sessions → Moderation. The route checks the session, two-step gate,
and current platform role. Review of a target and resolution are logged. The
queue shows a bounded preview of the reported target only: a single current
message, public identity fields, or chat name/type. It does not reveal nearby
messages or private profile fields. Deleted and timed messages and encrypted
content are not disclosed. Resolution is a conditional single-winner update;
re-reporting is possible after a resolution.

## Remaining work

Suspension and reinstatement require a reason and write an append-only audit row
in the same database statement as the account change and session revocation.
Admins can act on members and curators; owners can also act on admins. Nobody
can act on themselves or an owner. Reinstatement revokes sessions as well, so a
previous session does not revive. Pending scheduled sends are marked failed.

Authentication checks account status before creating password or passkey
sessions; application API and shell reads check it again. Auth endpoints are
also guarded, session cookie caching is off, and realtime streams re-check the
session and account before each emitted frame. A database failure fails closed.
Already executing requests or sends can finish if they passed their checks before
suspension; enforcement does not roll back work already in flight. These checks
add database queries to API requests and realtime events on Neon.

The operator can access old reports by choosing their status and paging through
the queue, to reinstate an account without needing a fresh complaint. Actions
cannot target a deleted user or a chat report. Role changes and suspension
operations through the app now share a transaction-scoped advisory lock; their
authority and target checks run after the lock is acquired. Role changes and
their audit entries are atomic. Direct database edits bypass the lock and must
be coordinated separately. Already-running requests and session creation are
not globally serialized with suspension. This change has not been verified on
live Neon and does not replace an independent security review.

`npm run verify:moderation` exercises suspension authority, rollback, audit and
session revocation against PGlite; `e2e/suspension.spec.ts` covers password
sign-in and an already-open realtime stream. `e2e/passkey-suspension.spec.ts`
uses a Chromium virtual authenticator on the demo localhost RP to verify that a
registered passkey cannot sign in while suspended and can sign in after
reinstatement. Live Neon and real-device passkeys remain unverified. `npm run verify` exercises target authorization, deduplication, bounded secret
message disclosure and concurrent resolution against Postgres. `npm run
verify:ui` exercises report form validation. `e2e/reports.spec.ts` covers the
HTTP role gate and queue using demo accounts.
