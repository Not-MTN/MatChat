import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { rateLimits } from "@/db/schema";
import { increment, logger } from "@/lib/log";

/**
 * Shared, deployment-wide rate limiting.
 *
 * WHY THIS EXISTS
 * The original limiter (lib/auth-rate-limit.ts) stored its sliding window in a
 * per-process `Map`. That is correct for one long-lived server and useless for
 * the deployment this app actually targets: on serverless every concurrent
 * instance holds its own counter, so the effective limit is N× the configured
 * one, and a recycled instance forgets everything. An attacker gets a free
 * reset just by retrying.
 *
 * WHERE THE STATE LIVES
 * In Postgres — the database the app already has. No Redis, no Upstash, no new
 * credentials to invent or provision. The cost is one small upsert per limited
 * request, which is acceptable for the endpoints listed in LIMITS (all of them
 * already do more DB work than that).
 *
 * WHY A FIXED WINDOW, NOT A SLIDING ONE
 * A sliding window needs the list of hit timestamps, so it is read-modify-write
 * — and the Neon HTTP driver has no multi-statement transactions, so two
 * concurrent requests would both read the same list and both write, losing a
 * hit. A fixed window is a single atomic `INSERT ... ON CONFLICT DO UPDATE ...
 * RETURNING`, which is race-free by construction. The trade-off (up to 2× the
 * limit across a window boundary) is irrelevant at these thresholds.
 *
 * FAILURE MODE — DELIBERATELY SPLIT
 * If the counter query itself fails we must choose between availability and
 * protection, and the right answer differs per endpoint:
 *
 *   • Ordinary authenticated actions (sending messages, searching, uploading)
 *     FAIL OPEN. A database hiccup must not stop people from talking, and those
 *     endpoints are authenticated and authorized on their own — the limit is
 *     abuse-dampening, not a security boundary.
 *
 *   • Credential endpoints (sign-in, registration, password change, account
 *     deletion, security operations) FAIL CLOSED with a 503. For these the
 *     limiter IS the brute-force defence, so silently disabling it during an
 *     outage hands an attacker unlimited password guesses at exactly the moment
 *     nobody is watching. Refusing logins for the duration of a database
 *     outage costs little: the login would fail anyway, since verifying a
 *     password needs the same database.
 *
 * `CREDENTIAL_LIMITS` below is the list that fails closed.
 */

/** One rate-limit rule. */
export interface LimitRule {
  /** Window length in seconds. */
  windowSeconds: number;
  /** Maximum requests permitted per key within one window. */
  max: number;
}

/**
 * Every limited operation, in one table so the policy is reviewable at a glance.
 *
 * Keying choice per rule is deliberate:
 *   • Credential endpoints key on the ACCOUNT under attack *first*. The
 *     preview/demo deployment puts every user behind one shared proxy address,
 *     so a tight IP bucket would lock everyone out together, while account keying
 *     throttles a password-guessing run regardless of how many IPs it rotates
 *     through.
 *   • `signInIp` is the one loose IP-keyed exception, and it exists because
 *     account keying alone has the mirror-image hole: a spray that tries ONE
 *     password against ten thousand addresses never touches any single account
 *     bucket. It is set an order of magnitude above anything a crowd behind one
 *     address can generate, so it only ever catches the automation case.
 *   • Registration keys on IP, because there is no account yet.
 *   • Authenticated actions key on the user id, which is server-derived and
 *     cannot be spoofed.
 */
