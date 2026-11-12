import type { Db } from "./db";
import { recordChatEvent } from "./events";
import { chatParticipantIds } from "./queries";
import { TYPING_TTL_MS } from "./constants";

/**
 * Server-side realtime fan-out.
 *
 * WHY THIS SHAPE (read before changing it):
 *
 * The obvious Postgres answer to "push me new rows" is LISTEN/NOTIFY. It is not
 * available here. lib/db.ts uses the Neon **HTTP** driver (drizzle-orm/neon-http),
 * which issues one stateless HTTP request per query and holds no session — and
 * LISTEN is a session-level feature. Neon's pooled endpoint (PgBouncer in
 * transaction mode) does not support it either, and a Neon branch that scales to
 * zero drops every listener it had. Switching the whole app to a TCP driver just
 * to get NOTIFY would be a stack change with real cost (connection limits on
 * serverless) for a benefit we can get another way, so we do not.
 *
 * So realtime is two cooperating mechanisms behind one SSE stream:
 *
 *   1. THIS BUS — an in-process EventEmitter-like registry. When a request
 *      handler on *this* server instance writes a message, it publishes here and
 *      every SSE stream held open by the same instance flushes within
 *      milliseconds. This is the fast path, and in a single-instance deployment
 *      (dev, demo, a single container) it is the *only* path needed.
 *
 *   2. A DB EVENT TICK — the SSE route polls durable events, plus a slower
 *      aggregate fingerprint as a fallback. This covers different serverless
 *      instances, which share no memory. Cross-instance delivery depends on the
 *      polling cadence, database and network; it is not an instant guarantee.
 *
 * An event always names the chat. New/updated messages MAY also carry the row
 * itself so the recipient can paint it without waiting for a refetch — the
 * audience is still the chat's participants, resolved at publish time, so this
 * cannot leak a conversation you are not in. Clients still refetch as a
 * backstop; the payload is a latency shortcut, not a second authorization path.
 */

/** The kinds of change a client may need to react to. */
export type RealtimeEventType =
  /** A new message landed in the chat. */
  | "message"
  /** An existing message was edited, deleted, restored, pinned or reacted to. */
  | "message-update"
  /** Chat-level metadata changed (membership, title, read state). */
  | "chat"
  /** Someone started or stopped typing. Stored briefly for cross-instance delivery. */
  | "typing"
  /**
   * A game this chat anchors changed (move, accept, decline, expiry). The frame
   * names the game and carries NOTHING else — the board is read back through
   * GET /api/games/[id], whose membership check is the authorization, so a
   * replayed or overheard frame can only cost a refetch, never a leaked
   * position. Deliberately not a `message-update`: that frame would invalidate
   * the whole transcript on every move, and a move changes no message.
   */
  | "game"
  /** Opt-in listening session changed; clients fetch it through the gated API. */
  | "music";

/** The ephemeral activity a `typing` frame can describe. */
export type ActivityKind = "typing" | "recording";

export type RealtimeEvent = {
  type: RealtimeEventType;
  /**
   * Who the event is about, when that matters (currently only typing).
   *
   * Safe to send: the recipient is already a participant of the chat, so they
   * can see who else is in it. Never used for authorization.
   */
  actorId?: string;
  /** Display name for a typing indicator, so the client need not refetch. */
  actorName?: string | null;
  /** For typing: true = started, false = stopped. */
  active?: boolean;
  /** Whether this is a typing or recording indicator. Defaults to typing. */
  kind?: ActivityKind;
  /** Chat the change belongs to. Clients scope their refetch with it. */
  chatId: string;
  /** For `game` frames: the session that changed. The frame is a pointer, not a payload. */
  gameId?: string;
  /**
   * Position in the durable event stream (lib/events.ts), when the event has one.
   *
   * This is what makes a reconnect resumable instead of guessable: the client
   * remembers the last id it saw, the server replays from there, and a frame that
   * arrives both from the local bus and from the replay is dropped by comparing
   * ids. Absent only for events the database deliberately does not store.
   */
  id?: number;
  /**
   * Users allowed to hear about it — always the chat's participants, resolved
   * by the publisher. A subscriber only ever receives events whose audience
   * contains their own id, so authorization is enforced at fan-out time and
   * again by the endpoints the client subsequently calls.
   */
  audience: string[];
  /** Server clock, milliseconds. Used by the client to drop stale duplicates. */
  at: number;
  /**
   * Optional message snapshot for `message` / `message-update` events.
   *
   * Same shape the REST endpoints already return. Stripped of `audience` on the
   * wire (see formatSseFrame). Never sent to anyone who is not a participant.
   */
  message?: unknown;
};

/** What a stream registers with the bus. */
type Subscriber = {
  userId: string;
  deliver: (event: RealtimeEvent) => void;
};

/**
 * Subscribers live on globalThis, not in a module-level `const`.
 *
 * Next.js dev (and route-level module isolation) can evaluate a module more than
 * once; two copies of this file would mean a publisher writing into a registry
 * no stream is reading from. Pinning the set to the global object makes the bus
 * a genuine process singleton.
 */
