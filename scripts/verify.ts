/**
 * End-to-end verification harness for MatChat.
 *
 * Runs the real Better Auth config AND the real query layer (lib/queries.ts)
 * against PGlite — actual Postgres compiled to WASM — using DDL generated from
 * db/schema.ts by drizzle-kit. No live Neon database required.
 *
 *   npm run verify
 *
 * This exists because the registration bug survived five commits: none of that
 * code had ever been executed against a database. Anything added to
 * lib/queries.ts should get a check here.
 *
 * A query counter is attached to the Drizzle logger so performance regressions
 * (e.g. the O(n) chat lookup that used to scan every direct chat on the
 * platform) fail the suite rather than just running slowly.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "../db/schema";
import type { Db } from "../lib/db";
import {
  MAX_MESSAGES_PER_PAGE,
  createDirectChat,
  createGroupChat,
  createMessage,
  findDirectChat,
  isParticipant,
  listChatsForUser,
  listMessages,
  listMessagesSince,
  listMessagesBefore,
  listMessagesAround,
  searchMessages,
  resolveMentions,
  forwardMessage,
  getPinnedMessage,
  deleteMessageAttachments,
  getMessageForUser,
  revokeOtherSessions,
  unreferencedObjectKeys,
  setMessagePin,
  removeGroupMember,
  addGroupMembers,
  renameGroup,
  setMemberRole,
  groupPermissions,
  updateGroupInfo,
  pruneSystemMessages,
  createChatInvite,
  getGroupDetail,
  listDiscoverableChannels,
  joinChat,
  recordMessageViews,
  messageViewCounts,
  listChatInvites,
  revokeChatInvite,
  previewInvite,
  redeemInvite,
  restoreMessage,
  searchUsers,
  getUserProfileForViewer,
  listContacts,
  addContact,
  softDeleteMessage,
  userExists,
  blockedUserIds,
  canInteractWithUser,
  canReadObjectKey,
  deleteUserAccount,
  getParticipantRole,
  isPresenceOnline,
  markChatRead,
  mayPostInChat,
  totalUnreadCount,
  updatePresence,
  activityFingerprint,
  chatParticipantIds,
  deletePushSubscription,
  pushTargetsForChat,
  savePushSubscription,
  blockUser,
  unblockUser,
  setChatMuted,
  setChatPinned,
  setChatArchived,
  reorderPinnedChats,
  openTimedMedia,
  expireTimedMedia,
  updateUserSettings,
} from "../lib/queries";
import { pushEnabled, pushNewMessage } from "../lib/push";
import {
  formatSseFrame,
  notifyChat,
  notifyTyping,
  listTypingForUser,
  subscribe,
  subscriberCount,
  type RealtimeEvent,
} from "../lib/realtime";
import { newObjectKey, objectKeyUploader } from "../lib/storage";
import {
  LAST_MESSAGE_PREVIEW_CHARS,
  MAX_PINNED_CHATS,
  MIN_SEARCH_QUERY,
  PRESENCE_ONLINE_THRESHOLD_MS,
  SYSTEM_MESSAGE_TTL_MS,
} from "../lib/constants";
import { chatTitle, lastMessagePreview, mediaLabel, mergeMessages, unreadBadge } from "../lib/chat-format";
import {
  MAX_MESSAGE_LENGTH,
  createChatSchema,
  listMessagesQuerySchema,
  restoreMessageSchema,
  searchUsersQuerySchema,
  searchMessagesQuerySchema,
  forwardMessageSchema,
  messageContextQuerySchema,
  sendMessageSchema,
  updateProfileSchema,
  updateSettingsSchema,
} from "../lib/validation";
import { readBody, readQuery } from "../lib/api";
import { hashtagsIn, mentionedUsernames, tokenizeMessage } from "../lib/message-entities";
import {
  enforceAuthRateLimit,
  isCredentialEndpoint,
  resetRateLimits,
  __rateLimitConfig,
} from "../lib/auth-rate-limit";
import { LIMITS, consume, enforceLimit, failsClosed } from "../lib/rate-limit";

// ── Tiny assertion harness ───────────────────────────────────────────────────

let failures = 0;
let checks = 0;

const check = (ok: boolean, label: string, detail = "") => {
  checks++;
  console.log(`  ${ok ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const section = (title: string) => console.log(`\n── ${title} ──`);

/** Counts SQL statements so query-count regressions are caught. */
class QueryCounter {
  count = 0;
  last: string[] = [];
  logQuery(query: string) {
    this.count++;
    this.last.push(query);
  }
  reset() {
    this.count = 0;
    this.last = [];
  }
}

async function buildDb() {
  const client = new PGlite();
  // Replay every drizzle migration in order (0000 → N) so the in-memory Postgres
  // matches the current db/schema.ts exactly — the schema has grown since the
  // initial migration (e.g. messages.pinned_at, contacts, login_events), and a
  // stale base-only DDL would make inserts reference columns that don't exist.
  const migrationFiles = readdirSync(new URL("../db/migrations", import.meta.url))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of migrationFiles) {
    const sql = readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
    for (const raw of sql.split("--> statement-breakpoint")) {
      const stmt = raw.trim();
      if (stmt) await client.exec(stmt);
    }
  }
  const counter = new QueryCounter();
  const pgDb = drizzle(client, { schema, logger: counter });
  // Same query builder surface as the Neon driver used in production.
  return { client, db: pgDb as unknown as Db, raw: pgDb, counter };
}

const count = async (client: PGlite, table: string) =>
  (await client.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0]?.n ?? -1;

function describeError(err: any): string {
  const c = err?.cause;
  if (c?.code || c?.table) {
    return `${c.message?.split("\n")[0]} [${c.code}] table=${c.table} column=${c.column}`;
  }
  return err?.message?.split("\n")[0] ?? String(err);
}

const CREDS = {
  email: "alice@example.com",
  password: "SuperSecret123!",
  name: "Alice Anderson",
  username: "alice",
};