export const LIMITS = {
  /** Password sign-in attempts against one account. */
  signIn: { windowSeconds: 10 * 60, max: 8 },
  /** New accounts from one IP. Generous: a shared office/school NAT is normal. */
  signUp: { windowSeconds: 60 * 60, max: 20 },
  /**
   * Failed-or-not sign-in attempts from one address — the backstop for a
   * password spray that never revisits the same account.
   *
   * 1200/hour is ~1 attempt every 3 seconds from a single address, which no
   * human does and no useful attack sustains. The ceiling is set from the
   * other direction, too: a 400-person office behind one NAT where everyone
   * signs in three times an hour is 1200, so a legitimate crowd cannot trip it
   * by being busy. `signUp` is far tighter (20/hour) because creating accounts
   * is a rarer, more expensive action than typing a password.
   */
  signInIp: { windowSeconds: 60 * 60, max: 1200 },
  /** Password changes for one account. */
  passwordChange: { windowSeconds: 60 * 60, max: 10 },
  /**
   * Email-change requests for one account. Each attempt re-verifies the current
   * password (a password oracle for a stolen session) and mails two inboxes, so
   * the ceiling is tight: five tries an hour is plenty for someone who mistyped
   * their new address twice, and useless for guessing or for spamming arbitrary
   * inboxes with verification links.
   */
  emailChange: { windowSeconds: 60 * 60, max: 5 },
  /** Security operations: session revocation, two-step enable/disable/verify, bot link management. */
  securityOp: { windowSeconds: 10 * 60, max: 30 },
  /** Authenticated bot webhook updates; shared per provider to bound inbound work. */
  recoveryBotWebhook: { windowSeconds: 60, max: 600 },
  /** Account deletion attempts (each one re-checks a password). */
  accountDelete: { windowSeconds: 60 * 60, max: 5 },
  /** Messages sent by one user. Well above human typing speed, below scripting. */
  messageSend: { windowSeconds: 60, max: 60 },
  /** User-directory searches by one user — the main enumeration vector. */
  userSearch: { windowSeconds: 60, max: 60 },
  /**
   * The activity feed. Exempt from the mutating-route audit (it is a GET), so it
   * needs its own line here or it has no ceiling at all: one call scans up to 200
   * messages plus the viewer's games, and the request body is empty.
   */
  activityFeed: { windowSeconds: 60, max: 30 },
  /** Private message reminder creation and dismissal. */
  messageReminder: { windowSeconds: 10 * 60, max: 60 },
  /** External voice transcription is a billable operation. */
  voiceTranscription: { windowSeconds: 60 * 60, max: 20 },
  /** File uploads by one user. */
  upload: { windowSeconds: 60 * 10, max: 60 },

  /*
   * Recovery and mail endpoints. These matter because each one is both
   * rate-limited-by-nature (a provider bill, an inbox) and a probe: whoever
   * calls them is by definition unauthenticated or half-authenticated, so
   * there is no session to lean on for identity.
   *
   * Both key on the ACCOUNT rather than the IP for the same reason sign-in
   * does: an attacker rotating addresses to dodge an IP bucket keeps hammering
   * the same inbox, and a shared proxy (the preview deployment, a corporate
   * NAT) would otherwise punish everyone behind it at once.
   */
  /** "Send me a reset link" for one account. ~3 per 15 min is plenty. */
  passwordResetRequest: { windowSeconds: 15 * 60, max: 3 },
  /** Hard ceiling on reset requests per IP, to stop directory spraying. */
  passwordResetIp: { windowSeconds: 60 * 60, max: 25 },
  /** Redeeming a reset token — low ceiling because it should happen once. */
  passwordResetConfirm: { windowSeconds: 10 * 60, max: 6 },
  /** Verification emails to one account. */
  verificationEmail: { windowSeconds: 10 * 60, max: 4 },
  /** Creating a group per user: rooms are cheap, so the cap is about spam. */
  groupCreate: { windowSeconds: 60 * 60, max: 10 },
  /** Creating a channel per user. */
  channelCreate: { windowSeconds: 60 * 60, max: 10 },
  /** Creating a direct chat per user — the classic unsolicited-message vector. */
  chatCreate: { windowSeconds: 60 * 60, max: 40 },
  /** Redeeming an invite link (unauthenticated caller). */
  inviteRedeem: { windowSeconds: 10 * 60, max: 15 },
  /** Revoking an invite link, per chat. */
  inviteRevoke: { windowSeconds: 10 * 60, max: 30 },
  /**
   * Spending a two-step recovery code. The code itself is 73 bits, so guessing
   * is not the threat — the threat is a leaked code being tried against any
   * account until one sticks, plus the plain embarrassment of a locked-out
   * person hammering a field. Five tries a window is generous for the second
   * and useless for the first.
   */
  twoStepRecover: { windowSeconds: 10 * 60, max: 5 },
  /** Polls created by one user. A poll is a message, so this is a spam bound. */
  pollCreate: { windowSeconds: 10 * 60, max: 30 },
  /** Ballots cast. Re-voting is a write, and "30 a minute" is not a real need. */
  pollVote: { windowSeconds: 60, max: 30 },
  /**
   * Closing a poll, per user. A person closes each poll once, so this is not a
   * spam bound — it is a bound on the retry loop: every close publishes a
   * `message-update` frame to the whole room, and a client stuck retrying would
   * otherwise make everyone else's tally refetch on its schedule.
   */
  pollClose: { windowSeconds: 60, max: 10 },
  /**
   * Game challenges sent. A challenge writes a card, fans out a realtime frame
   * AND a push to one specific person, so it is metered like the ping it is:
   * twenty an hour is generous for a sociable evening and useless for making
   * someone's phone buzz on a schedule. (Blocking is the boundary; this is the
   * dampener on top of it.)
   */
  gameChallenge: { windowSeconds: 60 * 60, max: 20 },
  /**
   * Accepts and declines — one per invite in an honest client, so this only
   * ever fires on a retry loop. Resign shares the bucket: same shape of write
   * (one CAS + one frame), same "a person does this once per game" cadence.
   */
  gameRespond: { windowSeconds: 10 * 60, max: 30 },
  /**
   * Moves played. The hot path, and the one number the whole games design is
   * budgeted around: each move is ~5 single-row statements plus one frame.
   * Sixty a minute is ~4x a fast human blitz peak — enough that no real game
   * ever trips it, tight enough that a scripted flood is bounded per user
   * before the platform's own budget is.
   */
  gameMove: { windowSeconds: 60, max: 60 },
  /**
   * Rematches proposed. Each one is a fresh invite (message + push + rows),
   * so it is metered like a challenge with a shorter window: ten in ten
   * minutes covers the "one more, one more, ONE more" streak and nothing else.
   */
  gameRematch: { windowSeconds: 10 * 60, max: 10 },
  /** Pins dropped. Low because a device can only be in one place. */
  locationSend: { windowSeconds: 60, max: 20 },
  /** Abuse reports filed. The queue is a person's working time. */
  reportCreate: { windowSeconds: 60 * 60, max: 10 },
  /** Scheduled sends queued per user. */
  messageSchedule: { windowSeconds: 10 * 60, max: 40 },
  /** Dispositions and account actions by an operator. */
  adminModeration: { windowSeconds: 60, max: 60 },
  /** Chat exports. Each one renders a whole conversation. */
  chatExport: { windowSeconds: 10 * 60, max: 6 },
  /** Forwarding, per user: each forward fans out to up to 10 chats. */
  forward: { windowSeconds: 60, max: 20 },
  /** Push endpoint registrations. A browser needs a handful, never hundreds. */
  pushSubscribe: { windowSeconds: 60 * 60, max: 12 },
  /**
   * Typing pings, per user. The client throttles itself to one per second per
   * chat, and a person with two threads open is legitimately 120/min, so the
   * ceiling sits above that rather than next to it. Dropping a typing ping is
   * invisible to the sender (fire-and-forget), so this bound is about the
   * streaming cost, not about the user.
   */
  typing: { windowSeconds: 60, max: 180 },
  /** Mutating a message (edit / delete / restore / pin / react). */
  messageMutate: { windowSeconds: 60, max: 60 },
  /** Publishing a secret-chat public key (once per device per chat, in practice). */
  secretKey: { windowSeconds: 60 * 60, max: 30 },
  /*
   * The rest of the write surface. These exist because "mutations are cheap" is
   * only true until something writes a row, fans out a realtime frame and wakes
   * the push workers — at which point an unbounded endpoint is a denial of service
   * you can trigger by tapping. Windows are set from the human side (what a real
   * client does in a minute of use) and the ceiling from the machine side, so no
   * limit here is reachable by an actual conversation.
   */
  /** Editing/renaming/leaving a chat, pin order — per-user, not per-chat, so an
   *  account spread across fifty rooms is still one throttled account. Sized for
   *  an inbox-cleanup session (mute + pin + archive across dozens of chats),
   *  because tidying up is the one time a user genuinely batches these. */
  chatEdit: { windowSeconds: 60 * 60, max: 120 },
  /**
   * Read receipts. Fired on open *and* for each arrival in a chat that is
   * already open, so a busy channel is the worst case; a dropped one is
   * corrected by the next poll (the client deliberately does not retry).
   */
  readReceipt: { windowSeconds: 60, max: 240 },
  /** "Viewed once" receipts: batched per viewport, idempotent, scroll-driven. */
  messageViews: { windowSeconds: 60, max: 240 },
  /**
   * Media streaming — the byte-serving routes behind playback and image loads.
   *
   * The loosest bucket in the table, and it has to be. HTML5 audio does not
   * fetch a track once: it opens a byte range, then re-opens one per seek, so a
   * single listen is around six requests and iOS issues more than that. 600 per
   * ten minutes is roughly 5x a heavy listener (20 track changes, each seeked,
   * plus cover art), while still turning a runaway retry loop or a scripted
   * drain into a 429 instead of an open tap on the storage meter.
   */
  mediaStream: { windowSeconds: 10 * 60, max: 600 },
  /**
   * Presence heartbeat. Derived, not guessed: PRESENCE_HEARTBEAT_MS is 25s, so
   * one tab is 144/hour and the ceiling is ~4× that — enough for several open
   * tabs, low enough that a wedged interval loop still gets cut off. A limit
   * that a healthy client can reach is not a limit, it is an outage.
   */
  presence: { windowSeconds: 60 * 60, max: 600 },
  /** Block/unblock: each one rewrites the participant rows of every shared chat.
   *  Roomy because a spam wave is cleared by blocking dozens of accounts in one
   *  sitting, and that is the behaviour we want to keep cheap. */
  blockOp: { windowSeconds: 60 * 60, max: 120 },
  /** Saving a contact (one request each) or importing an address book (one
   *  request, many rows) — the ceiling counts requests, so an import of 500
   *  numbers is a single hit here. */
  contactOp: { windowSeconds: 60 * 60, max: 120 },
  /** Profile and settings writes: a settings sheet with a PATCH per toggle is
   *  normal use, so this is deliberately not tight. */
  profileEdit: { windowSeconds: 60 * 60, max: 120 },
  /**
   * Adding, removing or joining members — the operation that notifies people,
   * which is why it is bounded at all. Sized against MAX_GROUP_MEMBERS: building
   * a full 50-seat room one member at a time is 50 requests, so the ceiling
   * covers several such rooms and a script still gets stopped.
   */
  membershipOp: { windowSeconds: 60 * 60, max: 300 },
  /** Minting an invite link. */
  inviteCreate: { windowSeconds: 60 * 60, max: 30 },
  /** Opening timed media: a read, but one that starts a shared countdown and
   *  mutates the row, so it is metered like a write. */
  openTimed: { windowSeconds: 60, max: 30 },
  /**
   * Composer draft autosave. Debounced client-side (~once per pause in typing),
   * but a busy typist across several tabs still has to be bounded so a stuck
   * client cannot turn keystrokes into an unbounded write stream.
   */
  draftSave: { windowSeconds: 60, max: 240 },
  /**
   * Link-preview fetches requested by one account.
   *
   * Each miss costs an outbound request to a third-party host, so this is the
   * one limit whose purpose is to protect somebody *outside* the app (and our
   * egress bill). 30/hour is permissive against the cache: a preview is fetched
   * once per URL per seven days, so 30 unseen links in an hour is a person
   * pasting a lot of links, not someone reading a chat.
   */
  linkPreview: { windowSeconds: 60 * 60, max: 30 },
  /**
   * Proxied preview images, which is a small capped read rather than a page
   * fetch. Higher than `linkPreview` because scrolling a chat with several
   * linked messages loads a thumbnail per card per screen, and the client's
   * react-query cache means a re-render is not a re-request. 120/minute is
   * around two image loads per second of continuous scrolling.
   */
  linkImage: { windowSeconds: 60, max: 120 },
  /*
   * Music. Provider quotas (iTunes ~20 req/min/IP) make server-side metering
   * mandatory rather than decorative — each of these is also a write or an
   * outbound fetch, so an unbounded client would turn us into a free mirror.
   */
  /** Catalog search. Mirrors the iTunes throttle reality. */
  musicListening: { windowSeconds: 60, max: 60 },
  musicSearch: { windowSeconds: 60, max: 20 },
  /** Catalog-upload name lookup ("what is this file actually?") — one outbound
   * fetch per call, sized for bulk add of a whole album. Staff-only. */
  musicIdentify: { windowSeconds: 60, max: 60 },
  /** Batch lookup of up to 20 ids. */
  musicLookup: { windowSeconds: 60, max: 30 },
  /** Resolve a (provider, trackId) to a stream URL the browser fetches itself. */
  musicResolve: { windowSeconds: 60, max: 30 },
  /** Save / unsave toggle. */
  musicSavedOp: { windowSeconds: 60, max: 60 },
  /** Record a play or list history. */
  musicHistory: { windowSeconds: 60, max: 30 },
  /** Admin catalog mutations: song create/delete, playlist create/edit/delete. */
  musicAdminOp: { windowSeconds: 60, max: 60 },
  /** Personal & collaborative user playlist mutations. */
  musicUserPlaylistOp: { windowSeconds: 60, max: 60 },
  /** AI playlist generation — an outbound model call per request. */
  musicAiOp: { windowSeconds: 60, max: 6 },
  /** Group voice lounge join/leave/heartbeat and P2P WebRTC signal exchange. */
  voiceRoomOp: { windowSeconds: 60, max: 180 },
  /** Group topics, slowmode/automod settings, and scheduled group events. */
  groupTopicOp: { windowSeconds: 60, max: 45 },
  groupEventOp: { windowSeconds: 60, max: 45 },
  /** 24h ephemeral story creation, deletion, and view/reaction recording. */
  storyOp: { windowSeconds: 60, max: 60 },
  /** Collaborative checklists and shared whiteboard updates. */
  checklistOp: { windowSeconds: 60, max: 90 },
  whiteboardOp: { windowSeconds: 60, max: 180 },
  /** Friend Blend playlist generation. */
  musicBlend: { windowSeconds: 60, max: 20 },
  /** Bracket tournaments and multiplayer party arcade actions. */
  tournamentOp: { windowSeconds: 60, max: 45 },
  partyGameOp: { windowSeconds: 60, max: 120 },
  /** Profile guestbook reactions/notes/doodles, per-group profiles, custom emoji packs, and timed music reactions/lyrics. */
  guestbookOp: { windowSeconds: 60, max: 40 },
  groupProfileOp: { windowSeconds: 60, max: 40 },
  emojiPackOp: { windowSeconds: 60, max: 45 },
  musicCommentOp: { windowSeconds: 60, max: 45 },
  musicLyricsOp: { windowSeconds: 60, max: 30 },
  /**
   * Handing out or taking back a platform role. Low ceiling on purpose: nobody
   * legitimately promotes a dozen people a minute, and this is the one write in
   * the app that makes another account powerful. See `securityOp`, which this
   * fails closed alongside.
   */
  platformGrant: { windowSeconds: 60, max: 8 },
} as const satisfies Record<string, LimitRule>;