const REGISTRY_KEY = "__MATCHAT_REALTIME__";

function registry(): Set<Subscriber> {
  const g = globalThis as Record<string, unknown>;
  let set = g[REGISTRY_KEY] as Set<Subscriber> | undefined;
  if (!set) {
    set = new Set<Subscriber>();
    g[REGISTRY_KEY] = set;
  }
  return set;
}

/**
 * Attach a listener for one user. Returns the unsubscribe function, which the
 * stream MUST call when the connection closes — a leaked subscriber keeps the
 * closure (and its response controller) alive forever.
 */
export function subscribe(userId: string, deliver: (event: RealtimeEvent) => void): () => void {
  const sub: Subscriber = { userId, deliver };
  const set = registry();
  set.add(sub);
  return () => {
    set.delete(sub);
  };
}

/**
 * Fan an event out to the local subscribers in its audience.
 *
 * Deliberately synchronous and failure-tolerant: publishing happens on the tail
 * of a user-facing request (sending a message), so a broken stream must never
 * turn a successful send into a 500. A subscriber that throws is skipped.
 */
export function publish(event: RealtimeEvent): void {
  const audience = new Set(event.audience);
  for (const sub of registry()) {
    if (!audience.has(sub.userId)) continue;
    try {
      sub.deliver(event);
    } catch {
      // A dead stream is the stream's problem; its own close handler cleans up.
    }
  }
}

/** Number of live local subscribers. Exposed for tests and diagnostics. */
export function subscriberCount(): number {
  return registry().size;
}

/**
 * Serialise an event as an SSE frame.
 *
 * `audience` is stripped: the client has no use for the recipient list, and
 * sending it would disclose chat membership over the wire.
 */