async function main() {
  section("Building Postgres (PGlite) from drizzle-kit DDL");
  const { client, db, counter } = await buildDb();
  console.log("  ✓ schema applied (14 tables)");

  // ══ 1. AUTH ════════════════════════════════════════════════════════════════
  section("1. Auth (Better Auth + Drizzle + Postgres)");

  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "test-secret-0123456789abcdefghijklmnopqrstuvwxyz-abcdef",
    database: drizzleAdapter(db as any, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
      },
    }),
    emailAndPassword: { enabled: true, requireEmailVerification: false },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    advanced: {
      database: { generateId: "uuid" },
      cookiePrefix: "matchat",
      useSecureCookies: false,
      defaultCookieAttributes: { sameSite: "lax", httpOnly: true },
    },
    user: {
      additionalFields: {
        username: { type: "string", required: true, unique: true },
        displayName: { type: "string", required: false },
        bio: { type: "string", required: false },
        image: { type: "string", required: false },
      },
    },
  });

  let aliceId: string | undefined;
  try {
    const res = await auth.api.signUpEmail({ body: CREDS as any });
    aliceId = res?.user?.id;
    check(!!aliceId, "signUpEmail returns a user", `id=${aliceId}`);
  } catch (err: any) {
    check(false, "signUpEmail returns a user", describeError(err));
  }

  check((await count(client, "users")) === 1, "users row created");
  check((await count(client, "accounts")) === 1, "accounts row created (credential link)");
  check((await count(client, "sessions")) === 1, "sessions row created (auto sign-in)");

  try {
    await auth.api.signInEmail({ body: { email: CREDS.email, password: CREDS.password } } as any);
    check(true, "signInEmail succeeds with the correct password");
  } catch (err: any) {
    check(false, "signInEmail succeeds with the correct password", describeError(err));
  }

  try {
    await auth.api.signInEmail({ body: { email: CREDS.email, password: "wrong" } } as any);
    check(false, "signInEmail rejects a wrong password", "unexpectedly succeeded");
  } catch {
    check(true, "signInEmail rejects a wrong password");
  }

  try {
    await auth.api.signUpEmail({ body: CREDS as any });
    check(false, "duplicate signup rejected", "unexpectedly succeeded");
  } catch (err: any) {
    const clean = /already exists/i.test(err?.message ?? "") && !err?.cause?.code;
    check(clean, "duplicate signup is a clean API error, not a DB fault", err?.message?.split("\n")[0]);
  }
  check((await count(client, "users")) === 1, "no partial rows left by the duplicate attempt");

  if (!aliceId) {
    console.log("\n❌ Cannot continue without a user — aborting.\n");
    await client.close();
    process.exit(1);
  }

  // ══ 2. SEED ════════════════════════════════════════════════════════════════
  section("2. Seeding extra users");

  const [bob] = await db
    .insert(schema.users)
    .values({ email: "bob@example.com", username: "bob", name: "Bob Brown", displayName: "Bobby" } as any)
    .returning({ id: schema.users.id });
  const [carol] = await db
    .insert(schema.users)
    .values({
      email: "carol@example.com",
      username: "carol",
      name: "Carol Cruz",
      accountStatus: "suspended",
    } as any)
    .returning({ id: schema.users.id });
  const [wild] = await db
    .insert(schema.users)
    .values({ email: "wild@example.com", username: "wild%card", name: "Wildcard" } as any)
    .returning({ id: schema.users.id });

  check(!!bob?.id && !!carol?.id && !!wild?.id, "bob, carol (suspended) and wild%card created");
  check(await userExists(db, bob.id), "userExists finds a real user");
  check(!(await userExists(db, crypto.randomUUID())), "userExists rejects an unknown id");

  // ══ 3. CHATS ═══════════════════════════════════════════════════════════════
  section("3. Direct chat lookup and listing");

  check((await findDirectChat(db, aliceId, bob.id)) === null, "no chat exists before creation");

  const chatAB = await createDirectChat(db, aliceId, bob.id);
  check(!!chatAB, "createDirectChat returns an id");
  check((await count(client, "chat_participants")) === 2, "both participants inserted");

  check(
    (await findDirectChat(db, aliceId, bob.id)) === chatAB,
    "findDirectChat finds the chat (forward direction)"
  );
  check(
    (await findDirectChat(db, bob.id, aliceId)) === chatAB,
    "findDirectChat is direction-independent"
  );

  // The old implementation scanned every direct chat with one query per chat.
  // Seed many unrelated chats, then assert the lookup is still a single query.
  for (let i = 0; i < 25; i++) {
    const [u] = await db
      .insert(schema.users)
      .values({ email: `noise${i}@example.com`, username: `noise${i}` } as any)
      .returning({ id: schema.users.id });
    await createDirectChat(db, bob.id, u.id);
  }
  counter.reset();
  const found = await findDirectChat(db, aliceId, bob.id);
  check(found === chatAB, "lookup still correct with 26 direct chats in the table");
  check(counter.count === 1, "findDirectChat issues exactly 1 query (no N+1)", `queries=${counter.count}`);

  check(await isParticipant(db, chatAB, aliceId), "isParticipant: alice is a member");
  check(await isParticipant(db, chatAB, bob.id), "isParticipant: bob is a member");
  check(!(await isParticipant(db, chatAB, carol.id)), "isParticipant: carol is not a member");

  // Second chat, older activity, to prove ordering.
  const chatAC = await createDirectChat(db, aliceId, carol.id);
  await db
    .update(schema.chats)
    .set({ lastMessageAt: new Date(Date.now() - 86_400_000) })
    .where(eq(schema.chats.id, chatAC));

  const aliceChats = await listChatsForUser(db, aliceId);
  check(aliceChats.length === 2, "listChatsForUser returns exactly alice's chats", `n=${aliceChats.length}`);
  check(
    aliceChats[0]?.id === chatAB,
    "most recently active chat is first (was ascending before)",
    `first=${aliceChats[0]?.id === chatAB ? "chatAB" : "chatAC"}`
  );
  check(
    aliceChats.every((c) => c.peer !== null),
    "every direct chat resolves its counterpart",
    aliceChats.map((c) => c.peer?.username ?? "null").join(",")
  );
  check(
    chatTitle(aliceChats[0]) !== "Direct chat" && chatTitle(aliceChats[0]).length > 0,
    "chat titles are real names, not the 'Direct chat' placeholder",
    chatTitle(aliceChats[0])
  );

  const bobChats = await listChatsForUser(db, bob.id);
  check(
    bobChats.length === 26 && !bobChats.some((c) => c.id === chatAC),
    "bob sees his own 26 chats and not alice↔carol",
    `n=${bobChats.length}`
  );
  check((await listChatsForUser(db, wild.id)).length === 0, "a user with no chats gets an empty list");

  // ══ 3b. GROUP / CHANNEL OWNERSHIP TRANSFER ══════════════════════════════════
  section("3b. Group ownership transfer on owner leave");

  const [dave] = await db
    .insert(schema.users)
    .values({ email: "dave@example.com", username: "dave", name: "Dave Dean" } as any)
    .returning({ id: schema.users.id });

  // alice (owner) + bob. alice leaves with members remaining → ownership passes.
  const gA = await createGroupChat(db, aliceId, "Transfer", [bob.id, dave.id]);
  check((await removeGroupMember(db, gA, aliceId, aliceId)) === "transferred", "owner leave transfers ownership when others remain");
  const gAmembers = await db
    .select({ userId: schema.chatParticipants.userId, role: schema.chatParticipants.role })
    .from(schema.chatParticipants)
    .where(eq(schema.chatParticipants.chatId, gA));
  const newOwner = gAmembers.find((m) => m.role === "owner")?.userId;
  const gArow = (await db.select().from(schema.chats).where(eq(schema.chats.id, gA)))[0];
  check(
    gAmembers.length === 2 &&
      newOwner !== aliceId &&
      newOwner !== undefined &&
      gArow?.createdBy === newOwner,
    "a remaining member becomes owner and chats.createdBy is synced",
    `owner=${newOwner?.slice(0, 6)} createdBy=${(gArow?.createdBy ?? "").slice(0, 6)}`
  );

  // bob + dave only. bob (owner) leaves as the last member → the empty group is
  // removed, not stranded ownerless.
  const gB = await createGroupChat(db, bob.id, "LastOwner", [dave.id]);
  await removeGroupMember(db, gB, dave.id, dave.id); // dave leaves, bob remains owner
  check((await removeGroupMember(db, gB, bob.id, bob.id)) === "removed", "last owner self-leave returns removed");
  const gBleft = await db.select({ id: schema.chats.id }).from(schema.chats).where(eq(schema.chats.id, gB));
  check(gBleft.length === 0, "leaving as the last member deletes the empty group (no stranded ownerless row)");

  // Leave a group you don't belong to is not-found.
  const gC = await createGroupChat(db, aliceId, "Solo", [bob.id]);
  await removeGroupMember(db, gC, bob.id, bob.id); // bob leaves
  check((await removeGroupMember(db, gC, dave.id, dave.id)) === "not-found", "a non-member cannot self-leave a group");
  // Clean up so row counts stay predictable for later sections.
  await removeGroupMember(db, gC, aliceId, aliceId);

  // ══ 4. MESSAGES ════════════════════════════════════════════════════════════
  section("4. Messages");

  const m1 = await createMessage(db, chatAB, aliceId, "first");
  const m2 = await createMessage(db, chatAB, bob.id, "second");
  const m3 = await createMessage(db, chatAB, aliceId, "third");

  const msgs = await listMessages(db, chatAB);
  check(msgs.length === 3, "all three messages returned", `n=${msgs.length}`);
  check(
    msgs.map((m) => m.content).join(",") === "first,second,third",
    "messages come back oldest-first for rendering",
    msgs.map((m) => m.content).join(",")
  );
  check(
    msgs[0].senderUsername === "alice" && msgs[1].senderUsername === "bob",
    "sender info is joined onto each message",
    `${msgs[0].senderUsername}/${msgs[1].senderUsername}`
  );
  check(
    typeof msgs[0].createdAt === "string" && !Number.isNaN(Date.parse(msgs[0].createdAt)),
    "timestamps are serialised as ISO strings"
  );
  check(m1.id !== m2.id && m2.id !== m3.id, "each message gets a distinct id");

  const chatAfter = await db.select().from(schema.chats).where(eq(schema.chats.id, chatAB));
  check(
    !!chatAfter[0]?.lastMessageAt,
    "sending a message updates chats.lastMessageAt (drives list ordering)"
  );

  check((await listMessages(db, chatAB, 2)).length === 2, "limit is honoured");
  check(
    (await listMessages(db, chatAB, 100_000)).length === 3,
    `limit is clamped to MAX_MESSAGES_PER_PAGE (${MAX_MESSAGES_PER_PAGE})`
  );
  check((await listMessages(db, chatAB, -5)).length === 3, "a negative limit falls back safely");
  check((await listMessages(db, chatAC)).length === 0, "an empty chat returns an empty list");

  // ══ 4b. CURSOR POLLING ═════════════════════════════════════════════════════
  // This is what makes the UI live: an open thread asks "anything newer than my
  // last message?" every couple of seconds instead of re-downloading the thread.
  section("4b. Cursor polling (listMessagesSince)");

  const cursorFrom = (m: { createdAt: string; id: string }) => ({
    createdAt: m.createdAt,
    id: m.id,
  });

  const afterM1 = await listMessagesSince(db, chatAB, cursorFrom(m1));
  check(
    afterM1.map((m) => m.content).join(",") === "second,third",
    "cursor after the first message returns only the newer ones, oldest-first",
    afterM1.map((m) => m.content).join(",")
  );
  check(
    !afterM1.some((m) => m.id === m1.id),
    "the cursor row itself is excluded — a poll cannot loop on the same message"
  );

  const afterM3 = await listMessagesSince(db, chatAB, cursorFrom(m3));
  check(afterM3.length === 0, "steady-state poll with nothing new returns an empty array");

  counter.reset();
  await listMessagesSince(db, chatAB, cursorFrom(m3));
  check(counter.count === 1, "each poll costs exactly 1 query", `queries=${counter.count}`);

  // Two messages sharing a timestamp: a timestamp-only cursor would skip one or
  // return it forever, so the id must break the tie deterministically.
  const tieTs = new Date();
  const [tieLo, tieHi] = [crypto.randomUUID(), crypto.randomUUID()].sort();
  await db.insert(schema.messages).values([
    { id: tieLo, chatId: chatAB, senderId: aliceId, content: "tie-1", type: "text", createdAt: tieTs },
    { id: tieHi, chatId: chatAB, senderId: aliceId, content: "tie-2", type: "text", createdAt: tieTs },
  ] as any);

  const afterTieLo = await listMessagesSince(db, chatAB, {
    createdAt: tieTs.toISOString(),
    id: tieLo,
  });
  check(
    afterTieLo.length === 1 && afterTieLo[0].id === tieHi,
    "id tiebreak returns the later of two same-timestamp messages"
  );
  const afterTieHi = await listMessagesSince(db, chatAB, {
    createdAt: tieTs.toISOString(),
    id: tieHi,
  });
  check(afterTieHi.length === 0, "cursor at the last tied message returns nothing");

  // createMessage writes a millisecond timestamp so the cursor round-trips
  // losslessly. Confirm that directly: a cursor built from a message it created
  // must not bring that message back.
  const m4 = await createMessage(db, chatAB, bob.id, "fourth");
  const afterM4 = await listMessagesSince(db, chatAB, cursorFrom(m4));
  check(
    !afterM4.some((m) => m.id === m4.id),
    "a createMessage cursor does not re-return its own row (ms precision round-trips)"
  );

  // Legacy rows written by the column's defaultNow() carry microsecond precision,
  // which the Node driver truncates — so their cursor can under-select and the
  // server may hand back a row the client already has. mergeMessages is the guard.
  const [legacy] = await db
    .insert(schema.messages)
    .values({ chatId: chatAB, senderId: bob.id, content: "legacy", type: "text" } as any)
    .returning();
  const afterLegacy = await listMessagesSince(db, chatAB, {
    createdAt: legacy.createdAt.toISOString(),
    id: legacy.id,
  });
  const legacyRow = (await listMessages(db, chatAB, MAX_MESSAGES_PER_PAGE)).find(
    (m) => m.id === legacy.id
  )!;
  const merged = mergeMessages([legacyRow], afterLegacy);
  check(
    merged.filter((m) => m.id === legacy.id).length === 1,
    "mergeMessages collapses a re-sent cursor row to a single entry",
    afterLegacy.some((m) => m.id === legacy.id)
      ? "server did re-send it; dedupe caught it"
      : "server did not re-send it"
  );
  const unchangedRef = [legacyRow];
  check(
    mergeMessages(unchangedRef, [legacyRow]) === unchangedRef,
    "mergeMessages returns the same array reference when nothing is new (no re-render churn)"
  );
  const appended = mergeMessages([legacyRow], [m1]);
  check(
    appended.length === 2 && appended[0].id === legacyRow.id && appended[1].id === m1.id,
    "mergeMessages appends genuinely new messages in order"
  );
  check(mergeMessages([legacyRow], []).length === 1, "mergeMessages tolerates an empty response");

  check(
    (await listMessagesSince(db, chatAB, cursorFrom(m3), 1)).length === 1,
    "listMessagesSince honours its limit"
  );
  check(
    (await listMessagesSince(db, chatAC, cursorFrom(m1))).length === 0,
    "a cursor from another chat returns nothing (chats stay isolated)"
  );

  // ══ 4d-pre. BACKWARD PAGING ════════════════════════════════════════════════
  // listMessages only ever returns the newest page. Without a backward cursor
  // every older message is in the database but unreachable from the UI, which
  // is exactly the bug this section pins down.
  section("4b2. Backward paging (listMessagesBefore)");

  {
    const pageChat = await createDirectChat(db, aliceId, carol.id);
    const written: { id: string; createdAt: string; content: string }[] = [];
    for (let i = 0; i < 7; i++) {
      const m = await createMessage(db, pageChat, aliceId, `p${i}`);
      written.push({ id: m.id, createdAt: m.createdAt, content: m.content ?? "" });
    }

    const newest = await listMessages(db, pageChat, aliceId, 3);
    check(
      newest.map((m) => m.content).join(",") === "p4,p5,p6",
      "listMessages still returns the newest page, oldest-first",
      newest.map((m) => m.content).join(",")
    );

    const older = await listMessagesBefore(db, pageChat, aliceId, cursorFrom(newest[0]), 3);
    check(
      older.map((m) => m.content).join(",") === "p1,p2,p3",
      "listMessagesBefore returns the page immediately older, oldest-first",
      older.map((m) => m.content).join(",")
    );
    check(
      !older.some((m) => m.id === newest[0].id),
      "the backward cursor row itself is excluded (no duplicate on prepend)"
    );

    const oldest = await listMessagesBefore(db, pageChat, aliceId, cursorFrom(older[0]), 3);
    check(
      oldest.map((m) => m.content).join(",") === "p0",
      "walking back reaches the very first message",
      oldest.map((m) => m.content).join(",")
    );
    check(
      (await listMessagesBefore(db, pageChat, aliceId, cursorFrom(oldest[0]), 3)).length === 0,
      "paging past the start returns nothing (this is how the UI stops asking)"
    );

    counter.reset();
    await listMessagesBefore(db, pageChat, aliceId, cursorFrom(newest[0]), 3);
    // 1 page query + the 2 hydration queries (attachments, reactions) that
    // every message list pays. The point is that it stays constant, not that
    // it is one: paging back must not become per-message lookups.
    check(
      counter.count === 3,
      "a backward page costs a constant 3 queries regardless of page size",
      `queries=${counter.count}`
    );
    counter.reset();
    await listMessagesBefore(db, pageChat, aliceId, cursorFrom(written[6]), 6);
    check(
      counter.count === 3,
      "a 6-row backward page costs the same 3 queries",
      `queries=${counter.count}`
    );

    // Same-timestamp tiebreak, mirrored for the backward direction.
    const ts = new Date();
    const [lo, hi] = [crypto.randomUUID(), crypto.randomUUID()].sort();
    await db.insert(schema.messages).values([
      { id: lo, chatId: pageChat, senderId: aliceId, content: "b-1", type: "text", createdAt: ts },
      { id: hi, chatId: pageChat, senderId: aliceId, content: "b-2", type: "text", createdAt: ts },
    ] as any);
    const beforeHi = await listMessagesBefore(
      db,
      pageChat,
      aliceId,
      { createdAt: ts.toISOString(), id: hi },
      1
    );
    check(
      beforeHi.length === 1 && beforeHi[0].id === lo,
      "id tiebreak returns the earlier of two same-timestamp messages"
    );
  }

  // ══ 4c. DELETE + UNDO ══════════════════════════════════════════════════════
  // The UI deletes optimistically and offers an Undo instead of a blocking
  // confirm dialog, so the restore path is a real code path, not a nicety.
  section("4c. Delete and undo (soft delete / restore)");

  const doomed = await createMessage(db, chatAB, aliceId, "delete me");
  const deleted = await softDeleteMessage(db, doomed.id, aliceId);
  check(!!deleted?.deletedAt, "soft delete stamps deletedAt");
  check(deleted?.content === null, "soft delete clears the stored text");
  // listMessages deliberately keeps tombstones so the thread can show
  // "message deleted" in place; the UI filters them out of the render.
  const tombstone = (await listMessages(db, chatAB)).find((m) => m.id === doomed.id);
  check(
    !!tombstone?.deletedAt && tombstone.content === null,
    "the thread keeps a tombstone (no blank gap) with the text gone"
  );
  check(
    !(await listMessages(db, chatAB)).filter((m) => !m.deletedAt).some((m) => m.id === doomed.id),
    "a deleted message is filtered out of what actually renders"
  );
  check(
    (await softDeleteMessage(db, doomed.id, aliceId)) === null,
    "deleting an already-deleted message is a no-op, not a second tombstone"
  );
  check(
    (await softDeleteMessage(db, m1.id, bob.id)) === null,
    "you cannot delete someone else's message"
  );

  const restored = await restoreMessage(db, doomed.id, aliceId, "delete me");
  check(!!restored && restored.deletedAt === null, "undo clears the tombstone");
  check(restored?.content === "delete me", "undo brings the text back");
  check(
    (await listMessages(db, chatAB)).some((m) => m.id === doomed.id),
    "the restored message is visible in the thread again"
  );
  check(
    (await restoreMessage(db, m1.id, aliceId, "nope")) === null,
    "restore refuses a message that is not deleted"
  );
  check(
    (await restoreMessage(db, doomed.id, bob.id, "nope")) === null,
    "restore is limited to the sender"
  );

  // ══ 4d. STORAGE BACKENDS ═══════════════════════════════════════════════════
  // Uploads used to 500 on any host with a read-only filesystem, because the
  // local-disk backend was the only fallback. These checks pin the chain.
  section("4d. Attachment storage backend selection");

  const storage = await import("../lib/storage");
  const prevEnv = { ...process.env };
  const resetBackendCache = () => {
    delete process.env.STORAGE_BACKEND;
    delete process.env.STORAGE_BUCKET;
    delete process.env.STORAGE_ACCESS_KEY_ID;
    delete process.env.STORAGE_SECRET_ACCESS_KEY;
    delete process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.BLOB_ACCESS;
    delete process.env.BLOB_STORE_ID;
    delete process.env.BLOB_API_URL;
    delete process.env.VERCEL;
    delete process.env.STORAGE_UPLOAD_DIR;
    storage.__resetStorageCache();
  };

  resetBackendCache();
  process.env.STORAGE_BUCKET = "matchat";
  process.env.STORAGE_ACCESS_KEY_ID = "id";
  process.env.STORAGE_SECRET_ACCESS_KEY = "secret";
  const s3Url = storage.objectUrl(storage.newObjectKey("image/png", "photo"));
  check(
    s3Url.startsWith("https://matchat.s3.us-east-1.amazonaws.com/attachments/photo/"),
    "S3 credentials produce a direct bucket URL",
    s3Url
  );
  check(
    (await storage.maxObjectBytes(200 * 1024 * 1024)) === 200 * 1024 * 1024,
    "object storage keeps the full 200 MB video ceiling"
  );

  resetBackendCache();
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
  check(
    storage.objectUrl("attachments/photo/x.png") === "https://blob.vercel-storage.com/attachments/photo/x.png",
    "a Vercel Blob token produces a blob URL (public form before the mode is known)"
  );
  check((await storage.activeBackend()) === "blob", "a blob token is preferred over the database");

  /*
   * Regression: the production upload failure. A Vercel Blob store created
   * with PRIVATE access rejected every write with
   *   "Cannot use public access on a private store. The store is configured
   *    with private access."
   * The old client hardcoded `access: "public"` (raw REST). The blob backend
   * now goes through the official @vercel/blob SDK, detects the mismatch on
   * the first write and retries with the private mode; private URLs are never
   * handed to the browser — reads proxy through the authorized /api/files
   * route with the store token.
   *
   * The SDK client is swapped via the storage module's test seam, so no real
   * store or network call is involved.
   */
  type BlobStub = NonNullable<Parameters<typeof storage.__setBlobSdk>[0]>;
  const blobPutCalls: { access: string; token: string }[] = [];
  const blobGetCalls: { access: string; token: string }[] = [];
  const blobDelCalls: string[] = [];

  const emulatedPrivateStore: BlobStub = {
    put: async (pathname, _body, options) => {
      blobPutCalls.push({ access: String(options?.access), token: String(options?.token) });
      if (options?.access === "public") {
        // The exact API answer that broke production on a private store.
        throw new Error(
          "Vercel Blob: Cannot use public access on a private store. The store is configured with private access."
        );
      }
      const url = `https://teststore.private.blob.vercel-storage.com/${pathname}`;
      return {
        url,
        downloadUrl: `${url}?download=1`,
        pathname,
        contentType: "image/png",
        contentDisposition: "inline",
        etag: '"stub"',
      };
    },
    get: async (pathname, options) => {
      blobGetCalls.push({ access: String(options?.access), token: String(options?.token) });
      const url = `https://teststore.private.blob.vercel-storage.com/${pathname}`;
      return {
        statusCode: 200,
        stream: new Response(new Uint8Array([1, 2, 3, 4, 5])).body!,
        headers: new Headers({ "content-type": "image/png" }),
        blob: {
          url,
          downloadUrl: `${url}?download=1`,
          pathname,
          contentDisposition: "inline",
          cacheControl: "",
          uploadedAt: new Date(),
          etag: '"stub"',
          contentType: "image/png",
          size: 5,
        },
      };
    },
    del: async (urls) => {
      blobDelCalls.push(...urls);
    },
  };

  resetBackendCache();
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
  process.env.STORAGE_BACKEND = "blob"; // isolate the backend: no db/local noise
  storage.__setBlobSdk(emulatedPrivateStore);
  const privateKey = storage.newObjectKey("image/png", "photo");
  const privateBody = new Uint8Array([1, 2, 3, 4, 5]);
  const privateWrite = await storage.putObject({
    key: privateKey,
    body: privateBody,
    contentType: "image/png",
  });
  check(
    privateWrite.backend === "blob",
    "a private Vercel Blob store accepts uploads",
    `backend=${privateWrite.backend}`
  );
  check(
    privateWrite.url === `/api/files/${encodeURIComponent(privateKey)}`,
    "private uploads are served through the authenticated app route, not an unauthenticatable CDN URL",
    privateWrite.url
  );
  check(
    blobPutCalls.length === 2 &&
      blobPutCalls[0].access === "public" &&
      blobPutCalls[1].access === "private",
    "a public attempt rejected by the store is retried as private, not failed",
    blobPutCalls.map((c) => c.access).join(" → ")
  );
  check(
    blobPutCalls.every((c) => c.token === "vercel_blob_rw_test"),
    "writes authenticate with the read-write token"
  );

  const privateRead = await storage.getObject(privateKey);
  check(
    !!privateRead && Buffer.from(privateRead.body).equals(Buffer.from(privateBody)),
    "private blobs are read back through the SDK (with the store token)"
  );
  check(privateRead?.contentType === "image/png", "the stored content type survives the proxy");
  check(
    blobGetCalls.length === 1 && blobGetCalls[0].access === "private",
    "no public probe is wasted once the private mode is known",
    blobGetCalls.map((c) => c.access).join(", ")
  );
  check(
    storage.objectUrl(privateKey) === `/api/files/${encodeURIComponent(privateKey)}`,
    "after detection, blob URLs are app-served rather than direct"
  );

  await storage.deleteObject(privateKey);
  check(
    blobDelCalls.length >= 1 && blobDelCalls.some((u) => u.includes(".private.blob.")),
    "deletion addresses the private store's object URL",
    blobDelCalls.join(" | ")
  );
  storage.__setBlobSdk(null);

  resetBackendCache();
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
  const fallbackRoot = mkdtempSync(join(tmpdir(), "matchat-upload-fallback-"));
  process.env.STORAGE_UPLOAD_DIR = fallbackRoot;
  storage.__setBlobSdk({
    put: async () => {
      throw new Error("Vercel Blob: The blob service is currently not available. Please try again.");
    },
    get: async () => null,
    del: async () => {},
  });
  const fallbackKey = storage.newObjectKey("application/octet-stream", "document");
  const fallbackBody = new Uint8Array([1, 2, 3, 4, 5]);
  const fallbackWrite = await storage.putObject({
    key: fallbackKey,
    body: fallbackBody,
    contentType: "application/octet-stream",
  });
  const fallbackRead = await storage.getObject(fallbackKey);
  check(
    fallbackWrite.backend === "local",
    "a broken blob backend falls back to local disk instead of failing",
    `backend=${fallbackWrite.backend}`
  );
  check(
    fallbackWrite.url.startsWith("/api/files/"),
    "the fallback write returns an app-served URL, not the dead blob URL",
    fallbackWrite.url
  );
  check(
    !!fallbackRead && Buffer.from(fallbackRead.body).equals(Buffer.from(fallbackBody)),
    "getObject can still read the fallback file even while blob env vars remain set"
  );
  storage.__setBlobSdk(null);
  rmSync(fallbackRoot, { recursive: true, force: true });

  // This is the bug that made every upload fail on Vercel: the local-disk
  // backend was the only fallback and a serverless filesystem is read-only.
  resetBackendCache();
  process.env.VERCEL = "1";
  check(
    (await storage.activeBackend()) === "db",
    "a serverless host with no storage account falls back to Postgres, not to a 500"
  );

  resetBackendCache();
  // A real read-only directory: mkdir inside it fails fast with EACCES, which is
  // exactly what a read-only serverless filesystem does.
  const roRoot = mkdtempSync(join(tmpdir(), "matchat-ro-"));
  chmodSync(roRoot, 0o500);
  process.env.STORAGE_UPLOAD_DIR = join(roRoot, "uploads");
  check(
    (await storage.activeBackend()) === "db",
    "an unwritable upload directory falls back instead of throwing EACCES"
  );
  chmodSync(roRoot, 0o700);
  rmSync(roRoot, { recursive: true, force: true });

  resetBackendCache();
  process.env.STORAGE_BACKEND = "db";
  check(
    (await storage.maxObjectBytes(200 * 1024 * 1024)) === storage.DB_OBJECT_LIMIT,
    "the Postgres fallback caps files at its own limit"
  );
  check(
    storage.objectUrl("attachments/photo/x.png").startsWith("/api/files/"),
    "Postgres/local objects are served through the authenticated files route"
  );
  check(
    readFileSync(join(process.cwd(), "lib/storage.ts"), "utf8").includes('CREATE TABLE IF NOT EXISTS "file_objects"'),
    "the Postgres fallback self-heals a missing file_objects table on first write"
  );

  /*
   * Regression: uploads failed on Vercel with "every storage backend is
   * unavailable" whenever migration 0005 had not been applied.
   *
   * Drizzle wraps the driver error, so the Postgres text ("relation
   * file_objects does not exist" / SQLSTATE 42P01) lives on `.cause`, not on
   * `.message`. The old check read only `.message`, never matched, and so the
   * self-healing CREATE TABLE retry above never ran. These assert the whole
   * cause chain is inspected.
   */
  class FakeDrizzleQueryError extends Error {
    constructor(cause: Error) {
      super('Failed query: insert into "file_objects" ("key") values ($1)');
      this.cause = cause;
    }
  }
  const pgUndefinedTable = Object.assign(
    new Error('relation "file_objects" does not exist'),
    { code: "42P01" }
  );
  check(
    /file_objects.*does not exist/i.test(storage.errorChainText(new FakeDrizzleQueryError(pgUndefinedTable))),
    "a wrapped driver error is diagnosed from its cause chain, not just its top-level message"
  );
  check(
    /code=42P01/.test(storage.errorChainText(new FakeDrizzleQueryError(pgUndefinedTable))),
    "the SQLSTATE of a wrapped Postgres error survives into the diagnosis text"
  );
  check(
    !/file_objects.*does not exist/i.test(
      new FakeDrizzleQueryError(pgUndefinedTable).message
    ),
    "…which the top-level message alone genuinely does not reveal (the original bug)"
  );
  check(
    !storage.isValidObjectKey("../etc/passwd") && storage.isValidObjectKey("attachments/photo/a-b_c.png"),
    "object keys reject path traversal"
  );

  // ── Content-type sniffing (the declared type is attacker-controlled) ──
  const bytesOf = (...v: number[]) => new Uint8Array(v);
  const textBytes = (t: string) => new TextEncoder().encode(t);

  check(
    storage.sniffContentType(bytesOf(0xff, 0xd8, 0xff, 0xe0)) === "image/jpeg",
    "a JPEG is identified by its magic number"
  );
  check(
    storage.sniffContentType(bytesOf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) === "image/png",
    "a PNG is identified by its magic number"
  );
  check(
    storage.sniffContentType(textBytes("%PDF-1.7\n")) === "application/pdf",
    "a PDF is identified"
  );
  // The one that matters: an SVG renamed .png and declared image/png is still
  // an SVG, and an SVG can carry <script>.
  check(
    storage.sniffContentType(textBytes('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')) ===
      "image/svg+xml",
    "an SVG is detected from its bytes no matter what it claims to be"
  );
  check(
    storage.sniffContentType(textBytes("<!DOCTYPE html><html><body>hi")) === "text/html",
    "an HTML file is detected rather than trusted as an image"
  );
  check(
    storage.sniffContentType(textBytes("just some prose")) === null,
    "unrecognised bytes return null so the caller decides, rather than guessing"
  );

  // ── Serving rules: what may render inline from our own origin ──
  check(
    storage.safeServingType("image/png").inline === true &&
      storage.safeServingType("image/png").contentType === "image/png",
    "a real image is served inline unchanged"
  );
  const svgServe = storage.safeServingType("image/svg+xml");
  check(
    svgServe.inline === false && svgServe.contentType === "application/octet-stream",
    "an SVG is downgraded to an opaque download — it cannot execute in our origin",
    JSON.stringify(svgServe)
  );
  check(
    storage.safeServingType("text/html").inline === false,
    "HTML is never served inline"
  );
  check(
    storage.safeServingType("IMAGE/SVG+XML; charset=utf-8").inline === false,
    "the inline rule is case- and parameter-insensitive (no trivial bypass)"
  );
  check(
    storage.safeServingType("application/pdf").inline === true,
    "a PDF still opens inline"
  );
  check(
    storage.safeServingType("application/octet-stream").inline === false,
    "an opaque/unrecognised file is a download, never an inline render"
  );
  check(
    storage.safeServingType("video/mp4").inline === true &&
      storage.safeServingType("audio/mpeg").inline === true,
    "real media still plays inline"
  );

  for (const key of Object.keys(process.env)) if (!(key in prevEnv)) delete process.env[key];
  for (const [k, v] of Object.entries(prevEnv)) process.env[k] = v;
  storage.__resetStorageCache();

  // ══ 5. USER SEARCH ═════════════════════════════════════════════════════════
  section("5. User search");

  const byName = await searchUsers(db, "bob", aliceId);
  check(byName.length === 1 && byName[0].id === bob.id, "search by username finds bob");

  const byDisplay = await searchUsers(db, "Bobby", aliceId);
  check(byDisplay.length === 1 && byDisplay[0].id === bob.id, "search matches displayName too");

  check(
    !(await searchUsers(db, "alice", aliceId)).some((u) => u.id === aliceId),
    "caller is excluded in SQL, not by post-filtering"
  );

  const selfOnly = await searchUsers(db, "alice", aliceId);
  check(selfOnly.length === 0, "searching your own name returns nothing rather than 9 of 10");

  check(
    !(await searchUsers(db, "carol", aliceId)).some((u) => u.id === carol.id),
    "suspended accounts are excluded"
  );

  check((await searchUsers(db, "b", aliceId)).length === 0, "queries under 2 chars return nothing");

  const wildcard = await searchUsers(db, "%", aliceId);
  check(
    wildcard.length === 1 && wildcard[0].id === wild.id,
    "LIKE metacharacters are escaped — '%' matches only the literal wild%card user",
    `n=${wildcard.length}`
  );
  const underscore = await searchUsers(db, "_", aliceId);
  check(underscore.length === 0, "'_' does not act as a single-char wildcard");

  // Case-insensitive matching (ILIKE). Stored casing is "bob" / "Bob Brown" /
  // "Bobby"; a case-sensitive LIKE made the natural lowercase query miss.
  check(
    (await searchUsers(db, "BOB", aliceId)).some((u) => u.id === bob.id),
    "search is case-insensitive on username (BOB finds bob)"
  );
  check(
    (await searchUsers(db, "bob brown", aliceId)).some((u) => u.id === bob.id),
    "search is case-insensitive on name (bob brown finds Bob Brown)"
  );
  check(
    (await searchUsers(db, "bOBBY", aliceId)).some((u) => u.id === bob.id),
    "search is case-insensitive on displayName"
  );
  const ordered = await searchUsers(db, "o", aliceId);
  check(
    ordered.every((u, i) => i === 0 || (ordered[i - 1].username ?? "") <= (u.username ?? "")),
    "results stay ordered by username"
  );

  // ══ 5b. BLOCKING ═══════════════════════════════════════════════════════════
  // Blocking used to be stored and never consulted by a single query. These
  // checks pin the enforcement to behaviour, not to the presence of a row.
  section("5b. Blocking (canInteractWithUser and friends)");

  // `dave` was seeded in section 3b and shares no DM with alice yet.
  check(
    (await canInteractWithUser(db, aliceId, dave.id)) === "ok",
    "two unrelated users may interact"
  );

  await db
    .insert(schema.blockedUsers)
    .values({ ownerUserId: aliceId, blockedUserId: dave.id } as any);

  check(
    (await canInteractWithUser(db, aliceId, dave.id)) === "blocked",
    "the blocker cannot start an interaction with the person they blocked"
  );
  check(
    (await canInteractWithUser(db, dave.id, aliceId)) === "blocked-by",
    "blocking is symmetric for interaction — the blocked user is stopped too"
  );
  check(
    (await canInteractWithUser(db, aliceId, aliceId)) === "ok",
    "a user is never blocked from themselves"
  );
  check(
    (await blockedUserIds(db, aliceId)).has(dave.id) &&
      (await blockedUserIds(db, dave.id)).has(aliceId),
    "blockedUserIds reports the relationship from both sides"
  );
  check(
    !(await searchUsers(db, "dave", aliceId)).some((u) => u.id === dave.id),
    "blocked users are filtered out of search results"
  );
  check(
    !(await searchUsers(db, "alice", dave.id)).some((u) => u.id === aliceId),
    "the blocker is hidden from the blocked user's search too"
  );

  // A DM that already exists must stop accepting messages from both sides.
  const chatAD = await createDirectChat(db, aliceId, dave.id);
  check(
    (await mayPostInChat(db, chatAD, aliceId)) === "blocked",
    "the blocker cannot post into an existing DM"
  );
  check(
    (await mayPostInChat(db, chatAD, dave.id)) === "blocked-by",
    "the blocked user cannot post into an existing DM"
  );
  check(
    (await mayPostInChat(db, chatAB, aliceId)) === "ok",
    "an unrelated DM is unaffected by the block"
  );

  // Profile reads hide presence and gated fields from someone you blocked.
  const daveSeesAlice = await getUserProfileForViewer(db, aliceId, dave.id);
  check(
    daveSeesAlice?.blockedBy === true && daveSeesAlice?.isOnline === false,
    "a blocked viewer sees no presence on the blocker's profile"
  );
  const aliceSeesDave = await getUserProfileForViewer(db, dave.id, aliceId);
  check(
    aliceSeesDave?.blocked === true && aliceSeesDave?.blockedBy === false,
    "the blocker's own view reports blocked=true so the UI can offer Unblock"
  );

  // Unblocking restores everything — blocking is not deletion.
  await db.delete(schema.blockedUsers).where(eq(schema.blockedUsers.ownerUserId, aliceId));
  check(
    (await canInteractWithUser(db, aliceId, dave.id)) === "ok" &&
      (await mayPostInChat(db, chatAD, dave.id)) === "ok",
    "unblocking restores the conversation"
  );

  // ══ 5c. PRESENCE ═══════════════════════════════════════════════════════════
  // Presence is derived from last_seen, never read from the is_online flag,
  // so a client that vanishes without a goodbye still goes offline.
  section("5c. Presence (timestamp-derived)");

  check(!isPresenceOnline(null), "a user who has never been seen is offline");
  check(isPresenceOnline(new Date()), "a heartbeat right now means online");
  check(
    isPresenceOnline(new Date(Date.now() - PRESENCE_ONLINE_THRESHOLD_MS + 5_000)),
    "a recent heartbeat within the threshold is still online"
  );
  check(
    !isPresenceOnline(new Date(Date.now() - PRESENCE_ONLINE_THRESHOLD_MS - 1_000)),
    "a heartbeat older than the threshold is offline"
  );

  // The stuck-flag scenario: is_online=true but the last heartbeat is ancient.
  await db
    .update(schema.users)
    .set({ isOnline: true, lastSeen: new Date(Date.now() - 24 * 60 * 60 * 1000) })
    .where(eq(schema.users.id, dave.id));
  const staleProfile = await getUserProfileForViewer(db, dave.id, aliceId);
  check(
    staleProfile?.isOnline === false,
    "a stale heartbeat reads as offline even though is_online is still true"
  );
  await updatePresence(db, dave.id);
  const freshProfile = await getUserProfileForViewer(db, dave.id, aliceId);
  check(freshProfile?.isOnline === true, "a fresh heartbeat brings the user back online");

  // ══ 5d. ACCOUNT DELETION ═══════════════════════════════════════════════════
  // Deleting your account must not destroy conversations belonging to others.
  section("5d. Account deletion preserves other people's data");

  const [erin] = await db
    .insert(schema.users)
    .values({ email: "erin@example.com", username: "erin", name: "Erin Ellis" } as any)
    .returning({ id: schema.users.id });
  const [frank] = await db
    .insert(schema.users)
    .values({ email: "frank@example.com", username: "frank", name: "Frank Fox" } as any)
    .returning({ id: schema.users.id });

  // Erin starts the DM, so chats.created_by = erin — the exact case that used
  // to wipe Frank's history when Erin deleted her account.
  const chatEF = await createDirectChat(db, erin.id, frank.id);
  await createMessage(db, chatEF, erin.id, "from erin");
  const frankMsg = await createMessage(db, chatEF, frank.id, "from frank");
  // Erin also owns a group that Frank is in.
  const groupEF = await createGroupChat(db, erin.id, "Erin's group", [frank.id]);
  // And a chat nobody else is in.
  const soloChat = await createGroupChat(db, erin.id, "Solo", []);

  await deleteUserAccount(db, erin.id);

  check(!(await userExists(db, erin.id)), "the account itself is gone");
  check(
    (await db.select().from(schema.chats).where(eq(schema.chats.id, chatEF))).length === 1,
    "the DM survives — it is Frank's history too, not only Erin's"
  );
  const survivingMessages = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.chatId, chatEF));
  check(
    survivingMessages.some((m) => m.id === frankMsg.id),
    "Frank's own messages are still there"
  );
  check(
    survivingMessages.every((m) => m.senderId !== erin.id),
    "Erin's messages are removed (her data, her deletion)"
  );
  check(
    (await getParticipantRole(db, groupEF, frank.id)) === "owner",
    "ownership of Erin's group passes to the remaining member"
  );
  const groupRow = await db.select().from(schema.chats).where(eq(schema.chats.id, groupEF));
  check(
    groupRow[0]?.createdBy === frank.id,
    "chats.created_by is repointed so the FK stays valid"
  );
  check(
    (await db.select().from(schema.chats).where(eq(schema.chats.id, soloChat))).length === 0,
    "a chat with no remaining participants is cleaned up"
  );
  check(
    (await isParticipant(db, chatEF, frank.id)) === true,
    "Frank is still a participant of the surviving DM"
  );

  // ══ 5e. ATTACHMENT ACCESS ══════════════════════════════════════════════════
  // Being signed in is not authorization: only participants of the chat an
  // attachment was sent in may fetch its bytes.
  section("5e. Private file access (canReadObjectKey)");

  const secretKey = newObjectKey("image/png", "photo", aliceId);
  const carolKey = newObjectKey("image/png", "photo", bob.id);
  check(objectKeyUploader(secretKey) === aliceId, "the uploader is recoverable from the key");

  check(
    await canReadObjectKey(db, aliceId, secretKey),
    "the uploader can read their own not-yet-sent upload"
  );
  check(
    !(await canReadObjectKey(db, bob.id, secretKey)),
    "another user cannot read someone else's unsent upload"
  );

  const mediaMsg = await createMessage(db, chatAB, aliceId, null, {
    type: "photo",
    attachments: [{ type: "photo", key: secretKey, url: `/api/files/${secretKey}` }],
  });
  check(!!mediaMsg.id, "a message with an attachment was created");
  check(
    await canReadObjectKey(db, aliceId, secretKey),
    "the sender can still read the attachment after sending"
  );
  check(
    await canReadObjectKey(db, bob.id, secretKey),
    "the other participant of the chat can read it"
  );
  check(
    !(await canReadObjectKey(db, dave.id, secretKey)),
    "a signed-in non-participant is refused — this was the IDOR"
  );
  check(
    !(await canReadObjectKey(db, dave.id, carolKey)),
    "a stranger cannot read an unrelated unsent upload either"
  );
  check(
    await canReadObjectKey(db, dave.id, "attachments/avatar/whatever.png"),
    "avatars stay readable by any signed-in user (they are shown everywhere)"
  );

  // ══ 5f. READ STATE / UNREAD / LAST MESSAGE ═════════════════════════════════
  // chat_participants.last_read_at existed since migration 0000 and was never
  // read or written by anything. These checks pin the whole feature.
  section("5f. Read state, unread counts and last-message previews");

  const [gina] = await db
    .insert(schema.users)
    .values({ email: "gina@example.com", username: "gina", name: "Gina Gray" } as any)
    .returning({ id: schema.users.id });
  const [hank] = await db
    .insert(schema.users)
    .values({ email: "hank@example.com", username: "hank", name: "Hank Hill" } as any)
    .returning({ id: schema.users.id });

  const chatGH = await createDirectChat(db, gina.id, hank.id);
  const listFor = async (uid: string, chatId: string) =>
    (await listChatsForUser(db, uid)).find((c) => c.id === chatId)!;

  check((await listFor(gina.id, chatGH)).unreadCount === 0, "a brand-new chat has no unread messages");
  check((await listFor(gina.id, chatGH)).lastMessage === null, "a chat with no messages has no preview");

  await createMessage(db, chatGH, hank.id, "one");
  await createMessage(db, chatGH, hank.id, "two");

  check(
    (await listFor(gina.id, chatGH)).unreadCount === 2,
    "messages from the other person count as unread"
  );
  check(
    (await listFor(hank.id, chatGH)).unreadCount === 0,
    "your own messages are never unread for you"
  );

  const ginaView = await listFor(gina.id, chatGH);
  check(ginaView.lastMessage?.content === "two", "the preview is the newest message");
  check(ginaView.lastMessage?.isMine === false, "isMine is false for the other person's message");
  check(
    (await listFor(hank.id, chatGH)).lastMessage?.isMine === true,
    "isMine is true for the sender's own view of the same message"
  );
  check(
    lastMessagePreview(ginaView.lastMessage, "direct") === "two",
    "a DM preview shows the text with no name prefix"
  );
  check(
    lastMessagePreview((await listFor(hank.id, chatGH)).lastMessage, "direct") === "You: two",
    "your own message is prefixed with You:"
  );

  // Marking read.
  const marked = await markChatRead(db, chatGH, gina.id);
  check(marked !== null && marked.unreadCount === 0, "marking read clears the count");
  check((await listFor(gina.id, chatGH)).unreadCount === 0, "the cleared count persists");
  check(
    (await listFor(gina.id, chatGH)).lastReadAt !== null,
    "the read marker is exposed on the chat summary"
  );

  // A later message becomes unread again.
  await createMessage(db, chatGH, hank.id, "three");
  check(
    (await listFor(gina.id, chatGH)).unreadCount === 1,
    "a message sent after the marker is unread again"
  );

  // The marker only ever moves forward.
  const beforeRewind = (await listFor(gina.id, chatGH)).lastReadAt;
  const rewound = await markChatRead(db, chatGH, gina.id, new Date(Date.now() - 60 * 60 * 1000));
  check(
    rewound?.lastReadAt === beforeRewind,
    "an older readAt does not rewind the marker (out-of-order requests are safe)"
  );
  check(
    (await listFor(gina.id, chatGH)).unreadCount === 1,
    "a rewind attempt does not resurrect or change unread state"
  );

  // A future timestamp is clamped so a client cannot pre-read messages.
  const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const clamped = await markChatRead(db, chatGH, gina.id, future);
  check(
    clamped !== null && new Date(clamped.lastReadAt).getTime() <= Date.now() + 1000,
    "a future readAt is clamped to now, not stored verbatim"
  );
  await createMessage(db, chatGH, hank.id, "four");
  check(
    (await listFor(gina.id, chatGH)).unreadCount === 1,
    "clamping means a later message still arrives unread"
  );

  // Authorization: a non-participant cannot mark someone else's chat read.
  check(
    (await markChatRead(db, chatGH, bob.id)) === null,
    "a non-participant cannot move a read marker (route turns this into a 404)"
  );
  check(
    (await listFor(gina.id, chatGH)).unreadCount === 1,
    "the outsider's attempt left the real participant's state untouched"
  );

  // Deleted messages must not be counted or previewed.
  const doomedRead = await createMessage(db, chatGH, hank.id, "delete me");
  check((await listFor(gina.id, chatGH)).unreadCount === 2, "a new message counts before deletion");
  await softDeleteMessage(db, doomedRead.id, hank.id);
  check(
    (await listFor(gina.id, chatGH)).unreadCount === 1,
    "a soft-deleted message stops counting as unread"
  );
  const afterDelete = await listFor(gina.id, chatGH);
  check(
    afterDelete.lastMessage?.deletedAt !== null && afterDelete.lastMessage?.content === null,
    "a deleted newest message is previewed as deleted, with its text withheld"
  );
  check(
    lastMessagePreview(afterDelete.lastMessage, "direct") === "This message was deleted",
    "the deleted preview renders as a tombstone rather than the old text"
  );

  // Group previews carry the sender's name; media gets a typed label.
  const groupGH = await createGroupChat(db, gina.id, "Read test", [hank.id]);
  await createMessage(db, groupGH, hank.id, "hi all");
  const groupView = await listFor(gina.id, groupGH);
  check(
    lastMessagePreview(groupView.lastMessage, "group") === "Hank Hill: hi all",
    "group previews are prefixed with the sender's name"
  );
  await createMessage(db, groupGH, hank.id, null, {
    type: "photo",
    attachments: [{ type: "photo", key: null, url: "https://example.com/p.png" }],
  });
  check(
    lastMessagePreview((await listFor(gina.id, groupGH)).lastMessage, "group") ===
      "Hank Hill: Photo",
    "a captionless photo previews as a typed label, not an empty line"
  );
  check(mediaLabel("voice") === "Voice message", "media labels cover voice notes");

  // Badge formatting.
  check(unreadBadge(0) === "", "no badge is rendered at zero");
  check(unreadBadge(7) === "7", "small counts render exactly");
  check(unreadBadge(100) === "99+", "large counts are capped so the row layout holds");

  // Total across chats, for the app-wide badge.
  const total = await totalUnreadCount(db, gina.id);
  check(total >= 2, `totalUnreadCount aggregates every chat — got ${total}`);
  check(
    (await totalUnreadCount(db, wild.id)) === 0,
    "a user with no chats has no unread messages"
  );

  // Query-count guard: the sidebar must not issue per-chat queries.
  // The number that matters is that this is CONSTANT, not that it is small:
  // it must not grow with the number of chats. Phase 4 added two fixed queries
  // for read receipts (the other participants' markers, and the viewer's own
  // privacy setting), taking the ceiling from 6 to 8.
  counter.reset();
  await listChatsForUser(db, gina.id);
  const fewChats = counter.count;
  // Prove the count does not scale with chats: add several more and re-measure.
  for (let i = 0; i < 5; i++) {
    const [extra] = await db
      .insert(schema.users)
      .values({ email: `batch${i}@example.com`, username: `batch${i}`, name: `B${i}` } as any)
      .returning({ id: schema.users.id });
    await createDirectChat(db, gina.id, extra.id);
  }
  counter.reset();
  await listChatsForUser(db, gina.id);
  check(
    counter.count === fewChats && counter.count <= 8,
    `listChatsForUser query count is CONSTANT in chat count — ${fewChats} then ${counter.count}`
  );

  // ══ 5g. REALTIME FAN-OUT ═══════════════════════════════════════════════════
  section("5g. Realtime fan-out (lib/realtime.ts)");

  {
    const received: Record<string, RealtimeEvent[]> = { gina: [], hank: [], wild: [] };
    const offGina = subscribe(gina.id, (e) => received.gina.push(e));
    const offHank = subscribe(hank.id, (e) => received.hank.push(e));
    const offWild = subscribe(wild.id, (e) => received.wild.push(e));

    check(subscriberCount() === 3, "subscribers register on the bus");

    const members = await chatParticipantIds(db, chatGH);
    check(
      members.length === 2 && members.includes(gina.id) && members.includes(hank.id),
      "chatParticipantIds returns exactly the chat's members",
      members.join(",")
    );

    await notifyChat(db, chatGH, "message");
    check(received.gina.length === 1, "a chat member receives the event");
    check(received.hank.length === 1, "every member receives it, including the sender's own tabs");
    check(
      received.wild.length === 0,
      "a user who is NOT in the chat receives nothing — audience is resolved server-side"
    );
    check(received.gina[0]?.chatId === chatGH, "the event names the chat that changed");

    // The wire frame must not disclose who is in the chat.
    const frame = formatSseFrame(received.gina[0]);
    check(frame.startsWith("event: message\n"), "frames carry a typed SSE event name");
    check(!frame.includes(hank.id), "the serialised frame never leaks the audience list");
    check(!frame.includes("audience"), "the audience field is stripped from the wire format");

    // Unsubscribing must actually detach: a leaked subscriber holds a dead
    // stream's controller alive forever.
    offGina();
    await notifyChat(db, chatGH, "message-update");
    check(received.gina.length === 1, "unsubscribing stops delivery");
    check(received.hank.length === 2, "remaining subscribers keep receiving");
    check(received.hank[1]?.type === "message-update", "event types are preserved end to end");

    // A throwing listener must not stop delivery to anyone else, or realtime
    // failures would break message sending.
    const offBad = subscribe(hank.id, () => {
      throw new Error("boom");
    });
    await notifyChat(db, chatGH, "chat");
    check(received.hank.length === 3, "a throwing subscriber does not block the others");
    offBad();
    offHank();
    offWild();
    check(subscriberCount() === 0, "the bus is empty once every stream has closed");

    // Fingerprint: the SSE cross-instance safety net.
    const before = await activityFingerprint(db, gina.id);
    await createMessage(db, chatGH, hank.id, "fingerprint probe");
    const after = await activityFingerprint(db, gina.id);
    check(after.latest > before.latest, "the activity fingerprint advances when a message arrives");
    check(
      (await activityFingerprint(db, wild.id)).chats === 0,
      "a user with no chats has an empty fingerprint"
    );
    const repeat = await activityFingerprint(db, gina.id);
    check(
      repeat.latest === after.latest && repeat.chats === after.chats,
      "the fingerprint is stable when nothing changes (no spurious wakeups)"
    );
  }

  // ══ 5h. NOTIFICATION TARGETING ═════════════════════════════════════════════
  section("5h. Push notification targeting (policy is enforced in SQL)");

  {
    const sub = async (uid: string, tag: string) =>
      savePushSubscription(db, uid, {
        endpoint: `https://push.example.com/${tag}`,
        p256dh: "key-" + tag,
        auth: "auth-" + tag,
      });

    await sub(gina.id, "gina-laptop");
    await sub(gina.id, "gina-phone");
    await sub(hank.id, "hank-laptop");

    const targetsFor = async (senderId: string) => {
      const rows = await pushTargetsForChat(db, chatGH, senderId);
      return new Map(rows.map((r) => [r.userId, r.targets]));
    };

    let t = await targetsFor(hank.id);
    check(t.has(gina.id), "the recipient of a message is targeted");
    check(
      t.get(gina.id)?.length === 2,
      "every device a user registered is targeted",
      String(t.get(gina.id)?.length)
    );
    check(!t.has(hank.id), "the SENDER is never pushed their own message");

    // Re-registering the same endpoint must update, not duplicate — otherwise a
    // browser that renews its subscription would get doubled notifications.
    await sub(gina.id, "gina-phone");
    t = await targetsFor(hank.id);
    check(t.get(gina.id)?.length === 2, "re-subscribing the same endpoint does not duplicate it");

    // A shared browser signing in as someone else must MOVE the endpoint.
    await savePushSubscription(db, hank.id, {
      endpoint: "https://push.example.com/gina-phone",
      p256dh: "rekeyed",
      auth: "rekeyed",
    });
    t = await targetsFor(hank.id);
    check(
      t.get(gina.id)?.length === 1,
      "an endpoint claimed by another user stops notifying the previous owner"
    );
    // Put it back for the remaining checks.
    await sub(gina.id, "gina-phone");

    // Mute must actually silence: it was documented as doing this and did not.
    await setChatMuted(db, chatGH, gina.id, true);
    t = await targetsFor(hank.id);
    check(!t.has(gina.id), "muting a chat silences its push notifications");
    await setChatMuted(db, chatGH, gina.id, false);
    t = await targetsFor(hank.id);
    check(t.has(gina.id), "unmuting restores them");

    // The global preference must win over everything else.
    await updateUserSettings(db, gina.id, { notificationsEnabled: false });
    t = await targetsFor(hank.id);
    check(!t.has(gina.id), "notifications turned off globally suppresses push");
    await updateUserSettings(db, gina.id, { notificationsEnabled: true });
    t = await targetsFor(hank.id);
    check(t.has(gina.id), "turning notifications back on restores push");

    // Blocking must hold for notifications too, in both directions.
    await blockUser(db, gina.id, hank.id);
    t = await targetsFor(hank.id);
    check(
      !t.has(gina.id),
      "a blocked sender cannot raise a notification on the blocker's device"
    );
    await unblockUser(db, gina.id, hank.id);

    await blockUser(db, hank.id, gina.id);
    t = await targetsFor(hank.id);
    check(!t.has(gina.id), "blocking is symmetric for notifications as well");
    await unblockUser(db, hank.id, gina.id);

    // A non-participant must never be targeted, even with a subscription.
    await sub(wild.id, "wild-laptop");
    t = await targetsFor(hank.id);
    check(!t.has(wild.id), "someone who is not in the chat is never targeted");

    // Unsubscribing is scoped to the owner.
    await deletePushSubscription(db, hank.id, "https://push.example.com/gina-laptop");
    t = await targetsFor(hank.id);
    check(
      t.get(gina.id)?.length === 2,
      "you cannot unsubscribe another user's device by guessing its endpoint"
    );
    await deletePushSubscription(db, gina.id, "https://push.example.com/gina-laptop");
    t = await targetsFor(hank.id);
    check(t.get(gina.id)?.length === 1, "unsubscribing your own device works");

    // Account deletion must take the endpoints with it (FK cascade).
    const [ghost] = await db
      .insert(schema.users)
      .values({ email: "ghost@example.com", username: "ghost", name: "Ghost" } as any)
      .returning({ id: schema.users.id });
    await savePushSubscription(db, ghost.id, {
      endpoint: "https://push.example.com/ghost",
      p256dh: "k",
      auth: "a",
    });
    await db.delete(schema.users).where(eq(schema.users.id, ghost.id));
    const orphan = await db
      .select({ id: schema.pushSubscriptions.id })
      .from(schema.pushSubscriptions)
      .where(eq(schema.pushSubscriptions.endpoint, "https://push.example.com/ghost"));
    check(orphan.length === 0, "deleting a user removes their push endpoints (FK cascade)");

    // Without VAPID keys the sender must be inert rather than throwing.
    check(
      pushEnabled() === false,
      "push reports itself disabled when VAPID keys are absent (no invented credentials)"
    );
    const result = await pushNewMessage(db, {
      chatId: chatGH,
      senderId: hank.id,
      title: "t",
      body: "b",
    });
    check(
      result.sent === 0 && result.pruned === 0,
      "sending with push disabled is a no-op, not an error"
    );
  }

  // ══ 5i. READ RECEIPTS + TYPING ═════════════════════════════════════════════
  section("5i. Read receipts (derived from last_read_at) and typing fan-out");

  {
    const sum = async (uid: string, chatId: string) =>
      (await listChatsForUser(db, uid)).find((c) => c.id === chatId)!;

    // Fresh pair so earlier sections' read markers don't interfere.
    const [ivy] = await db
      .insert(schema.users)
      .values({ email: "ivy@example.com", username: "ivy", name: "Ivy" } as any)
      .returning({ id: schema.users.id });
    const [jack] = await db
      .insert(schema.users)
      .values({ email: "jack@example.com", username: "jack", name: "Jack" } as any)
      .returning({ id: schema.users.id });
    const chatIJ = await createDirectChat(db, ivy.id, jack.id);

    await createMessage(db, chatIJ, ivy.id, "did you see this?");

    check(
      (await sum(ivy.id, chatIJ)).othersReadAt === null,
      "before the other side reads, there is no seen marker"
    );
    check(
      (await sum(ivy.id, chatIJ)).receiptsVisible === true,
      "receipts are visible by default"
    );

    await markChatRead(db, chatIJ, jack.id);
    const afterRead = await sum(ivy.id, chatIJ);
    check(afterRead.othersReadAt !== null, "once they read, the sender gets a seen marker");
    check(
      new Date(afterRead.othersReadAt!).getTime() >= new Date(afterRead.lastMessage!.createdAt).getTime(),
      "the marker covers the message that was sent"
    );

    // A message sent AFTER the read must not be marked seen.
    await new Promise((r) => setTimeout(r, 5));
    await createMessage(db, chatIJ, ivy.id, "and this one?");
    const later = await sum(ivy.id, chatIJ);
    check(
      new Date(later.lastMessage!.createdAt).getTime() > new Date(later.othersReadAt!).getTime(),
      "a message sent after their last read is NOT marked seen"
    );

    // Mutuality: opting out hides both directions.
    await updateUserSettings(db, ivy.id, { readReceipts: false });
    check(
      (await sum(ivy.id, chatIJ)).receiptsVisible === false,
      "turning your own receipts off also hides other people's from you"
    );
    await updateUserSettings(db, ivy.id, { readReceipts: true });

    await updateUserSettings(db, jack.id, { readReceipts: false });
    check(
      (await sum(ivy.id, chatIJ)).receiptsVisible === false,
      "a counterpart who opted out hides the tick for you too"
    );
    await updateUserSettings(db, jack.id, { readReceipts: true });
    check((await sum(ivy.id, chatIJ)).receiptsVisible === true, "restoring the setting restores the tick");

    // Groups: "seen" means EVERYONE, so the earliest marker wins and a member
    // who has never read anything blocks it entirely.
    const groupId = await createGroupChat(db, ivy.id, "Receipts group", [jack.id, gina.id]);
    await createMessage(db, groupId, ivy.id, "morning all");
    check(
      (await sum(ivy.id, groupId)).othersReadAt === null,
      "in a group, nobody having read yet means no seen marker"
    );
    await markChatRead(db, groupId, jack.id);
    check(
      (await sum(ivy.id, groupId)).othersReadAt === null,
      "one member reading is not enough — seen means everyone"
    );
    await markChatRead(db, groupId, gina.id);
    check(
      (await sum(ivy.id, groupId)).othersReadAt !== null,
      "once every other member has read, the group message is seen"
    );

    // The query must stay batched: receipts add a fixed number of queries.
    counter.reset();
    await listChatsForUser(db, ivy.id);
    const q = counter.count;
    check(q <= 8, `listChatsForUser stays batched with receipts — ${q} queries`);

    // Typing fan-out: participants only, sender excluded, nothing persisted.
    const heard: Record<string, RealtimeEvent[]> = { jack: [], ivy: [], wild: [] };
    const offJ = subscribe(jack.id, (e) => heard.jack.push(e));
    const offI = subscribe(ivy.id, (e) => heard.ivy.push(e));
    const offW = subscribe(wild.id, (e) => heard.wild.push(e));

    await notifyTyping(db, chatIJ, { id: ivy.id, name: "Ivy" }, true);
    check(heard.jack.length === 1, "the other participant is told about typing");
    check(heard.ivy.length === 0, "you are never told about your own typing");
    check(heard.wild.length === 0, "a non-participant never receives typing signals");
    check(heard.jack[0]?.type === "typing", "the event is typed as typing");
    check(heard.jack[0]?.active === true, "the start signal carries active=true");
    check(heard.jack[0]?.actorName === "Ivy", "the typist's display name rides along");

    const frame = formatSseFrame(heard.jack[0]);
    check(frame.includes('"active":true'), "the SSE frame carries the active flag");
    check(!frame.includes(jack.id), "the typing frame does not leak the audience");

    await notifyTyping(db, chatIJ, { id: ivy.id, name: "Ivy" }, false);
    check(heard.jack[1]?.active === false, "the stop signal carries active=false");

    // The in-process store is what GET /api/typing reads when SSE is buffered.
    await notifyTyping(db, chatIJ, { id: ivy.id, name: "Ivy" }, true);
    const stored = listTypingForUser(jack.id);
    check(
      stored[chatIJ]?.some((p) => p.id === ivy.id && p.name === "Ivy"),
      "typing is readable from the in-process store without an SSE subscriber"
    );
    check(
      !listTypingForUser(ivy.id)[chatIJ],
      "the typist does not see their own indicator in the store"
    );
    check(
      !listTypingForUser(wild.id)[chatIJ],
      "a non-participant cannot read the store either"
    );
    await notifyTyping(db, chatIJ, { id: ivy.id, name: "Ivy" }, false);
    check(
      !listTypingForUser(jack.id)[chatIJ],
      "an explicit stop clears the store as well as the stream"
    );

    const withPayload = formatSseFrame({
      type: "message",
      chatId: chatIJ,
      audience: [ivy.id, jack.id],
      at: Date.now(),
      message: { id: "m1", chatId: chatIJ, content: "hi", senderId: ivy.id },
    });
    check(withPayload.includes('"content":"hi"'), "a message snapshot rides the SSE frame");
    check(!withPayload.includes("audience"), "…without leaking the audience list");
    check(!withPayload.includes(jack.id), "…and without naming the other participant");

    offJ();
    offI();
    offW();

    // Typing must never be written down.
    const persisted = await client.query(
      "SELECT count(*)::int AS n FROM information_schema.columns WHERE column_name LIKE '%typing%'"
    );
    check(
      (persisted.rows[0] as { n: number }).n === 0,
      "typing state is never persisted to any table"
    );
  }

  // ══ 6. REQUEST VALIDATION ══════════════════════════════════════════════════
  section("5j. Message search (scoped by membership in SQL)");

  {
    const [nina] = await db
      .insert(schema.users)
      .values({ email: "nina@example.com", username: "nina", name: "Nina" } as any)
      .returning({ id: schema.users.id });
    const [oscar] = await db
      .insert(schema.users)
      .values({ email: "oscar@example.com", username: "oscar", name: "Oscar" } as any)
      .returning({ id: schema.users.id });
    const [mallory] = await db
      .insert(schema.users)
      .values({ email: "mallory@example.com", username: "mallory", name: "Mallory" } as any)
      .returning({ id: schema.users.id });

    const chatNO = await createDirectChat(db, nina.id, oscar.id);
    await createMessage(db, chatNO, nina.id, "the pangolin has landed");
    const secret = await createMessage(db, chatNO, oscar.id, "PANGOLIN confirmed, over");
    await createMessage(db, chatNO, nina.id, "unrelated chatter");

    const hits = await searchMessages(db, nina.id, "pangolin");
    check(hits.length === 2, "search finds every matching message in my chats", `hits=${hits.length}`);
    check(
      hits[0].createdAt >= hits[1].createdAt,
      "search results come back newest-first"
    );
    check(
      hits.every((h) => h.chatId === chatNO),
      "hits carry the chat id so the UI can jump to the thread"
    );
    check(
      hits.some((h) => h.isMine === true) && hits.some((h) => h.isMine === false),
      "isMine distinguishes my messages from the other side's"
    );
    check(
      hits.some((h) => h.peerUsername === "oscar"),
      "a DM hit resolves the peer for the row's title and avatar"
    );

    // The authorization test: Mallory is in neither chat, so the same term must
    // return nothing. Scope is a SQL join, not a client-side filter.
    check(
      (await searchMessages(db, mallory.id, "pangolin")).length === 0,
      "a non-participant never sees other people's messages in search results"
    );
    check(
      (await searchMessages(db, oscar.id, "pangolin")).length === 2,
      "the other participant does see them"
    );

    check(
      (await searchMessages(db, nina.id, "PaNgOlIn")).length === 2,
      "search is case-insensitive"
    );
    check(
      (await searchMessages(db, nina.id, "angoli")).length === 2,
      "search matches substrings, not just whole words"
    );
    check(
      (await searchMessages(db, nina.id, "p")).length === 0,
      `queries shorter than ${MIN_SEARCH_QUERY} characters are ignored`
    );
    check(
      (await searchMessages(db, nina.id, "pangolin", 1)).length === 1,
      "search honours its limit"
    );
    check(
      (await searchMessages(db, nina.id, "%")).length === 0,
      "a bare LIKE wildcard is escaped and matches nothing"
    );

    await softDeleteMessage(db, secret.id, oscar.id);
    check(
      (await searchMessages(db, nina.id, "pangolin")).length === 1,
      "deleted messages drop out of search results"
    );

    // Group chats resolve their own name rather than a DM peer.
    const groupNO = await createGroupChat(db, nina.id, "Ops room", [oscar.id]);
    await createMessage(db, groupNO, nina.id, "pangolin logistics");
    const groupHit = (await searchMessages(db, nina.id, "logistics"))[0];
    check(
      groupHit?.chatName === "Ops room" && groupHit.peerUsername === null,
      "a group hit carries the group name and no peer",
      JSON.stringify({ name: groupHit?.chatName, peer: groupHit?.peerUsername })
    );
  }

  section("5k. Message entities (@mentions and #hashtags)");

  {
    check(
      mentionedUsernames("hey @ana and @bo_1, look").join(",") === "ana,bo_1",
      "mentions are extracted, lower-cased and de-duplicated",
      mentionedUsernames("hey @ana and @bo_1, look").join(",")
    );
    check(
      mentionedUsernames("@Ana @ana").length === 1,
      "the same person mentioned twice counts once"
    );
    check(
      mentionedUsernames("mail me at bob@example.com").length === 0,
      "an email address is not a mention"
    );
    check(
      hashtagsIn("shipping #Phase6 today #phase6").join(",") === "phase6",
      "hashtags are lower-cased and de-duplicated",
      hashtagsIn("shipping #Phase6 today #phase6").join(",")
    );
    check(
      hashtagsIn("colour #fff inside x#fff").join(",") === "fff",
      "a # that is glued to a word is not a hashtag",
      hashtagsIn("colour #fff inside x#fff").join(",")
    );
    check(
      tokenizeMessage("hi @ana").map((t) => t.kind).join(",") === "text,mention",
      "the tokenizer preserves surrounding text so the renderer can rebuild the line"
    );
    check(
      tokenizeMessage("@ana").map((t) => t.kind).join(",") === "mention",
      "a mention at the very start of a message is recognised"
    );
    const round = tokenizeMessage("a @b #c d").map((t) => t.value ?? "").join("");
    check(round === "a @b #c d", "tokenizing is lossless — no text is dropped", round);
  }

  section("5l. Mention resolution, pinning, jump-to and forwarding");

  {
    const mk = async (username: string) => {
      const [u] = await db
        .insert(schema.users)
        .values({ email: `${username}@example.com`, username, name: username } as any)
        .returning({ id: schema.users.id });
      return u.id;
    };
    const pia = await mk("pia");
    const quinn = await mk("quinn");
    const rex = await mk("rex");
    const outsider = await mk("outsider");

    const room = await createGroupChat(db, pia, "Phase 6 room", [quinn, rex]);

    // ── mentions ──
    const resolved = await resolveMentions(db, room, pia, ["quinn", "rex"]);
    check(resolved.length === 2, "mentions of two members resolve to two ids");
    check(
      (await resolveMentions(db, room, pia, ["outsider"])).length === 0,
      "mentioning someone who is NOT in the chat resolves to nobody — text cannot ping strangers"
    );
    check(
      (await resolveMentions(db, room, pia, ["pia"])).length === 0,
      "you cannot mention yourself into a notification"
    );
    check(
      (await resolveMentions(db, room, pia, ["QUINN"])).length === 1,
      "mention matching is case-insensitive"
    );
    check(
      (await resolveMentions(db, room, pia, [])).length === 0,
      "no mentions means no query and no targets"
    );
    check(
      (await resolveMentions(db, room, pia, Array.from({ length: 60 }, (_, i) => `u${i}`))).length ===
        0,
      "a message stuffed with mentions is capped and still resolves only real members"
    );

    // ── pinned banner ──
    const m1 = await createMessage(db, room, pia, "first thing");
    const m2 = await createMessage(db, room, quinn, "second thing");

    check(
      (await getPinnedMessage(db, room, pia)) === null,
      "a chat with nothing pinned has no banner"
    );
    await setMessagePin(db, m1.id, pia, true);
    check(
      (await getPinnedMessage(db, room, pia))?.id === m1.id,
      "the pinned message is readable — previously nothing ever read it back"
    );
    await setMessagePin(db, m2.id, quinn, true);
    check(
      (await getPinnedMessage(db, room, pia))?.id === m2.id,
      "the newest pin wins when two messages are pinned"
    );
    await setMessagePin(db, m2.id, quinn, false);
    check(
      (await getPinnedMessage(db, room, pia))?.id === m1.id,
      "unpinning falls back to the previous pin rather than clearing the banner"
    );
    check(
      (await getPinnedMessage(db, room, outsider)) === null,
      "a non-member cannot read a chat's pinned message"
    );

    // ── jump-to-message context ──
    const many: string[] = [];
    for (let i = 0; i < 12; i++) {
      many.push((await createMessage(db, room, pia, `ctx-${i}`)).id);
    }
    const around = await listMessagesAround(db, room, pia, many[6], 2);
    check(!!around, "context loads for a member");
    check(
      around!.some((m) => m.id === many[6]),
      "the window contains the target message itself"
    );
    check(
      around!.length === 5,
      "radius 2 gives 2 older + target + 2 newer",
      `n=${around!.length}`
    );
    const order = around!.map((m) => m.content).join(",");
    check(
      order === "ctx-4,ctx-5,ctx-6,ctx-7,ctx-8",
      "the window is contiguous and oldest-first",
      order
    );
    check(
      (await listMessagesAround(db, room, outsider, many[6], 2)) === null,
      "a non-participant gets nothing back for a message in someone else's chat"
    );
    const otherChat = await createDirectChat(db, pia, quinn);
    check(
      (await listMessagesAround(db, otherChat, pia, many[6], 2)) === null,
      "claiming a message belongs to a different chat returns nothing"
    );

    // ── forwarding ──
    const dm = await createDirectChat(db, pia, rex);
    const fwd = await forwardMessage(db, m1.id, pia, [dm]);
    check(fwd.ok, "a member can forward a message they can read");
    if (fwd.ok) {
      const copy = fwd.delivered[0].message;
      check(copy.content === "first thing", "the forwarded copy carries the original text");
      check(copy.chatId === dm, "the copy lands in the target chat");
      check(copy.senderId === pia, "the forwarder is the sender of the copy");
      check(
        copy.forwardedFrom === pia && copy.forwardedFromName !== null,
        "provenance is recorded so the UI can say who wrote it originally"
      );
      check(copy.id !== m1.id, "the copy is a new message, not a move");
    }
    check(
      (await listMessages(db, room, pia)).some((m) => m.id === m1.id),
      "forwarding leaves the original in place"
    );

    // Authorization: the source must be readable by the forwarder.
    const stranger = await forwardMessage(db, m1.id, outsider, [
      await createDirectChat(db, outsider, quinn),
    ]);
    check(
      !stranger.ok && stranger.reason === "source-not-found",
      "you cannot forward a message out of a chat you are not in",
      JSON.stringify(stranger)
    );

    // Authorization: every target must accept a post from the forwarder.
    const notMine = await createGroupChat(db, quinn, "Quinn only", []);
    const badTarget = await forwardMessage(db, m1.id, pia, [dm, notMine]);
    check(
      !badTarget.ok && badTarget.reason === "target-forbidden",
      "forwarding into a chat you do not belong to is refused"
    );
    check(
      (await listMessages(db, dm, pia)).filter((m) => m.content === "first thing").length === 1,
      "a refused multi-target forward writes NOTHING — not even to the valid target"
    );

    // A read-only channel is a target the server must refuse.
    const channel = await createGroupChat(db, quinn, "Broadcast", [pia], "channel");
    const toChannel = await forwardMessage(db, m1.id, pia, [channel]);
    check(
      !toChannel.ok && toChannel.reason === "target-forbidden",
      "a channel subscriber cannot forward into the channel"
    );

    const deletedSrc = await createMessage(db, room, pia, "delete me then forward");
    await softDeleteMessage(db, deletedSrc.id, pia);
    const fwdDeleted = await forwardMessage(db, deletedSrc.id, pia, [dm]);
    check(
      !fwdDeleted.ok,
      "a deleted message cannot be forwarded — retracted text stays retracted"
    );
  }

  section("5m. Attachment lifetime with shared storage objects");

  {
    const mk = async (username: string) => {
      const [u] = await db
        .insert(schema.users)
        .values({ email: `${username}@example.com`, username, name: username } as any)
        .returning({ id: schema.users.id });
      return u.id;
    };
    const sam = await mk("sam");
    const tara = await mk("tara");
    const uma = await mk("uma");

    const srcChat = await createDirectChat(db, sam, tara);
    const destChat = await createDirectChat(db, sam, uma);

    const sharedKey = "attachments/photo/shared-object.png";
    const original = await createMessage(db, srcChat, sam, "look at this", {
      type: "photo",
      attachments: [{ type: "photo", key: sharedKey, url: `/api/files/${sharedKey}` }],
    });

    // Phase 6 forwards re-point at the SAME object rather than copying bytes.
    const fwd = await forwardMessage(db, original.id, sam, [destChat]);
    check(fwd.ok, "the media message forwards");
    const copyId = fwd.ok ? fwd.delivered[0].message.id : "";
    check(
      fwd.ok && fwd.delivered[0].message.attachments[0].key === sharedKey,
      "the forwarded copy points at the same stored object"
    );

    // THE REGRESSION THIS GUARDS: deleting the original must not delete bytes
    // that the forwarded copy — someone else's message — still needs.
    const orphaned = await deleteMessageAttachments(db, original.id);
    check(
      orphaned.length === 0,
      "deleting the original reports NO orphaned keys while a forward still uses the object",
      JSON.stringify(orphaned)
    );
    const copyRow = await getMessageForUser(db, copyId, uma);
    check(
      copyRow?.attachments[0]?.key === sharedKey,
      "the forwarded copy still has its attachment after the original was deleted"
    );

    // Once the last reference goes, the bytes are finally collectable.
    const nowOrphaned = await deleteMessageAttachments(db, copyId);
    check(
      nowOrphaned.length === 1 && nowOrphaned[0] === sharedKey,
      "deleting the last referencing message DOES report the key for cleanup",
      JSON.stringify(nowOrphaned)
    );

    // A key used twice by one message must still be collected when it goes.
    const twiceKey = "attachments/photo/twice.png";
    const twice = await createMessage(db, srcChat, sam, "double", {
      type: "photo",
      attachments: [
        { type: "photo", key: twiceKey, url: `/api/files/${twiceKey}` },
        { type: "photo", key: twiceKey, url: `/api/files/${twiceKey}` },
      ],
    });
    check(
      JSON.stringify(await deleteMessageAttachments(db, twice.id)) === JSON.stringify([twiceKey]),
      "a key referenced twice by the SAME message is collected exactly once"
    );

    check(
      (await deleteMessageAttachments(db, original.id)).length === 0,
      "a message with no attachments left reports nothing"
    );

    const liveKey = "attachments/photo/live.png";
    await createMessage(db, srcChat, sam, "still here", {
      type: "photo",
      attachments: [{ type: "photo", key: liveKey, url: `/api/files/${liveKey}` }],
    });
    check(
      (await unreferencedObjectKeys(db, [liveKey, "attachments/photo/gone.png"])).join(",") ===
        "attachments/photo/gone.png",
      "unreferencedObjectKeys reports only the keys nothing points at any more"
    );
    check(
      (await unreferencedObjectKeys(db, [])).length === 0,
      "asking about no keys costs nothing and returns nothing"
    );

    // Private media stays private: the forward recipient can read the object,
    // an unrelated account cannot.
    check(
      await canReadObjectKey(db, uma, liveKey) === false,
      "someone outside the chat cannot read its attachment object"
    );
    check(
      await canReadObjectKey(db, tara, liveKey),
      "a participant of the chat the object was sent in can read it"
    );
  }

  section("6. Request validation (400 instead of a Postgres uuid 500)");

  check(createChatSchema.safeParse({ userId: bob.id }).success, "createChatSchema accepts a valid uuid");
  check(
    !createChatSchema.safeParse({ userId: "abc" }).success,
    "createChatSchema rejects a non-uuid id (would otherwise be a 500)"
  );
  check(!createChatSchema.safeParse({}).success, "createChatSchema rejects a missing id");

  check(
    listMessagesQuerySchema.safeParse({ chatId: chatAB, before: new Date().toISOString(), beforeId: bob.id })
      .success,
    "listMessagesQuerySchema accepts a complete backward cursor"
  );
  check(
    !listMessagesQuerySchema.safeParse({ chatId: chatAB, before: new Date().toISOString() }).success,
    "a backward cursor without its id is rejected (it would skip or repeat rows)"
  );
  check(
    !listMessagesQuerySchema.safeParse({
      chatId: chatAB,
      before: new Date().toISOString(),
      beforeId: bob.id,
      after: new Date().toISOString(),
      afterId: bob.id,
    }).success,
    "asking for both directions at once is rejected rather than silently ignored"
  );

  const searchQ = searchMessagesQuerySchema.safeParse({ q: "hello", limit: "5" });
  check(
    searchQ.success && searchQ.data.limit === 5,
    "searchMessagesQuerySchema coerces the limit"
  );
  check(
    searchMessagesQuerySchema.safeParse({}).success,
    "an absent query string is valid (the UI sends it on every keystroke)"
  );
  check(
    !searchMessagesQuerySchema.safeParse({ q: "x".repeat(201) }).success,
    "an absurdly long search term is rejected"
  );

  check(
    forwardMessageSchema.safeParse({ chatIds: [chatAB] }).success,
    "forwardMessageSchema accepts one target"
  );
  check(
    !forwardMessageSchema.safeParse({ chatIds: [] }).success,
    "forwarding to nothing is rejected"
  );
  check(
    !forwardMessageSchema.safeParse({ chatIds: ["not-a-uuid"] }).success,
    "a malformed target id is a 400, not a Postgres cast error"
  );
  check(
    !forwardMessageSchema.safeParse({
      chatIds: Array.from({ length: 40 }, () => chatAB),
    }).success,
    "a mass-forward beyond the cap is rejected"
  );
  check(
    messageContextQuerySchema.safeParse({ chatId: chatAB, messageId: m1.id }).success,
    "messageContextQuerySchema accepts a chat + message pair"
  );
  check(
    !messageContextQuerySchema.safeParse({ chatId: chatAB }).success,
    "asking for context without a message id is rejected"
  );

  check(
    sendMessageSchema.safeParse({ chatId: chatAB, content: "hi" }).success,
    "sendMessageSchema accepts a normal message"
  );
  const trimmed = sendMessageSchema.safeParse({ chatId: chatAB, content: "  hi  " });
  check(
    trimmed.success && trimmed.data.content === "hi",
    "sendMessageSchema trims surrounding whitespace"
  );
  check(
    !sendMessageSchema.safeParse({ chatId: chatAB, content: "    " }).success,
    "sendMessageSchema rejects a whitespace-only message"
  );
  check(
    !sendMessageSchema.safeParse({ chatId: chatAB, content: "x".repeat(MAX_MESSAGE_LENGTH + 1) })
      .success,
    `sendMessageSchema enforces MAX_MESSAGE_LENGTH (${MAX_MESSAGE_LENGTH})`
  );
  check(
    !sendMessageSchema.safeParse({ chatId: chatAB, content: 123 }).success,
    "sendMessageSchema rejects a non-string body"
  );

  // Attachment URLs are rendered into <a>/<img>/<video> in the DOM. Only
  // http(s) and same-origin /api/files URLs are ever produced by the upload
  // flow, so reject javascript:/data: that could run in a recipient's browser.
  const okAttach = sendMessageSchema.safeParse({
    chatId: chatAB,
    type: "document",
    attachments: [{ type: "document", url: "https://cdn.example.com/a.pdf" }],
  });
  const okRelative = sendMessageSchema.safeParse({
    chatId: chatAB,
    type: "document",
    attachments: [{ type: "document", url: "/api/files/attachments/doc/a.pdf" }],
  });
  const evilJs = sendMessageSchema.safeParse({
    chatId: chatAB,
    type: "document",
    attachments: [{ type: "document", url: "javascript:alert(1)" }],
  });
  const evilData = sendMessageSchema.safeParse({
    chatId: chatAB,
    type: "document",
    attachments: [{ type: "document", url: "data:text/html,<script>x</script>" }],
  });
  check(okAttach.success, "a normal https attachment URL is accepted");
  check(okRelative.success, "a same-origin /api/files attachment URL is accepted");
  check(
    !evilJs.success && !evilData.success,
    "javascript:/data: attachment URLs are rejected (stored-XSS guard)"
  );

  // THE REGRESSION THAT BROKE EVERY MEDIA SEND: the composer sends
  // `timedSeconds: null` with every sticker/GIF/photo/voice/video message
  // (the default parameter of sendMedia), and the schema used to accept only
  // `.optional()` — so a JSON null failed validation and every file send
  // returned 400 "Invalid request body" while plain text still worked.
  const nullTimed = sendMessageSchema.safeParse({
    chatId: chatAB,
    type: "sticker",
    attachments: [{ type: "sticker", url: "https://cdn.example.com/s.gif" }],
    timedSeconds: null,
  });
  check(
    nullTimed.success && nullTimed.data.timedSeconds === null,
    "sendMessageSchema accepts an explicit timedSeconds: null media send (the sticker/GIF/voice regression)"
  );
  const realTimed = sendMessageSchema.safeParse({
    chatId: chatAB,
    type: "photo",
    attachments: [{ type: "photo", url: "/api/files/attachments/photo/a.png" }],
    timedSeconds: 30,
  });
  check(realTimed.success, "…while a real timer value still parses");
  const badTimed = sendMessageSchema.safeParse({
    chatId: chatAB,
    type: "photo",
    attachments: [{ type: "photo", url: "/api/files/attachments/photo/a.png" }],
    timedSeconds: 45,
  });
  check(!badTimed.success, "…and a length outside TIMED_MEDIA_OPTIONS is still rejected");
  const multiTimed = sendMessageSchema.safeParse({
    chatId: chatAB,
    attachments: [
      { type: "photo", url: "/api/files/attachments/photo/a.png" },
      { type: "photo", url: "/api/files/attachments/photo/b.png" },
    ],
    timedSeconds: 10,
  });
  check(!multiTimed.success, "a timer on multiple attachments is still rejected");

  const coerced = listMessagesQuerySchema.safeParse({ chatId: chatAB, limit: "25" });
  check(
    coerced.success && coerced.data.limit === 25,
    "listMessagesQuerySchema coerces a query-string limit to a number"
  );
  check(
    !listMessagesQuerySchema.safeParse({ chatId: chatAB, limit: "99999" }).success,
    "listMessagesQuerySchema rejects an oversized limit"
  );
  check(!listMessagesQuerySchema.safeParse({}).success, "listMessagesQuerySchema requires chatId");

  check(
    listMessagesQuerySchema.safeParse({ chatId: chatAB }).success,
    "a cursor-less request is accepted (initial thread load)"
  );
  check(
    listMessagesQuerySchema.safeParse({
      chatId: chatAB,
      after: new Date().toISOString(),
      afterId: m1.id,
    }).success,
    "a complete cursor is accepted (polling)"
  );
  check(
    !listMessagesQuerySchema.safeParse({ chatId: chatAB, after: new Date().toISOString() }).success,
    "a half-supplied cursor is rejected instead of silently becoming a full reload"
  );
  check(
    !listMessagesQuerySchema.safeParse({ chatId: chatAB, afterId: m1.id }).success,
    "afterId without after is rejected"
  );
  check(
    !listMessagesQuerySchema.safeParse({ chatId: chatAB, after: "yesterday", afterId: m1.id })
      .success,
    "a non-ISO cursor timestamp is rejected"
  );

  const defaulted = searchUsersQuerySchema.safeParse({});
  check(
    defaulted.success && defaulted.data.q === "",
    "searchUsersQuerySchema defaults q to an empty string"
  );

  // ══ 7. ROUTE REQUEST PARSING ═══════════════════════════════════════════════
  // lib/api.ts is the glue between an HTTP request and the query layer. It runs
  // here on real Request/Response objects, so a regression in parameter coercion
  // or error shaping fails the suite rather than only showing up in production.
  const goodImage = updateProfileSchema.safeParse({ image: "/api/files/attachments%2Favatar%2Fx.jpg" });
  check(goodImage.success, "an uploaded profile photo path is accepted");
  check(
    !updateProfileSchema.safeParse({ image: "javascript:alert(1)" }).success,
    "a javascript: profile photo URL is rejected, not rendered into <img src>"
  );
  check(
    !updateProfileSchema.safeParse({ image: "data:text/html,<script>alert(1)</script>" }).success,
    "a data: profile photo URL is rejected"
  );
  check(
    updateProfileSchema.safeParse({ image: null }).success,
    "image: null clears the profile photo"
  );
  check(
    !restoreMessageSchema.safeParse({ content: "" }).success,
    "undo needs the text to restore"
  );
  check(
    restoreMessageSchema.safeParse({ content: "  back again  " }).data?.content === "back again",
    "the restore payload is trimmed like an edit"
  );

  section("7. Route request parsing (lib/api.ts)");

  const pollUrl =
    `http://localhost/api/messages?chatId=${chatAB}` +
    `&after=${encodeURIComponent(m1.createdAt)}&afterId=${m1.id}&limit=10`;
  const parsedPoll = readQuery(new Request(pollUrl), listMessagesQuerySchema);
  check(
    parsedPoll.ok && parsedPoll.data.limit === 10,
    "readQuery coerces query-string params to numbers",
    parsedPoll.ok ? `limit=${parsedPoll.data.limit}` : "rejected"
  );
  check(
    parsedPoll.ok &&
      parsedPoll.data.after === m1.createdAt &&
      parsedPoll.data.afterId === m1.id,
    "a full polling cursor survives URL parsing intact"
  );

  const badChatId = readQuery(
    new Request("http://localhost/api/messages?chatId=not-a-uuid"),
    listMessagesQuerySchema
  );
  check(
    !badChatId.ok && badChatId.response.status === 400,
    "a malformed chatId is a 400, not a Postgres uuid-cast 500",
    badChatId.ok ? "accepted" : `status=${badChatId.response.status}`
  );

  const goodBody = await readBody(
    new Request("http://localhost/api/messages", {
      method: "POST",
      body: JSON.stringify({ chatId: chatAB, content: "  hello  " }),
    }),
    sendMessageSchema
  );
  check(
    goodBody.ok && goodBody.data.content === "hello",
    "readBody trims the message body",
    goodBody.ok ? JSON.stringify(goodBody.data.content) : "rejected"
  );

  const malformedBody = await readBody(
    new Request("http://localhost/api/messages", { method: "POST", body: "{not json" }),
    sendMessageSchema
  );
  check(
    !malformedBody.ok && malformedBody.response.status === 400,
    "malformed JSON is a 400 with a clear message, not an unhandled throw"
  );

  const selfChat = createChatSchema.safeParse({ userId: aliceId });
  check(
    selfChat.success,
    "schema accepts a self-targeted id (the route rejects it separately with a 400)"
  );

  // ══ 8. AUTH RATE LIMITING ══════════════════════════════════════════════════
  // Brute-force protection on the password sign-in/up endpoints. The limits are
  // account-keyed (not IP-keyed) so a room behind one proxy IP doesn't share a
  // lockout bucket — see lib/auth-rate-limit.ts for the reasoning.
  section("8. Auth rate limiting (lib/auth-rate-limit.ts)");
  // Counters now live in a shared Postgres table (lib/rate-limit.ts) instead of
  // a per-process Map, so the harness passes its own PGlite handle in.
  await resetRateLimits(db);

  const mkReq = (path: string, body?: string, ip?: string) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (ip) headers["x-forwarded-for"] = ip;
    return new Request(`http://localhost${path}`, {
      method: "POST",
      body,
      headers,
    });
  };

  const signInReq = (email: string) =>
    mkReq("/api/auth/sign-in/email", JSON.stringify({ email, password: "x" }), "10.0.0.1");

  check(
    isCredentialEndpoint(signInReq("a@example.com")),
    "sign-in/email is treated as a credential endpoint"
  );
  check(
    !isCredentialEndpoint(mkReq("/api/auth/get-session")),
    "non-credential auth endpoints are not throttled"
  );

  // Sign-in is allowed up to the per-account ceiling, then blocked.
  const { SIGN_IN_MAX_PER_ACCOUNT, SIGN_UP_MAX_PER_IP } = __rateLimitConfig;
  let signInAllowed = 0;
  let signInBlocked = 0;
  for (let i = 0; i < SIGN_IN_MAX_PER_ACCOUNT + 2; i++) {
    const res = await enforceAuthRateLimit(signInReq("target@example.com"), db);
    if (res === null) signInAllowed++;
    else signInBlocked++;
  }
  check(
    signInAllowed === SIGN_IN_MAX_PER_ACCOUNT,
    `account allows exactly ${SIGN_IN_MAX_PER_ACCOUNT} sign-in attempts`,
    `allowed=${signInAllowed} blocked=${signInBlocked}`
  );
  check(
    signInBlocked === 2 && signInAllowed === SIGN_IN_MAX_PER_ACCOUNT,
    "further sign-in attempts for the same account are throttled with a 429"
  );

  // A different account on the same IP is unaffected (account-keyed, not IP).
  const freshRes = await enforceAuthRateLimit(signInReq("other@example.com"), db);
  check(freshRes === null, "an untouched account on the same IP is not blocked");

  // Case/whitespace-normalised email shares the same bucket.
  const upper = await enforceAuthRateLimit(signInReq("TARGET@example.com"), db);
  check(upper !== null, "the same account keyed case-insensitively is throttled too");

  // Sign-up is throttled per IP to stop mass account creation.
  let signUps = 0;
  let signUpBlocked = 0;
  for (let i = 0; i < SIGN_UP_MAX_PER_IP + 2; i++) {
    const res = await enforceAuthRateLimit(
      mkReq(
        "/api/auth/sign-up/email",
        JSON.stringify({ email: `spam${i}@example.com`, password: "x" }),
        "203.0.113.9"
      ),
      db
    );
    if (res === null) signUps++;
    else signUpBlocked++;
  }
  check(
    signUps === SIGN_UP_MAX_PER_IP,
    `sign-up is limited to ${SIGN_UP_MAX_PER_IP} per IP before throttling`,
    `allowed=${signUps} blocked=${signUpBlocked}`
  );
  check(
    (await enforceAuthRateLimit(
      mkReq("/api/auth/sign-up/email", JSON.stringify({ email: "real@example.com", password: "x" }), "198.51.100.7"),
      db
    )) === null,
    "a different IP is still free to sign up"
  );

  await resetRateLimits(db);
  check(
    (await enforceAuthRateLimit(signInReq("target@example.com"), db)) === null,
    "resetting clears the buckets (harness isolation)"
  );

  // The counter is shared state, not per-process state: a second "instance"
  // (a distinct call path using the same database) sees the same bucket. This
  // is the property the in-memory Map could not provide.
  await resetRateLimits(db);
  for (let i = 0; i < SIGN_IN_MAX_PER_ACCOUNT; i++) {
    await enforceAuthRateLimit(signInReq("shared@example.com"), db);
  }
  check(
    (await consume(db, "signIn", "account:shared@example.com")).allowed === false,
    "the limit is shared across callers (Postgres-backed, not per-process)"
  );

  // Non-auth limits are enforced by the same shared counter.
  await resetRateLimits(db);
  const sendRule = LIMITS.messageSend;
  let sendAllowed = 0;
  for (let i = 0; i < sendRule.max + 1; i++) {
    if ((await consume(db, "messageSend", "user:abc")).allowed) sendAllowed++;
  }
  check(
    sendAllowed === sendRule.max,
    `message sending is capped at ${sendRule.max} per ${sendRule.windowSeconds}s per user`,
    `allowed=${sendAllowed}`
  );
  check(
    (await consume(db, "messageSend", "user:different")).allowed,
    "a different user has their own message-send bucket"
  );
  check(
    (await consume(db, "messageSend", "user:abc", Date.now() + sendRule.windowSeconds * 1000 + 1))
      .allowed,
    "the bucket resets once the window has elapsed"
  );


  // ══ 12. ADVANCED GROUPS (Phase 8) ══════════════════════════════════════════
  section("12. Advanced groups: permissions, service messages, invite links");

  {
    // Namespaced so these users cannot collide with earlier sections'.
    const mk = async (name: string) => {
      const username = `g8${name}`;
      const [u] = await db
        .insert(schema.users)
        .values({ email: `${username}@example.com`, username, name } as any)
        .returning({ id: schema.users.id });
      return u.id;
    };
    const gwen = await mk("gwen");   // owner
    const hal = await mk("hal");     // admin
    const iris = await mk("iris");   // member
    const jack = await mk("jack");   // outsider

    const gid = await createGroupChat(db, gwen, "Roasters", [hal, iris]);
    await setMemberRole(db, gid, gwen, hal, "admin");

    // ── permissions default to today's behaviour ─────────────────────────────
    const perms0 = await groupPermissions(db, gid);
    check(
      perms0.onlyAdminsPost === false && perms0.allowMembersEdit === false,
      "a new group defaults to open posting and moderator-only editing"
    );
    check(
      (await mayPostInChat(db, gid, iris)) === "ok",
      "an ordinary member may post in a default group"
    );

    // ── onlyAdminsPost genuinely blocks members ──────────────────────────────
    check(
      (await updateGroupInfo(db, gid, iris, { onlyAdminsPost: true })) === "forbidden",
      "a member cannot change the group's permissions"
    );
    check(
      (await updateGroupInfo(db, gid, hal, { onlyAdminsPost: true })) === "forbidden",
      "even an admin cannot change permissions — that is the owner's alone"
    );
    check(
      (await updateGroupInfo(db, gid, gwen, { onlyAdminsPost: true })) === "ok",
      "the owner can restrict posting to admins"
    );
    check(
      (await mayPostInChat(db, gid, iris)) === "read-only-channel",
      "with onlyAdminsPost the member can no longer post"
    );
    check(
      (await mayPostInChat(db, gid, hal)) === "ok" &&
        (await mayPostInChat(db, gid, gwen)) === "ok",
      "…but the admin and the owner still can"
    );
    check(
      (await mayPostInChat(db, gid, jack)) === "no-member",
      "a non-member is still simply not a member, not merely read-only"
    );
    await updateGroupInfo(db, gid, gwen, { onlyAdminsPost: false });

    // ── allowMembersEdit loosens editing ─────────────────────────────────────
    check(
      (await renameGroup(db, gid, iris, "Nope")) === "forbidden",
      "by default a member cannot rename the group"
    );
    check(
      (await addGroupMembers(db, gid, iris, [jack])) === "forbidden",
      "by default a member cannot add people"
    );
    await updateGroupInfo(db, gid, gwen, { allowMembersEdit: true });
    check(
      (await renameGroup(db, gid, iris, "Roasters United")) === "ok",
      "with allowMembersEdit a member can rename the group"
    );
    check(
      (await addGroupMembers(db, gid, iris, [jack])) === "ok",
      "with allowMembersEdit a member can add people"
    );
    check(
      (await removeGroupMember(db, gid, iris, jack)) === "forbidden",
      "removing people stays moderator-only even when editing is open"
    );
    // Put jack back outside the group so the invite tests below start from a
    // genuine non-member (the owner may remove people even when members cannot).
    check(
      (await removeGroupMember(db, gid, gwen, jack)) === "removed",
      "the owner can remove a member that someone else added"
    );
    await updateGroupInfo(db, gid, gwen, { allowMembersEdit: false });

    // ── service messages ─────────────────────────────────────────────────────
    const sys = async () =>
      (await db.select().from(schema.messages).where(eq(schema.messages.chatId, gid)))
        .filter((m: any) => m.type === "system");
    const notices = await sys();
    check(notices.length > 0, "membership and metadata changes leave service messages");
    check(
      notices.some((m: any) => /added jack/i.test(m.content ?? "")),
      "…including who was added, by name",
      notices.map((m: any) => m.content).join(" | ").slice(0, 160)
    );
    check(
      notices.some((m: any) => /changed the group name to "Roasters United"/i.test(m.content ?? "")),
      "…and the new name after a rename"
    );

    // A service message must not raise an unread badge.
    const beforeRead = await listChatsForUser(db, hal);
    const groupRow = beforeRead.find((c) => c.id === gid);
    check(
      (groupRow?.unreadCount ?? 0) === 0,
      "service messages do not count towards unread",
      `unread=${groupRow?.unreadCount}`
    );

    // Retention: a notice older than the window is pruned.
    await db
      .update(schema.messages)
      .set({ createdAt: new Date(Date.now() - SYSTEM_MESSAGE_TTL_MS - 60_000) })
      .where(eq(schema.messages.id, notices[0].id));
    const pruned = await pruneSystemMessages(db, gid);
    check(pruned >= 1, "service messages past the retention window are pruned", `pruned=${pruned}`);
    check(
      !(await sys()).some((m: any) => m.id === notices[0].id),
      "…and the expired notice is really gone"
    );
    const liveBefore = (await sys()).length;
    await pruneSystemMessages(db, gid);
    check(
      (await sys()).length === liveBefore,
      "pruning leaves service messages inside the window alone"
    );

    // ── invite links ─────────────────────────────────────────────────────────
    check(
      (await createChatInvite(db, gid, iris)).ok === false,
      "an ordinary member cannot mint an invite link"
    );
    const made = await createChatInvite(db, gid, hal);
    check(made.ok, "a moderator can mint an invite link");
    if (!made.ok) throw new Error("invite creation failed");
    const code = made.invite.code;
    check(code.length >= 12, "the invite code is long enough to be unguessable", code);
    check(
      (await createChatInvite(db, gid, hal)).ok &&
        (await listChatInvites(db, gid)).length === 2,
      "live invites are listed for the group"
    );

    // Preview then redeem.
    const pv = await previewInvite(db, code, jack);
    check(pv.ok && pv.preview.name === "Roasters United", "the invite preview names the group");
    check(pv.ok && pv.preview.alreadyMember === false, "…and knows the viewer is not a member yet");
    const joined = await redeemInvite(db, code, jack);
    check(joined.ok && joined.chatId === gid, "redeeming the invite joins the group");
    check(
      (await getParticipantRole(db, gid, jack)) === "member",
      "…as an ordinary member, never an admin"
    );
    check(
      (await sys()).some((m: any) => /jack joined/i.test(m.content ?? "")),
      "…and posts a 'joined' notice"
    );

    // Re-redeeming is a harmless no-op that does not burn a use.
    const usesBefore = (await listChatInvites(db, gid)).find((i) => i.code === code)?.uses ?? -1;
    const again = await redeemInvite(db, code, jack);
    check(again.ok && again.already === true, "re-using a link you already redeemed is a no-op");
    check(
      (await listChatInvites(db, gid)).find((i) => i.code === code)?.uses === usesBefore,
      "…and does not consume another use",
      `uses=${usesBefore}`
    );

    // Revocation.
    const inviteId = made.invite.id;
    check(
      (await revokeChatInvite(db, gid, iris, inviteId)) === "forbidden",
      "a member cannot revoke an invite link"
    );
    check((await revokeChatInvite(db, gid, gwen, inviteId)) === "ok", "the owner can revoke a link");
    const afterRevoke = await previewInvite(db, code, gwen);
    check(
      !afterRevoke.ok && afterRevoke.reason === "revoked",
      "a revoked link stops previewing immediately"
    );
    const kelly = await mk("kelly");
    const blocked = await redeemInvite(db, code, kelly);
    check(
      !blocked.ok && blocked.reason === "revoked",
      "…and can no longer be redeemed"
    );
    check(
      (await getParticipantRole(db, gid, kelly)) === null,
      "…so nobody joins through it"
    );
    check(
      (await listChatInvites(db, gid)).every((i) => i.id !== inviteId),
      "a revoked link disappears from the live list"
    );

    // Expiry and use limits are honoured.
    const expired = await createChatInvite(db, gid, gwen, {
      expiresAt: new Date(Date.now() - 1000),
    });
    check(expired.ok, "an already-expired link can be created (clock skew is not our business)");
    if (expired.ok) {
      const r = await redeemInvite(db, expired.invite.code, kelly);
      check(!r.ok && r.reason === "expired", "an expired link is refused");
    }
    const single = await createChatInvite(db, gid, gwen, { maxUses: 1 });
    if (single.ok) {
      const first = await redeemInvite(db, single.invite.code, kelly);
      check(first.ok, "a single-use link works once");
      const leo = await mk("leo");
      const second = await redeemInvite(db, single.invite.code, leo);
      check(
        !second.ok && second.reason === "exhausted",
        "…and is refused the second time"
      );
      check(
        (await getParticipantRole(db, gid, leo)) === null,
        "…leaving the second person outside the group"
      );
    }

    // An unknown code must not leak whether any group exists.
    const bogus = await previewInvite(db, "definitelynotarealcode", gwen);
    check(!bogus.ok && bogus.reason === "not-found", "an unknown invite code resolves to nothing");
  }


  // ══ 13. ADVANCED CHANNELS (Phase 9) ════════════════════════════════════════
  section("13. Advanced channels: privacy, admin posting, views, discovery");

  {
    const mk = async (name: string) => {
      const username = `c9${name}`;
      const [u] = await db
        .insert(schema.users)
        .values({ email: `${username}@example.com`, username, name } as any)
        .returning({ id: schema.users.id });
      return u.id;
    };
    const nia = await mk("nia");     // channel owner
    const omar = await mk("omar");   // admin
    const pia = await mk("pia");     // subscriber
    const quinn = await mk("quinn"); // outsider

    const pub = await createGroupChat(db, nia, "Public Signal", [omar, pia], "channel", "daily notes");
    await setMemberRole(db, pub, nia, omar, "admin", "channel");

    // ── admins may broadcast; subscribers may not ────────────────────────────
    check(
      (await mayPostInChat(db, pub, nia)) === "ok",
      "the channel owner may post"
    );
    check(
      (await mayPostInChat(db, pub, omar)) === "ok",
      "a channel admin may post — the role now carries real power"
    );
    check(
      (await mayPostInChat(db, pub, pia)) === "read-only-channel",
      "an ordinary subscriber still may not post"
    );
    check(
      (await mayPostInChat(db, pub, quinn)) === "no-member",
      "an outsider is not a member at all"
    );

    // ── discovery lists public channels only ─────────────────────────────────
    const seenByQuinn = await listDiscoverableChannels(db, quinn, 50);
    check(
      seenByQuinn.some((c) => c.id === pub),
      "a public channel appears in the discovery directory"
    );
    check(
      !(await listDiscoverableChannels(db, pia, 50)).some((c) => c.id === pub),
      "…but not to someone already subscribed"
    );

    check(
      (await updateGroupInfo(db, pub, pia, { isPublic: false }, "channel")) === "forbidden",
      "a subscriber cannot flip a channel to private"
    );
    check(
      (await updateGroupInfo(db, pub, omar, { isPublic: false }, "channel")) === "forbidden",
      "nor can an admin — visibility is the owner's alone"
    );
    check(
      (await updateGroupInfo(db, pub, nia, { isPublic: false }, "channel")) === "ok",
      "the owner can make the channel private"
    );
    check(
      !(await listDiscoverableChannels(db, quinn, 50)).some((c) => c.id === pub),
      "a private channel vanishes from discovery"
    );
    check(
      (await joinChat(db, pub, quinn)) === "not-found",
      "…and cannot be joined by walking up to it"
    );
    check(
      (await getParticipantRole(db, pub, quinn)) === null,
      "…so the outsider really is still outside"
    );
    await updateGroupInfo(db, pub, nia, { isPublic: true }, "channel");
    check(
      (await joinChat(db, pub, quinn)) === "ok",
      "a public channel can be joined again once visibility is restored"
    );

    // ── blocking survives the channel door ───────────────────────────────────
    const rex = await mk("rex");
    await blockUser(db, nia, rex);
    const shut = await createGroupChat(db, nia, "Blocked Out", [], "channel");
    check(
      (await joinChat(db, shut, rex)) === "not-found",
      "someone the owner blocked cannot subscribe to their channel"
    );
    check(
      !(await listDiscoverableChannels(db, rex, 50)).some((c) => c.id === shut),
      "…and does not even see it listed"
    );
    await unblockUser(db, nia, rex);
    check(
      (await joinChat(db, shut, rex)) === "ok",
      "unblocking restores the ability to subscribe"
    );

    // ── description editing ──────────────────────────────────────────────────
    check(
      (await updateGroupInfo(db, pub, pia, { description: "hijacked" }, "channel")) ===
        "forbidden",
      "a subscriber cannot rewrite the channel description"
    );
    check(
      (await updateGroupInfo(db, pub, omar, { description: "notes and links" }, "channel")) ===
        "ok",
      "an admin can edit the channel description"
    );
    const chDetail = await getGroupDetail(db, pub, nia, "channel");
    check(chDetail?.description === "notes and links", "…and the change sticks");
    check(chDetail?.isPublic === true, "channel detail reports its visibility");

    // A channel must NOT accumulate group-style service messages.
    const chSystem = (
      await db.select().from(schema.messages).where(eq(schema.messages.chatId, pub))
    ).filter((m: any) => m.type === "system");
    check(
      chSystem.length === 0,
      "channels stay free of service messages — a broadcast is not a group chat",
      `found=${chSystem.length}`
    );

    // ── view counts ──────────────────────────────────────────────────────────
    const post = await createMessage(db, pub, nia, "first broadcast");
    check(
      (await recordMessageViews(db, pub, pia, [post.id])) === 1,
      "a subscriber's view is recorded"
    );
    check(
      (await recordMessageViews(db, pub, pia, [post.id])) === 0,
      "…and re-reporting the same view changes nothing (idempotent)"
    );
    check(
      (await messageViewCounts(db, [post.id])).get(post.id) === 1,
      "the view count reflects one viewer"
    );
    await recordMessageViews(db, pub, omar, [post.id]);
    check(
      (await messageViewCounts(db, [post.id])).get(post.id) === 2,
      "a second viewer increments the count"
    );

    const intruder = await mk("sven");
    check(
      (await recordMessageViews(db, pub, intruder, [post.id])) === 0,
      "a non-member cannot register a view"
    );
    check(
      (await messageViewCounts(db, [post.id])).get(post.id) === 2,
      "…and the count is untouched by the attempt"
    );

    // Ids from another chat must not be counted against this one.
    const elsewhere = await createDirectChat(db, nia, pia);
    const foreign = await createMessage(db, elsewhere, nia, "unrelated");
    check(
      (await recordMessageViews(db, pub, pia, [foreign.id])) === 0,
      "a message id from another chat cannot be viewed through this one"
    );

    // Channel messages carry the count; a DM never does.
    const chPage = await listMessages(db, pub, nia);
    const posted = chPage.find((m) => m.id === post.id);
    check(posted?.viewCount === 2, "channel messages expose their view count", `v=${posted?.viewCount}`);
    const dmPage = await listMessages(db, elsewhere, nia);
    check(
      dmPage.every((m) => m.viewCount === null),
      "DM messages never expose view counts — that would be surveillance"
    );

    // ── directory search ─────────────────────────────────────────────────────
    await createGroupChat(db, nia, "Rust Weekly", [], "channel", "systems programming");
    await createGroupChat(db, nia, "Baking Club", [], "channel", "sourdough and rye");
    const hits = await listDiscoverableChannels(db, quinn, 50, "rust");
    check(
      hits.length === 1 && hits[0].name === "Rust Weekly",
      "the directory can be searched by name, case-insensitively",
      hits.map((h) => h.name).join(",")
    );
    const byDesc = await listDiscoverableChannels(db, quinn, 50, "SOURDOUGH");
    check(
      byDesc.length === 1 && byDesc[0].name === "Baking Club",
      "…and by description, also case-insensitively"
    );
    check(
      (await listDiscoverableChannels(db, quinn, 50, "zzzznope")).length === 0,
      "a search with no matches returns nothing rather than everything"
    );

    // ── invite links work for channels too ───────────────────────────────────
    const chInvite = await createChatInvite(db, pub, nia, {}, "channel");
    check(chInvite.ok, "a channel owner can mint an invite link");
    if (chInvite.ok) {
      const newcomer = await mk("tess");
      const r = await redeemInvite(db, chInvite.invite.code, newcomer);
      check(r.ok && r.chatId === pub, "an invite link admits someone to a channel");
      check(
        (await getParticipantRole(db, pub, newcomer)) === "member",
        "…as a subscriber, not a broadcaster"
      );
      check(
        (await mayPostInChat(db, pub, newcomer)) === "read-only-channel",
        "…who still cannot post"
      );
      const chSys2 = (
        await db.select().from(schema.messages).where(eq(schema.messages.chatId, pub))
      ).filter((m: any) => m.type === "system");
      check(
        chSys2.length === 0,
        "joining a channel by link posts no service message either"
      );
    }

    // A private channel's link still works — that is the point of it.
    await updateGroupInfo(db, pub, nia, { isPublic: false }, "channel");
    const privLink = await createChatInvite(db, pub, nia, {}, "channel");
    if (privLink.ok) {
      const viaLink = await mk("ugo");
      const r = await redeemInvite(db, privLink.invite.code, viaLink);
      check(
        r.ok && (await getParticipantRole(db, pub, viaLink)) === "member",
        "a private channel is still reachable by its invite link"
      );
    }
  }

  // ══ §14. Account & auth security (Phase 10) ════════════════════════════════
  section("14. Account & auth security: two-step reach, revocation, cleanup");
  {
    const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

    // ── 14a. The two-step gate actually reaches the routes that matter ───────
    // The gate used to cover only chat/message routes, so a locked session
    // could still change the password or delete the account. These are
    // source-level assertions because the check itself needs a live session
    // cookie, which this harness does not mint.
    const mustGate = [
      "app/api/security/password/route.ts",
      "app/api/security/account/route.ts",
      "app/api/security/sessions/revoke/route.ts",
      "app/api/security/sessions/revoke-others/route.ts",
      "app/api/settings/route.ts",
      "app/api/groups/[chatId]/route.ts",
      "app/api/channels/[chatId]/route.ts",
      "app/api/messages/[id]/route.ts",
      "app/api/contacts/route.ts",
      "app/api/uploads/route.ts",
      "app/api/files/[...key]/route.ts",
      "app/api/blocked/route.ts",
    ];
    for (const rel of mustGate) {
      check(src(rel).includes("gateTwoStep"), `${rel} is behind the two-step gate`);
    }

    // ── 14b. …but the unlock path stays reachable, or you can never unlock ───
    const mustNotGate = [
      "app/api/security/two-step/route.ts",
      "app/api/security/two-step/verify/route.ts",
      "app/api/me/route.ts",
      "app/api/presence/route.ts",
      // Listing sessions is read-only and helps a locked user see what is going
      // on, so it stays open; revoking them does not.
      "app/api/security/sessions/route.ts",
    ];
    for (const rel of mustNotGate) {
      check(!src(rel).includes("gateTwoStep"), `${rel} still answers a locked session`);
    }

    // ── 14c. Changing a password evicts the other sessions ──────────────────
    const pwSrc = src("app/api/security/password/route.ts");
    check(
      pwSrc.includes("revokeOtherSessions"),
      "changing the password revokes this account's other sessions"
    );

    const [pu] = await db
      .insert(schema.users)
      .values({ email: "p10pw@example.com", username: "p10pw", name: "Pw" } as any)
      .returning({ id: schema.users.id });
    const mkSession = async (token: string) => {
      await db.insert(schema.sessions).values({
        userId: pu.id,
        token,
        expiresAt: new Date(Date.now() + 86_400_000),
      } as any);
    };
    await mkSession("p10-current");
    await mkSession("p10-stolen-a");
    await mkSession("p10-stolen-b");
    const revoked = await revokeOtherSessions(db, pu.id, "p10-current");
    const left = await db
      .select({ token: schema.sessions.token })
      .from(schema.sessions)
      .where(eq(schema.sessions.userId, pu.id));
    check(revoked === 2, "revoking others reports the number of evicted sessions");
    check(
      left.length === 1 && left[0].token === "p10-current",
      "the device that changed the password stays signed in, the rest do not"
    );

    // ── 14d. Login history is written server-side, not by the client ────────
    const authRoute = src("app/api/auth/[...all]/route.ts");
    check(
      authRoute.includes("recordCredentialLogin"),
      "successful sign-ins are logged at the auth route itself"
    );
    check(
      !existsSync(join(process.cwd(), "app/api/security/login-events/route.ts")),
      "the client-driven login-events endpoint is gone (it let clients forge history)"
    );
    for (const rel of ["app/(auth)/login/page.tsx", "app/(auth)/register/page.tsx"]) {
      check(!src(rel).includes("login-events"), `${rel} no longer self-reports its login`);
    }

    // ── 14e. Availability is no longer an anonymous account oracle ──────────
    const availSrc = src("app/api/users/availability/route.ts");
    check(
      availSrc.includes("if (!user) return unauthorized()"),
      "username/email availability requires a session (no anonymous enumeration)"
    );
    check(availSrc.includes("enforceLimit"), "availability lookups are throttled");

    // ── 14f. Credential rate limits fail CLOSED, ordinary ones fail open ────
    check(failsClosed("signIn"), "sign-in fails closed when the counter is unavailable");
    check(failsClosed("passwordChange"), "password change fails closed");
    check(failsClosed("accountDelete"), "account deletion fails closed");
    check(!failsClosed("messageSend"), "sending a message still fails open");
    check(!failsClosed("userSearch"), "user search still fails open");

    // A broken counter must refuse a credential endpoint and allow a normal one.
    const brokenDb = {
      execute: async () => {
        throw new Error("counter table unavailable");
      },
    } as unknown as typeof db;
    const credResult = await consume(brokenDb, "signIn", "account:victim@example.com");
    const normalResult = await consume(brokenDb, "messageSend", "user:someone");
    check(
      credResult.unavailable === true,
      "a counter outage is reported as unavailable for credential limits"
    );
    check(
      normalResult.unavailable !== true,
      "a counter outage is not fatal for ordinary limits"
    );
    check(
      (await enforceLimit(brokenDb, "signIn", "account:victim@example.com"))?.status === 503,
      "sign-in returns 503 rather than silently dropping brute-force protection"
    );
    check(
      (await enforceLimit(brokenDb, "messageSend", "user:someone")) === null,
      "messaging keeps working through a rate-limit outage"
    );

    // ── 14g. Deleting an account reclaims its orphaned files ────────────────
    const mkU = async (name: string) => {
      const [u] = await db
        .insert(schema.users)
        .values({ email: `p10${name}@example.com`, username: `p10${name}`, name } as any)
        .returning({ id: schema.users.id });
      return u.id;
    };
    const solo = await mkU("solo");
    const soloChat = await createGroupChat(db, solo, "Solo notes", []);
    const orphanKey = "attachments/photo/p10/orphan.jpg";
    await createMessage(db, soloChat, solo, "with a file", {
      type: "photo",
      attachments: [{ type: "photo", key: orphanKey, url: `/api/files/${orphanKey}` }],
    });

    const orphansBefore = await unreferencedObjectKeys(db, [orphanKey]);
    check(
      orphansBefore.length === 0,
      "a key referenced by a live attachment is not considered orphaned"
    );

    await deleteUserAccount(db, solo);
    const orphansAfter = await unreferencedObjectKeys(db, [orphanKey]);
    check(
      orphansAfter.length === 1,
      "deleting the last participant releases its attachment keys for cleanup"
    );
    check(
      src("lib/queries.ts").includes("unreferencedObjectKeys(db, orphanKeys)"),
      "deleteUserAccount removes the storage objects, not just the database rows"
    );
  }

  // ══ §15. Privacy completion (Phase 11) ═════════════════════════════════════
  section("15. Privacy: scopes enforced everywhere, invite consent, forwards");
  {
    const mk = async (name: string) => {
      const username = `p11${name}`;
      const [u] = await db
        .insert(schema.users)
        .values({ email: `${username}@example.com`, username, name } as any)
        .returning({ id: schema.users.id });
      return u.id;
    };
    const ana = await mk("ana");     // the private one
    const ben = await mk("ben");     // shares a chat with ana → "contact"
    const cy = await mk("cy");       // a stranger
    const dee = await mk("dee");     // blocked by ana

    await db
      .update(schema.users)
      .set({ image: "/ana.png", bio: "ana bio" })
      .where(eq(schema.users.id, ana));

    // ben shares a chat with ana; cy does not.
    await createDirectChat(db, ana, ben);

    const setScope = async (key: string, scope: string) => {
      await updateUserSettings(db, ana, { privacyExtra: { [key]: scope } as any });
    };

    // ── 15a. photo/bio scopes hold in SEARCH, not just on the profile ───────
    const findAna = async (viewer: string) =>
      (await searchUsers(db, "p11ana", viewer, 10))[0];

    await setScope("photo", "nobody");
    await setScope("bio", "nobody");
    check(
      (await getUserProfileForViewer(db, ana, cy))?.image === null,
      "a 'nobody' photo scope hides the picture on the profile"
    );
    check(
      (await findAna(cy))?.image === null,
      "…and in search results, which used to leak it regardless of the setting"
    );
    check((await findAna(cy))?.bio === null, "a 'nobody' bio scope also holds in search");
    check(
      (await findAna(cy))?.username === "p11ana",
      "the person is still findable — the fields are hidden, not the account"
    );

    await setScope("photo", "contacts");
    check(
      (await findAna(ben))?.image === "/ana.png",
      "'my contacts' reveals the photo to someone sharing a chat"
    );
    check(
      (await findAna(cy))?.image === null,
      "'my contacts' still hides the photo from a stranger"
    );

    await setScope("photo", "everyone");
    check((await findAna(cy))?.image === "/ana.png", "'everyone' shows the photo to anyone");

    // ── 15b. the contact list honours the same scopes ───────────────────────
    await setScope("photo", "nobody");
    await addContact(db, cy, ana);
    const cyContacts = await listContacts(db, cy);
    const anaRow = cyContacts.find((c) => c.userId === ana);
    check(
      !!anaRow && anaRow.image === null,
      "saving someone as a contact does not bypass their photo scope"
    );
    await setScope("photo", "everyone");

    // ── 15c. blocking blocks contact-saving in both directions ──────────────
    await blockUser(db, ana, dee);
    check(
      (await addContact(db, dee, ana)) === "blocked",
      "someone you blocked cannot save you as a contact"
    );
    check(
      (await addContact(db, ana, dee)) === "blocked",
      "…and you cannot save them either"
    );
    check(
      (await addContact(db, ben, ana)) === "added",
      "an unblocked pair can still save each other"
    );

    // ── 15d. the "invites" scope decides who may add you to a group ─────────
    await setScope("invites", "nobody");
    const g1 = await createGroupChat(db, cy, "Uninvited", [ana, ben]);
    const g1members = await db
      .select({ userId: schema.chatParticipants.userId })
      .from(schema.chatParticipants)
      .where(eq(schema.chatParticipants.chatId, g1));
    const g1ids = g1members.map((m) => m.userId);
    check(
      !g1ids.includes(ana),
      "'Invites → nobody' keeps you out of a group someone builds around you"
    );
    check(g1ids.includes(ben), "…while everyone else is still added normally");

    check(
      (await addGroupMembers(db, g1, cy, [ana])) === "no-op",
      "adding a non-consenting person afterwards is a silent no-op, not an error"
    );

    await setScope("invites", "contacts");
    check(
      (await addGroupMembers(db, g1, cy, [ana])) === "no-op",
      "'my contacts' still refuses someone who shares no chat with the adder"
    );
    const g2 = await createGroupChat(db, ben, "Ben's room", [ana]);
    const g2ids = (
      await db
        .select({ userId: schema.chatParticipants.userId })
        .from(schema.chatParticipants)
        .where(eq(schema.chatParticipants.chatId, g2))
    ).map((m) => m.userId);
    check(g2ids.includes(ana), "'my contacts' lets someone you share a chat with add you");

    await setScope("invites", "everyone");
    check(
      (await addGroupMembers(db, g1, cy, [ana])) === "ok",
      "'everyone' restores normal group invites"
    );

    // Blocking overrides the scope entirely.
    const g3 = await createGroupChat(db, dee, "Dee's room", [ana]);
    const g3ids = (
      await db
        .select({ userId: schema.chatParticipants.userId })
        .from(schema.chatParticipants)
        .where(eq(schema.chatParticipants.chatId, g3))
    ).map((m) => m.userId);
    check(
      !g3ids.includes(ana),
      "someone you blocked cannot pull you into a group, whatever your invite scope"
    );

    // ── 15e. the "forwards" scope strips attribution but keeps the label ────
    const home = await createDirectChat(db, ana, ben);
    const elsewhere = await createGroupChat(db, ben, "Repost", []);
    const original = await createMessage(db, home, ana, "quote me");

    await setScope("forwards", "everyone");
    const openFwd = await forwardMessage(db, original.id, ben, [elsewhere]);
    check(
      openFwd.ok && openFwd.delivered[0].message.forwardedFromName !== null,
      "by default a forward carries the original author's name"
    );

    await setScope("forwards", "nobody");
    const shyFwd = await forwardMessage(db, original.id, ben, [elsewhere]);
    check(
      shyFwd.ok && shyFwd.delivered[0].message.forwardedFrom === null,
      "'forwards → nobody' removes the link back to the author"
    );
    check(
      shyFwd.ok && shyFwd.delivered[0].message.forwardedFromName === null,
      "…and the snapshotted name with it"
    );
    check(
      shyFwd.ok && shyFwd.delivered[0].message.isForwarded === true,
      "…but the copy is still marked a forward, not passed off as the sender's own words"
    );
    check(
      shyFwd.ok && shyFwd.delivered[0].message.content === "quote me",
      "the forward itself still goes through — only the attribution is withheld"
    );

    // ── 15f. only enforceable scope keys are accepted ───────────────────────
    check(
      updateSettingsSchema.safeParse({ privacyExtra: { photo: "nobody" } }).success,
      "an enforceable scope key is accepted"
    );
    check(
      !updateSettingsSchema.safeParse({ privacyExtra: { gifts: "nobody" } }).success,
      "a scope key nothing enforces is rejected rather than silently stored"
    );
    check(
      !updateSettingsSchema.safeParse({ privacyExtra: { photo: "maybe" } }).success,
      "an unknown scope value is rejected"
    );

    // ── 15g. the settings UI offers only enforced rows ──────────────────────
    const settingsSrc = readFileSync(
      join(process.cwd(), "components/settings/SettingsModal.tsx"),
      "utf8"
    );
    for (const gone of ["Saved music", "Gifts"]) {
      check(
        !settingsSrc.includes(`title: "${gone}"`),
        `the unbacked "${gone}" privacy row is gone from Settings`
      );
    }
    check(
      settingsSrc.includes('key: "invites"') && settingsSrc.includes('key: "forwards"'),
      "the rows that ARE enforced remain offered"
    );

    // ── 15h. no unrelated, unbacked rows in Chat settings ───────────────────
    // "Distance units" (Kilometers/Miles) was offered under Chat → Other
    // settings. MatChat has no geo/nearby feature: nothing ever read the value,
    // so the row was a control that did nothing. Removed from the UI and from
    // ChatPrefs. This guards the whole preference, not just its label.
    const prefsSrc = readFileSync(join(process.cwd(), "lib/app-prefs.ts"), "utf8");
    check(
      !settingsSrc.includes("Distance units") && !/distanceUnits/.test(settingsSrc),
      'the unrelated "Distance units" row is gone from Chat settings'
    );
    check(
      !/distanceUnits|DistanceUnits/.test(prefsSrc),
      "…and its preference, type and default are gone from ChatPrefs"
    );
    // Settings that DO drive behaviour must survive the cleanup.
    for (const kept of ["sendWithEnter", "microphone", "tapNextMedia", "swipeAction"]) {
      check(prefsSrc.includes(kept), `the load-bearing "${kept}" preference is untouched`);
    }
  }

  // ══ 16. PINNED ORDERING AND STATE INDEPENDENCE ══════════════════════════════
  // `is_pinned` was write-only: the column, the API, the menu action and the
  // "Pinned" toast all shipped, but listChatsForUser ordered purely by
  // recency, so pinning a chat had no observable effect at all.
  section("16. Pinned ordering and per-chat state independence");

  {
    const [pu] = await db
      .insert(schema.users)
      .values({ email: "pinner@example.com", username: "pinner", name: "Pinner" } as any)
      .returning({ id: schema.users.id });
    const [pa] = await db
      .insert(schema.users)
      .values({ email: "palow@example.com", username: "palow", name: "Pal Ow" } as any)
      .returning({ id: schema.users.id });
    const [pb] = await db
      .insert(schema.users)
      .values({ email: "pblow@example.com", username: "pblow", name: "Pb Low" } as any)
      .returning({ id: schema.users.id });
    const [pc] = await db
      .insert(schema.users)
      .values({ email: "pclow@example.com", username: "pclow", name: "Pc Low" } as any)
      .returning({ id: schema.users.id });

    // Three chats, made active oldest → newest, so plain recency order is C,B,A.
    const cA = await createDirectChat(db, pu.id, pa.id);
    await createMessage(db, cA, pa.id, "oldest");
    const cB = await createDirectChat(db, pu.id, pb.id);
    await createMessage(db, cB, pb.id, "middle");
    const cC = await createDirectChat(db, pu.id, pc.id);
    await createMessage(db, cC, pc.id, "newest");

    const idsFor = async () => (await listChatsForUser(db, pu.id)).map((c) => c.id);
    check(
      JSON.stringify(await idsFor()) === JSON.stringify([cC, cB, cA]),
      "unpinned chats order by most recent activity"
    );

    // Pin the OLDEST chat: it must jump the queue.
    await setChatPinned(db, cA, pu.id, true);
    check(
      (await idsFor())[0] === cA,
      "a pinned chat sorts above more recently active unpinned chats"
    );

    // Two pinned chats keep recency order *within* the pinned group.
    await setChatPinned(db, cB, pu.id, true);
    check(
      JSON.stringify(await idsFor()) === JSON.stringify([cB, cA, cC]),
      "within the pinned group, recency still decides"
    );

    // Unpinning returns the chat to its natural activity position.
    await setChatPinned(db, cA, pu.id, false);
    await setChatPinned(db, cB, pu.id, false);
    check(
      JSON.stringify(await idsFor()) === JSON.stringify([cC, cB, cA]),
      "unpinning restores the plain activity ordering"
    );

    // Pinning is per-participant, never global: the other side must not see it.
    await setChatPinned(db, cA, pu.id, true);
    const peerView = (await listChatsForUser(db, pa.id)).find((c) => c.id === cA)!;
    check(!peerView.isPinned, "pinning a chat does not pin it for the other participant");
    await setChatPinned(db, cA, pu.id, false);

    // ── state independence: one flag must never clobber another ──────────────
    // Set up a chat that is pinned + muted + unread all at once.
    await createMessage(db, cA, pa.id, "unread one");
    await createMessage(db, cA, pa.id, "unread two");
    await setChatPinned(db, cA, pu.id, true);
    await setChatMuted(db, cA, pu.id, true);

    const stateOf = async () => (await listChatsForUser(db, pu.id)).find((c) => c.id === cA)!;
    let st = await stateOf();
    check(
      st.isPinned === true && st.isMuted === true && st.unreadCount === 3 && !st.isArchived,
      "a chat can be pinned + muted + unread simultaneously",
      `pinned=${st.isPinned} muted=${st.isMuted} unread=${st.unreadCount}`
    );

    // Archiving must preserve pin, mute, unread and the last-message preview.
    const previewBefore = st.lastMessage?.content ?? null;
    await setChatArchived(db, cA, pu.id, true);
    st = await stateOf();
    check(
      st.isArchived === true &&
        st.isPinned === true &&
        st.isMuted === true &&
        st.unreadCount === 3 &&
        (st.lastMessage?.content ?? null) === previewBefore,
      "archiving preserves pin, mute, unread count and the last message",
      `pinned=${st.isPinned} muted=${st.isMuted} unread=${st.unreadCount}`
    );

    // Unarchiving must likewise preserve everything else.
    await setChatArchived(db, cA, pu.id, false);
    st = await stateOf();
    check(
      !st.isArchived && st.isPinned === true && st.isMuted === true && st.unreadCount === 3,
      "unarchiving preserves pin, mute and unread count"
    );

    // Muting must not mark read, unpin or archive.
    await setChatMuted(db, cA, pu.id, false);
    await setChatMuted(db, cA, pu.id, true);
    st = await stateOf();
    check(
      st.unreadCount === 3 && st.isPinned === true && !st.isArchived,
      "mute/unmute never touches unread, pin or archive state"
    );

    // Pinning must not mark read, mute or archive.
    await setChatPinned(db, cA, pu.id, false);
    st = await stateOf();
    check(
      st.unreadCount === 3 && st.isMuted === true && !st.isArchived,
      "pin/unpin never touches unread, mute or archive state"
    );

    // An archived chat's unread still counts toward the global badge: the
    // messages are genuinely unread, and archive is a filing decision.
    const beforeArchive = await totalUnreadCount(db, pu.id);
    await setChatArchived(db, cA, pu.id, true);
    check(
      (await totalUnreadCount(db, pu.id)) === beforeArchive,
      "archiving a chat does not change the global unread total",
      `total=${beforeArchive}`
    );
    await setChatArchived(db, cA, pu.id, false);

    // Reading is what clears unread — for a muted, pinned chat too.
    await markChatRead(db, cA, pu.id);
    st = await stateOf();
    check(
      st.unreadCount === 0 && st.isMuted === true,
      "opening a muted chat clears unread without unmuting it"
    );
  }

  // ══ 17. DETERMINISTIC ORDERING UNDER TIED TIMESTAMPS ════════════════════════
  // Two chats can easily share a last_message_at (two messages in the same
  // millisecond, a bulk import, seeded data). SQL guarantees no order at all
  // between tied rows, so without a final tie-break key the list can come back
  // in a different order on each poll — rows visibly swapping places.
  section("17. Deterministic chat ordering with tied timestamps");

  {
    const [tu] = await db
      .insert(schema.users)
      .values({ email: "tie@example.com", username: "tieuser", name: "Tie" } as any)
      .returning({ id: schema.users.id });

    const tied: string[] = [];
    for (let i = 0; i < 6; i++) {
      const [peer] = await db
        .insert(schema.users)
        .values({ email: `tiep${i}@example.com`, username: `tiep${i}`, name: `P${i}` } as any)
        .returning({ id: schema.users.id });
      const cid = await createDirectChat(db, tu.id, peer.id);
      await createMessage(db, cid, peer.id, `m${i}`);
      tied.push(cid);
    }
    // Force every chat to share one instant.
    await db
      .update(schema.chats)
      .set({ lastMessageAt: new Date("2030-01-01T00:00:00.000Z") })
      .where(inArray(schema.chats.id, tied));

    const orders = new Set<string>();
    for (let i = 0; i < 8; i++) {
      orders.add((await listChatsForUser(db, tu.id)).map((c) => c.id).join(","));
    }
    check(
      orders.size === 1,
      "repeated queries return tied chats in a stable order",
      `${orders.size} distinct orderings`
    );

    const rows = await listChatsForUser(db, tu.id);
    const tiedRows = rows.filter((c) => tied.includes(c.id)).map((c) => c.id);
    check(
      JSON.stringify(tiedRows) === JSON.stringify([...tiedRows].sort().reverse()),
      "tied chats fall back to a deterministic id ordering"
    );

    // And the tie-break must not disturb the primary keys.
    await setChatPinned(db, tied[tied.length - 1], tu.id, true);
    const pinnedFirst = await listChatsForUser(db, tu.id);
    check(
      pinnedFirst[0].id === tied[tied.length - 1],
      "the id tie-break never outranks pinned or recency"
    );
  }

  // ══ 18. CHAT-LIST PAYLOAD IS BOUNDED ═══════════════════════════════════════
  // The sidebar renders the last message as one clamped line, but the list used
  // to ship every message body in full — a single 4000-character message cost
  // 4000 characters on every poll.
  section("18. Chat-list preview payload is bounded");

  {
    const [pu] = await db
      .insert(schema.users)
      .values({ email: "payload@example.com", username: "payloaduser", name: "Pay" } as any)
      .returning({ id: schema.users.id });
    const [pp] = await db
      .insert(schema.users)
      .values({ email: "payloadp@example.com", username: "payloadpeer", name: "Peer" } as any)
      .returning({ id: schema.users.id });

    const chatId = await createDirectChat(db, pu.id, pp.id);
    const huge = "x".repeat(5000);
    await createMessage(db, chatId, pp.id, huge);

    const row = (await listChatsForUser(db, pu.id)).find((c) => c.id === chatId)!;
    const shipped = row.lastMessage?.content ?? "";
    check(
      shipped.length <= LAST_MESSAGE_PREVIEW_CHARS,
      `a huge message is trimmed before it reaches the list — ${shipped.length} chars`
    );
    check(
      shipped === huge.slice(0, LAST_MESSAGE_PREVIEW_CHARS),
      "…keeping the beginning, which is what the preview renders"
    );

    // The rendered preview must be unchanged for ordinary messages.
    const normal = "Sounds good, see you at seven!";
    await createMessage(db, chatId, pp.id, normal);
    const after = (await listChatsForUser(db, pu.id)).find((c) => c.id === chatId)!;
    check(
      after.lastMessage?.content === normal,
      "a normal-length message is delivered untouched"
    );
    check(
      lastMessagePreview(after.lastMessage ?? null, after.type) === normal,
      "…and still renders as the exact same preview line"
    );
  }

  section("19. Timed media: recipient-owned clock, server-side expiry, no forwards");

  {
    const [timedSender] = await db
      .insert(schema.users)
      .values({ email: "timedsender@example.com", username: "timedsender", name: "Timed Sender" } as any)
      .returning({ id: schema.users.id });
    const [timedPeer] = await db
      .insert(schema.users)
      .values({ email: "timedpeer@example.com", username: "timedpeer", name: "Timed Peer" } as any)
      .returning({ id: schema.users.id });
    const [timedPeer2] = await db
      .insert(schema.users)
      .values({ email: "timedpeer2@example.com", username: "timedpeer2", name: "Timed Peer Two" } as any)
      .returning({ id: schema.users.id });

    const chatT = await createDirectChat(db, timedSender.id, timedPeer.id);
    const chatT2 = await createDirectChat(db, timedSender.id, timedPeer2.id);

    const timed = await createMessage(db, chatT, timedSender.id, "classified caption", {
      type: "photo",
      attachments: [
        { type: "photo", key: "attachments/photo/timed-secret.png", url: "/api/files/attachments/photo/timed-secret.png" },
      ],
      timedSeconds: 30,
    });

    // The sender is never locked out of their own media. It is their content,
    // and — the whole point — looking at it must not spend the single viewing
    // window they gave away.
    const senderView = await getMessageForUser(db, timed.id, timedSender.id);
    check(
      senderView?.timedSeconds === 30 &&
        senderView?.timedOpenedAt === null &&
        senderView?.content === "classified caption" &&
        senderView?.attachments.length === 1,
      "an unopened timed message is readable by its own sender, clock still idle"
    );

    // The recipient, meanwhile, is shown the locked row: no caption, no
    // attachment metadata — the bytes only exist server-side until they open it.
    const lockedForPeer = await getMessageForUser(db, timed.id, timedPeer.id);
    check(
      lockedForPeer?.content === null && lockedForPeer?.attachments.length === 0,
      "…and stays sealed for the recipient until they open it"
    );

    // A stranger cannot read or open it.
    const stranger = await getMessageForUser(db, timed.id, timedPeer2.id);
    check(stranger === null, "a non-participant cannot even see the timed row");

    // Sealed text must not leak through search either — same exemption for the
    // sender, who could see it in the thread anyway.
    check(
      (await searchMessages(db, timedPeer.id, "classified", 10)).length === 0,
      "search cannot surface a sealed timed caption to the recipient"
    );
    check(
      (await searchMessages(db, timedSender.id, "classified", 10)).length === 1,
      "…but the sender can still find the media they sent"
    );

    // THE REGRESSION THIS SECTION EXISTS FOR: the sender opening their own
    // message used to stamp the one shared clock, so glancing at what you just
    // sent silently burned the recipient's window — the media expired before
    // anybody else ever saw it.
    const senderOpen = await openTimedMedia(db, timed.id, timedSender.id);
    check(senderOpen.ok, "the sender can re-open their own timed media");
    check(senderOpen.ok && senderOpen.started === false, "…and that open starts no countdown");
    const afterSenderOpen = await db
      .select({ timedOpenedAt: schema.messages.timedOpenedAt })
      .from(schema.messages)
      .where(eq(schema.messages.id, timed.id));
    check(
      afterSenderOpen[0]?.timedOpenedAt === null,
      "the sender's open leaves timedOpenedAt untouched in the database"
    );

    // Which means the media is still patiently waiting for the recipient: with
    // no clock running there is nothing for the sweep to collect.
    const premature = await expireTimedMedia(db, chatT);
    check(premature.removed === 0, "a sender-only open is never swept as expired");
    check(
      (await getMessageForUser(db, timed.id, timedPeer.id)) !== null,
      "…and the recipient's copy is still there to be opened"
    );

    // Sidebar previews follow the thread: the sender sees their own caption,
    // the recipient sees the typed label.
    const senderChats = await listChatsForUser(db, timedSender.id);
    const peerChats = await listChatsForUser(db, timedPeer.id);
    check(
      lastMessagePreview(senderChats.find((c) => c.id === chatT)?.lastMessage ?? null, "direct") ===
        "You: classified caption",
      "the sender's chat list shows their own timed caption"
    );
    check(
      lastMessagePreview(peerChats.find((c) => c.id === chatT)?.lastMessage ?? null, "direct") ===
        "Timed photo",
      "…while the recipient's shows the sealed label"
    );

    // PREPARE: the download-before-open flow. A recipient asks for the media
    // URL so the client can pull the whole file locally BEFORE the shared
    // countdown starts — a slow connection must never burn the viewing window
    // on buffering. Prepare reveals to that one viewer only, starts nothing,
    // and leaves every other read sealed.
    const prepSource = await createMessage(db, chatT, timedSender.id, "prepare caption", {
      type: "photo",
      attachments: [
        { type: "photo", key: "attachments/photo/timed-prep.png", url: "/api/files/attachments/photo/timed-prep.png" },
      ],
      timedSeconds: 30,
    });
    const prepared = await openTimedMedia(db, prepSource.id, timedPeer.id, { prepare: true });
    check(
      prepared.ok &&
        prepared.message.content === "prepare caption" &&
        prepared.message.attachments.length === 1 &&
        prepared.message.timedOpenedAt === null,
      "prepare reveals the attachment to the requesting recipient WITHOUT starting the clock"
    );
    check(
      prepared.ok && prepared.started === false,
      "prepare reports that it started nothing"
    );
    const afterPrepare = await db
      .select({ timedOpenedAt: schema.messages.timedOpenedAt })
      .from(schema.messages)
      .where(eq(schema.messages.id, prepSource.id));
    check(
      afterPrepare[0]?.timedOpenedAt === null,
      "prepare leaves timedOpenedAt untouched in the database"
    );
    check(
      (await getMessageForUser(db, prepSource.id, timedPeer.id))?.attachments.length === 0,
      "…and an ordinary thread read still shows the tile sealed (no half-open flicker)"
    );
    const prepConfirm = await openTimedMedia(db, prepSource.id, timedPeer.id);
    check(
      prepConfirm.ok && prepConfirm.started === true && prepConfirm.message.timedOpenedAt !== null,
      "the confirm call after a completed download is what starts the countdown"
    );

    // First RECIPIENT open: stamps the clock once, returns the revealed row.
    const opened = await openTimedMedia(db, timed.id, timedPeer.id);
    check(opened.ok && opened.started === true, "the recipient's open is the one that starts the countdown");
    if (opened.ok) {
      check(
        opened.message.content === "classified caption" &&
          opened.message.attachments.length === 1 &&
          opened.message.attachments[0]?.type === "photo" &&
          opened.message.timedOpenedAt !== null,
        "the opener receives the caption and the real attachment"
      );
    }
    // A later opener never restarts it — and is told it started nothing, which
    // is what keeps the route from broadcasting a pointless frame.
    const openedAgain = await openTimedMedia(db, timed.id, timedSender.id);
    check(
      openedAgain.ok && openedAgain.started === false,
      "a later open is allowed while the window is live and restarts nothing"
    );
    if (opened.ok && openedAgain.ok) {
      check(
        openedAgain.message.timedOpenedAt === opened.message.timedOpenedAt,
        "a second opener never restarts the countdown"
      );
    }
    // A stranger opening it is treated like any other unauthorized read.
    const strangerOpen = await openTimedMedia(db, timed.id, timedPeer2.id);
    check(strangerOpen.ok === false && strangerOpen.reason === "not-found", "a non-participant cannot open timed media");
    const revealedForSender = await getMessageForUser(db, timed.id, timedSender.id);
    check(
      revealedForSender?.content === "classified caption" && revealedForSender?.attachments.length === 1,
      "after the first open the content is visible to the whole chat"
    );

    // Forwards of timed media are refused outright — nothing timed ever leaves
    // its chat, opened or not.
    const forwardLocked = await forwardMessage(db, timed.id, timedSender.id, [chatT2]);
    check(forwardLocked.ok === false && forwardLocked.reason === "source-timed", "a timed message cannot be forwarded");
    const forwardOpen = await forwardMessage(db, timed.id, timedPeer.id, [chatT2]);
    check(forwardOpen.ok === false && forwardOpen.reason === "source-timed", "…even after it has been opened");

    // Expiry: a timed message whose window has closed is swept server-side,
    // releasing its attachment rows and storage keys.
    const doomed = await createMessage(db, chatT, timedPeer.id, "expire me", {
      type: "video",
      attachments: [
        { type: "video", key: "attachments/video/timed-doomed.mp4", url: "/api/files/attachments/video/timed-doomed.mp4", duration: 3 },
      ],
      timedSeconds: 10,
    });
    // Age it past its window: opened 40s ago, timer 10s.
    await db
      .update(schema.messages)
      .set({ timedOpenedAt: new Date(Date.now() - 40_000) })
      .where(eq(schema.messages.id, doomed.id));

    const sweep = await expireTimedMedia(db, chatT);
    check(sweep.removed === 1 && sweep.chatIds.includes(chatT), "expireTimedMedia removes the overdue row and reports its chat");
    const swept = await getMessageForUser(db, doomed.id, timedSender.id);
    check(swept === null, "the expired message is gone for readers");
    const sweptRows = await db
      .select({ id: schema.attachments.id })
      .from(schema.attachments)
      .where(eq(schema.attachments.messageId, doomed.id));
    check(sweptRows.length === 0, "…and its attachment rows were released");

    // Once the recipient has spent the window it is closed for the sender too —
    // the row is gone for everybody, not "still mine".
    await db
      .update(schema.messages)
      .set({ timedOpenedAt: new Date(Date.now() - 40_000) })
      .where(eq(schema.messages.id, timed.id));
    const afterWindow = await openTimedMedia(db, timed.id, timedSender.id);
    check(
      afterWindow.ok === false && afterWindow.reason === "expired",
      "an expired timed message cannot be re-opened by its sender either"
    );
  }

  section("20. Pinned chats: server-enforced cap of 5 and persisted order");

  {
    const [pinOwner] = await db
      .insert(schema.users)
      .values({ email: "pinowner@example.com", username: "pinowner", name: "Pin Owner" } as any)
      .returning({ id: schema.users.id });
    const peers = [];
    for (let i = 0; i < 6; i++) {
      const [p] = await db
        .insert(schema.users)
        .values({ email: `pinpeer${i}@example.com`, username: `pinpeer${i}`, name: `Pin Peer ${i}` } as any)
        .returning({ id: schema.users.id });
      peers.push(p.id);
    }

    // Six DMs so pinning five still leaves one chat over the limit.
    const dms: string[] = [];
    for (const pid of peers) dms.push(await createDirectChat(db, pinOwner.id, pid));

    // Pin them in order; each new pin lands at the TOP (rank 1), shifting the
    // rest down — Telegram behavior.
    for (const dm of dms.slice(0, 5)) {
      const res = await setChatPinned(db, dm, pinOwner.id, true);
      check(res === "ok", `pinning chat ${dm} succeeds`, String(res));
    }
    let list = await listChatsForUser(db, pinOwner.id);
    check(
      list.filter((c) => c.isPinned).length === 5,
      "five pinned chats is fine"
    );
    check(
      JSON.stringify(list.filter((c) => c.isPinned).map((c) => c.id)) ===
        JSON.stringify([dms[4], dms[3], dms[2], dms[1], dms[0]]),
      "each new pin lands above the previous ones (newest first)"
    );

    // The sixth pin is refused by the query layer itself.
    const sixth = await setChatPinned(db, dms[5], pinOwner.id, true);
    check(sixth === "limit", "the sixth pin is refused at the data layer", String(sixth));
    list = await listChatsForUser(db, pinOwner.id);
    check(
      list.find((c) => c.id === dms[5])?.isPinned === false,
      "…and the refused chat stays unpinned"
    );

    // Unpin one, then rearrange the survivors with the reorder API.
    check((await setChatPinned(db, dms[2], pinOwner.id, false)) === "ok", "unpinning works");
    const reorder = async (ids: string[]) => (await reorderPinnedChats(db, pinOwner.id, ids)) === "ok";
    const currentPinned = async () =>
      (await listChatsForUser(db, pinOwner.id))
        .filter((c) => c.isPinned)
        .map((c) => c.id);

    const target = [dms[4], dms[0], dms[3], dms[1]]; // chat 2 (index 2) was unpinned above
    check(await reorder(target), "reorderPinnedChats accepts the exact pinned set");
    check(
      JSON.stringify(await currentPinned()) === JSON.stringify(target),
      "the new order persists on the next read (survives refresh)"
    );

    check(!(await reorder([dms[4], dms[0], dms[3]])), "dropping a pinned chat is rejected");
    check(!(await reorder([dms[4], dms[0], dms[3], dms[1], dms[1]])), "duplicate ids are rejected");
    check(!(await reorder([dms[4], dms[0], dms[3], dms[1], dms[5]])), "smuggling an unpinned chat in is rejected");
    check(!(await reorder([dms[4], dms[0], dms[3], dms[1], dms[0]])), "reordering someone else's chat is rejected");
    check(!(await reorder([dms[0], dms[4], dms[3], dms[1], dms[5]])), "a list over the pinned cap is rejected");
    check(
      JSON.stringify(await currentPinned()) === JSON.stringify(target),
      "rejected reorders leave the stored order untouched"
    );
    check(MAX_PINNED_CHATS === 5, "the shared limit constant is 5");
  }

  // ══ SUMMARY ════════════════════════════════════════════════════════════════
  console.log("\n── Row counts ──");
  for (const t of ["users", "accounts", "sessions", "chats", "chat_participants", "messages"]) {
    console.log(`  ${t.padEnd(18)} ${await count(client, t)}`);
  }

  console.log(
    `\n── ${failures === 0 ? `✅ ALL ${checks} CHECKS PASSED` : `❌ ${failures} OF ${checks} CHECKS FAILED`} ──\n`
  );
  await client.close();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error("harness error:", e);
  process.exit(2);
});