export type LimitName = keyof typeof LIMITS;

/**
 * The limits for which the counter is a security control rather than a comfort
 * measure. When the counter is unavailable these refuse the request instead of
 * waving it through. See the FAILURE MODE note above.
 */
export const CREDENTIAL_LIMITS = new Set<LimitName>([
  "signIn",
  "signInIp",
  "signUp",
  "passwordChange",
  "emailChange",
  "securityOp",
  "accountDelete",
  // Recovery is the highest-value target in the app — a reset token is a
  // session — and every one of these is reachable without being signed in.
  // If the counter table cannot be read, refusing is correct: the user retries
  // a minute later, and an attacker does not get an unmetered shot at a token.
  "passwordResetRequest",
  "passwordResetIp",
  "passwordResetConfirm",
  "verificationEmail",
  // A recovery code IS a second factor, so metering it is the control, not a
  // courtesy: it must not be the way around the thing it recovers.
  "twoStepRecover",
  // Granting a platform role is the write that makes another account powerful, so
  // an unreachable counter must not wave it through: the operator retries in a
  // minute, whereas the one unmetered request an attacker gets is a co-owner.
  "platformGrant",
  // External transcription incurs provider costs; do not bypass the cap on DB failure.
  "voiceTranscription",
]);

/** True when a failed counter lookup must block the request. */
export function failsClosed(name: LimitName): boolean {
  return CREDENTIAL_LIMITS.has(name);
}