export function formatSseFrame(event: RealtimeEvent, options: { transient?: boolean } = {}): string {
  const { type, chatId, at, actorId, actorName, active, kind, message, id, gameId } = event;
  const data: Record<string, unknown> = { type, chatId, at };
  // An immediate local-bus hint must not advance the durable replay cursor.
  // EventSource retains the previous lastEventId on frames without an id, so
  // explicitly identify hints to prevent the client from deduplicating them
  // against that inherited id.
  if (options.transient) data.transient = true;
  if (type === "typing") {
    data.actorId = actorId;
    data.actorName = actorName ?? null;
    data.active = active === true;
    data.kind = kind ?? "typing";
  }
  if (type === "game" && gameId) {
    data.gameId = gameId;
  }
  if (message && (type === "message" || type === "message-update")) {
    data.message = message;
  }
  // `id:` first, so EventSource records it and replays `Last-Event-ID` on its
  // own if this connection dies — the resume works in a plain browser with no
  // client-side cursor code at all.
  const idLine = !options.transient && typeof id === "number" && id > 0 ? `id: ${id}\n` : "";
  return `${idLine}event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Resolve a chat's audience and publish an event for it.
 *
 * Takes the `db` handle first, matching the convention in lib/queries.ts (so the
 * PGlite-backed verify harness can drive it too). Never throws: realtime is an
 * enhancement, and a fan-out failure must not fail the write that triggered it.
 */
export async function notifyChat(
  db: Db,
  chatId: string,
  type: RealtimeEventType,
  extra?: { message?: unknown; gameId?: string }
): Promise<void> {
  // Order matters. Record first, then publish: an event that reached the bus but
  // was never written would be a delivery no replay can reproduce, so a client
  // that missed it by 20ms could never learn it existed. The opposite order (a
  // row nobody was told about) is harmless — the next poll or reconnect finds it.
  const payload: Record<string, unknown> = {};
  if (extra?.message !== undefined) payload.message = extra.message;
  if (extra?.gameId !== undefined) payload.gameId = extra.gameId;
  const id = await recordChatEvent(db, { chatId, type, payload });
  try {
    const audience = await chatParticipantIds(db, chatId);
    if (audience.length === 0) return;
    publish({
      type,
      chatId,
      audience,
      at: Date.now(),
      message: extra?.message,
      gameId: extra?.gameId,
      id: id ?? undefined,
    });
  } catch {
    // Swallowed on purpose — a fan-out failure must not fail the write that
    // triggered it, and the durable row is already in place for the poll path.
  }
}

/**
 * Broadcast a typing signal to the other people in a chat.
 *
 * Ephemeral by design: nothing is written to the database. A keystroke-rate DB
 * write per user per chat would be the single busiest query in the app, and the
 * information is worthless a few seconds later. It rides the in-process bus
 * only.
 *
 * CONSEQUENCE, stated plainly: on a multi-instance serverless deployment a
 * typing signal only reaches clients whose SSE stream happens to be held by the
 * same instance as the typist's request. Typing degrades to "sometimes not
 * shown" there, which is an acceptable failure for a cosmetic hint and far
 * cheaper than the alternatives (a DB write per keystroke, or a Redis/Pusher
 * dependency this project does not have).
 */
export async function notifyTyping(
  db: Db,
  chatId: string,
  actor: { id: string; name: string | null },
  active: boolean,
  kind: ActivityKind = "typing"
): Promise<void> {
  try {
    const audience = (await chatParticipantIds(db, chatId)).filter((id) => id !== actor.id);
    if (audience.length === 0) return;
    // Cross-instance delivery. `typing` is the one event type that is a rate
    // problem rather than a correctness problem — a keystroke-rate write per user
    // per chat is the busiest query in the app for no benefit — so a durable
    // typing row is written at most once per DURABLE_TYPING_WRITE_MS per person,
    // which is still far finer than the TYPING_TTL_MS the client expires on.
    if (mayWriteTypingRow(chatId, actor.id, active)) {
      await recordChatEvent(db, {
        chatId,
        type: "typing",
        payload: { actorId: actor.id, actorName: actor.name, active, kind },
      });
    }
    rememberTyping({
      chatId,
      actorId: actor.id,
      actorName: actor.name,
      kind,
      audience,
      active,
    });
    publish({
      type: "typing",
      chatId,
      audience,
      at: Date.now(),
      actorId: actor.id,
      actorName: actor.name,
      active,
      kind,
    });
  } catch {
    // A cosmetic hint must never break the request that triggered it.
  }
}

/**
 * In-process typing store.
 *
 * Same singleton trick as the SSE bus (globalThis, not a module const) so
 * Next.js re-evaluating this file cannot split publishers from readers. Entries
 * expire on TYPING_TTL_MS; nothing is written to Postgres — verify.ts §5i
 * fails the suite if any column name matches `%typing%`.
 */
const TYPING_STORE_KEY = "__MATCHAT_TYPING__";

type StoredTyping = {
  chatId: string;
  actorId: string;
  actorName: string;
  kind: ActivityKind;
  audience: string[];
  expiresAt: number;
};

function typingStore(): Map<string, StoredTyping> {
  const g = globalThis as Record<string, unknown>;
  let map = g[TYPING_STORE_KEY] as Map<string, StoredTyping> | undefined;
  if (!map) {
    map = new Map();
    g[TYPING_STORE_KEY] = map;
  }
  return map;
}

function typingKey(chatId: string, actorId: string) {
  return `${chatId}:${actorId}`;
}

function rememberTyping(entry: {
  chatId: string;
  actorId: string;
  actorName: string | null;
  kind: ActivityKind;
  audience: string[];
  active: boolean;
}) {
  const store = typingStore();
  const key = typingKey(entry.chatId, entry.actorId);
  if (!entry.active) {
    store.delete(key);
    return;
  }
  store.set(key, {
    chatId: entry.chatId,
    actorId: entry.actorId,
    actorName: entry.actorName || "Someone",
    kind: entry.kind,
    audience: entry.audience,
    expiresAt: Date.now() + TYPING_TTL_MS,
  });
}

/**
 * Server-side throttle for durable typing rows.
 *
 * Starts a burst immediately (the first keystroke is the one that matters), keeps
 * writing while a burst continues, and always writes the trailing `active:false`
 * so a stopped indicator clears on every instance instead of timing out.
 */
const DURABLE_TYPING_WRITE_MS = 1200;
const TYPING_WRITE_LEDGER_KEY = "__MATCHAT_TYPING_WRITE_LEDGER__";

function typingWriteLedger(): Map<string, number> {
  const g = globalThis as Record<string, unknown>;
  let map = g[TYPING_WRITE_LEDGER_KEY] as Map<string, number> | undefined;
  if (!map) {
    map = new Map();
    g[TYPING_WRITE_LEDGER_KEY] = map;
  }
  return map;
}

function mayWriteTypingRow(chatId: string, actorId: string, active: boolean): boolean {
  const key = `${chatId}:${actorId}`;
  const ledger = typingWriteLedger();
  const last = ledger.get(key) ?? 0;
  const now = Date.now();
  if (!active) {
    // The stop signal is worth an immediate write, and clears the ledger so the
    // next burst starts fresh.
    ledger.delete(key);
    return true;
  }
  if (now - last < DURABLE_TYPING_WRITE_MS) return false;
  ledger.set(key, now);
  // Bound the map: an entry per (chat, person) seen since the process started is
  // a slow leak on a busy instance.
  if (ledger.size > 5000) {
    for (const [k, at] of ledger) if (now - at > 60_000) ledger.delete(k);
  }
  return true;
}

export type TypingAudiencePerson = {
  id: string;
  name: string;
  kind: ActivityKind;
};

/**
 * Who is currently typing in chats the caller belongs to.
 *
 * Authorization is the stored audience list (the other participants at publish
 * time). The typist themselves is never in that list, so they cannot read
 * their own indicator back.
 */
export function listTypingForUser(userId: string): Record<string, TypingAudiencePerson[]> {
  const now = Date.now();
  const out: Record<string, TypingAudiencePerson[]> = {};
  const store = typingStore();
  for (const [key, entry] of store) {
    if (entry.expiresAt <= now) {
      store.delete(key);
      continue;
    }
    if (!entry.audience.includes(userId)) continue;
    (out[entry.chatId] ??= []).push({
      id: entry.actorId,
      name: entry.actorName,
      kind: entry.kind,
    });
  }
  return out;
}
