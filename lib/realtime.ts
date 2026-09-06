import type { Db } from "./db";
import { chatParticipantIds } from "./queries";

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
 *   2. A DB ACTIVITY TICK — the SSE route also polls a single cheap aggregate
 *      query on an interval. That covers the case the bus cannot: sender and
 *      recipient being served by two different serverless instances, which share
 *      no memory. It is strictly a safety net, so it may run far slower than the
 *      old client poll and still feel instant, because the bus normally wins.
 *
 * Nothing here is a source of truth. An event carries only "something changed in
 * chat X" — never message content. Clients react by refetching through the
 * existing authorized endpoints, so SSE can never become a way to read a chat
 * you are not a participant of. Payloads stay tiny and leak nothing if a stream
 * is somehow held by the wrong user.
 */

/** The kinds of change a client may need to react to. */
export type RealtimeEventType =
  /** A new message landed in the chat. */
  | "message"
  /** An existing message was edited, deleted, restored, pinned or reacted to. */
  | "message-update"
  /** Chat-level metadata changed (membership, title, read state). */
  | "chat"
  /** Someone started or stopped typing. Ephemeral — never stored. */
  | "typing";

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
  /**
   * Users allowed to hear about it — always the chat's participants, resolved
   * by the publisher. A subscriber only ever receives events whose audience
   * contains their own id, so authorization is enforced at fan-out time and
   * again by the endpoints the client subsequently calls.
   */
  audience: string[];
  /** Server clock, milliseconds. Used by the client to drop stale duplicates. */
  at: number;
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
export function formatSseFrame(event: RealtimeEvent): string {
  const { type, chatId, at, actorId, actorName, active, kind } = event;
  const data: Record<string, unknown> = { type, chatId, at };
  if (type === "typing") {
    data.actorId = actorId;
    data.actorName = actorName ?? null;
    data.active = active === true;
    data.kind = kind ?? "typing";
  }
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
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
  type: RealtimeEventType
): Promise<void> {
  try {
    const audience = await chatParticipantIds(db, chatId);
    if (audience.length === 0) return;
    publish({ type, chatId, audience, at: Date.now() });
  } catch {
    // Swallowed on purpose — see above.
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