/**
 * Why the counter could not be read.
 *
 * The distinction is not cosmetic. A credential endpoint that fails closed
 * answers "temporarily unavailable" — and when the real cause is that the
 * deployment has no database, or a database without the tables, that message is
 * a lie the operator will chase for an hour: it sends them looking for a
 * rate-limit outage in a deployment whose actual problem is configuration.
 * Naming the cause is the difference between a five-minute fix and a mystery.
 */
export type CounterFailure = "database_missing" | "schema_missing" | "unreachable";

/** Classify a failed counter query from its message. */
export function classifyCounterFailure(err: unknown): CounterFailure {
  const message = err instanceof Error ? err.message : String(err ?? "");
  // lib/db.ts's stand-in client says exactly this when DATABASE_URL is absent.
  if (/DATABASE_URL is not set/i.test(message) || /MISSING_DB/i.test(message)) return "database_missing";
  // Postgres: `relation "rate_limits" does not exist`. The table the counter
  // needs is part of the schema, so if it is gone the migrations never ran.
  if (/does not exist/i.test(message) && /relation|table/i.test(message)) return "schema_missing";
  if (!process.env.DATABASE_URL && process.env.MATCHAT_DEMO !== "1") return "database_missing";
  return "unreachable";
}

export interface LimitResult {
  allowed: boolean;
  /** Seconds until the window rolls over. 0 when allowed. */
  retryAfterSeconds: number;
  /**
   * Set when the counter itself could not be consulted. Callers on credential
   * endpoints must refuse the request; others may ignore it.
   */
  unavailable?: boolean;
  /** Why it could not be consulted — see CounterFailure. */
  cause?: CounterFailure;
}

/**
 * Count one hit against `name:subject` and report whether it may proceed.
 *
 * The whole decision is one statement:
 *   • no row, or the stored window has expired → start a new window at 1 hit
 *   • otherwise → increment
 * and the returned row tells us the post-increment state. Because the reset is
 * part of the same UPDATE, expiry needs no separate sweep.
 */
export async function consume(
  db: Db,
  name: LimitName,
  subject: string,
  now: number = Date.now()
): Promise<LimitResult> {
  const rule = LIMITS[name];
  const windowMs = rule.windowSeconds * 1000;
  const key = `${name}:${subject}`;

  try {
    const rows = (await db.execute(sql`
      INSERT INTO ${rateLimits} ("key", "window_start", "hits", "updated_at")
      VALUES (${key}, ${now}, 1, now())
      ON CONFLICT ("key") DO UPDATE SET
        "window_start" = CASE
          WHEN ${rateLimits.windowStart} + ${windowMs} <= ${now} THEN ${now}
          ELSE ${rateLimits.windowStart}
        END,
        "hits" = CASE
          WHEN ${rateLimits.windowStart} + ${windowMs} <= ${now} THEN 1
          ELSE ${rateLimits.hits} + 1
        END,
        "updated_at" = now()
      RETURNING "hits", "window_start"
    `)) as unknown as { rows?: Array<{ hits: number; window_start: string | number }> } | Array<{
      hits: number;
      window_start: string | number;
    }>;

    // drizzle returns {rows} on some drivers and a bare array on others.
    const row = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
    if (!row) return { allowed: true, retryAfterSeconds: 0 };

    const hits = Number(row.hits);
    const windowStart = Number(row.window_start);
    if (hits <= rule.max) return { allowed: true, retryAfterSeconds: 0 };

    const retryAfterMs = windowStart + windowMs - now;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
    };
  } catch (err) {
    // See FAILURE MODE at the top of this file: credential endpoints refuse,
    // everything else proceeds.
    const closed = failsClosed(name);
    const cause = classifyCounterFailure(err);
    logger.error("rate-limit counter unavailable", err, {
          code: closed ? "rate_limit_failing_closed" : "rate_limit_failing_open",
          bucket: name,
          cause,
        });
    if (closed) return { allowed: true, retryAfterSeconds: 0, unavailable: true, cause };
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** The standard 429 body/headers used by every limited endpoint. */
export function tooManyRequests(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    {
      error: "Too many requests. Please wait a moment and try again.",
      code: "RATE_LIMIT_EXCEEDED",
    },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }
  );
}

/**
 * Convenience wrapper: returns a ready 429 response when the caller is over the
 * limit, or null when the request should proceed.
 */
export async function enforceLimit(
  db: Db,
  name: LimitName,
  subject: string
): Promise<NextResponse | null> {
  const result = await consume(db, name, subject);
  if (result.unavailable && failsClosed(name)) {
    // The number an operator needs at 3am: how much of the app is currently
    // refusing work because the counter table is unreachable.
    increment(`rate_limit.unavailable:${name}`);
    return limiterUnavailable(result.cause);
  }
  if (result.allowed) return null;
  increment(`rate_limit.denied:${name}`);
  return tooManyRequests(result.retryAfterSeconds);
}

/**
 * 503 used when a fail-closed limit could not consult its counter.
 *
 * The answer is deliberately specific about CONFIGURATION and deliberately vague
 * about INFRASTRUCTURE. A deployment with no DATABASE_URL, or one whose
 * migrations never ran, cannot let anyone in at all, and saying "try again
 * shortly" there describes a five-minute env-var fix as a transient blip — the
 * operator retries, the user retries, and nothing changes. A counter that is
 * merely unreachable, by contrast, stays anonymous: a caller has no business
 * learning our rate-limit store's state, and retrying is the right advice.
 */
export function limiterUnavailable(cause: CounterFailure = "unreachable"): NextResponse {
  const body =
    cause === "database_missing"
      ? {
          message:
            "This deployment has no database configured, so sign-in and sign-up are disabled. Set DATABASE_URL and redeploy.",
          code: "MISSING_DATABASE_URL",
        }
      : cause === "schema_missing"
        ? {
            message:
              "The database is missing its tables, so sign-in and sign-up are disabled. Run `npm run db:push` (or the deploy migrator) against DATABASE_URL and redeploy.",
            code: "MISSING_TABLES",
          }
        : {
            message: "Service temporarily unavailable. Please try again shortly.",
            code: "RATE_LIMIT_UNAVAILABLE",
          };
  return NextResponse.json(
    // `error` mirrors `message`: the admin UI, the e2e scripts and older clients
    // read one or the other, and a body that only one of them understands is how
    // the real cause stayed invisible.
    { message: body.message, error: body.message, code: body.code },
    { status: 503, headers: { "Retry-After": "30" } }
  );
}

/** The client IP as seen through the proxy, or null when it cannot be determined. */
export function clientIp(req: Request): string | null {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]?.trim() || null;
  return req.headers.get("x-real-ip");
}

/** Test hook: clear every counter. */
export async function resetAllLimits(db: Db): Promise<void> {
  await db.delete(rateLimits);
}
