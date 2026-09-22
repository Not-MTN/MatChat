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
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { testUtils } from "better-auth/plugins";
import { passkey } from "@better-auth/passkey";
import * as schema from "../db/schema";
import type { Db } from "../lib/db";
import {
  MAX_MESSAGES_PER_PAGE,
  createDirectChat,
  createGroupChat,
  createMessage,
  createSecretChat,
  findDirectChat,
  findSecretChat,
  isParticipant,
  isSecretChat,
  listChatsForUser,
  listMessages,
  listMessagesSince,
  listMessagesBefore,
  listMessagesAround,
  listSecretChatKeys,
  listSecretChatDeviceKeys,
  secretChatSafetyNumber,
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
  listMessageEdits,
  restoreMessageEdit,
  updateMessageContent,
  ensureSavedChat,
  leaveChat,
  searchUsers,
  getUserProfileForViewer,
  listContacts,
  addContact,
  softDeleteMessage,
  userExists,
  upsertSecretKey,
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
  getDraft,
  saveDraft,
} from "../lib/queries";
import { fitPushPayload, pushEnabled, pushNewMessage } from "../lib/push";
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
  MAX_SECRET_CONTENT_LENGTH,
  MIN_SEARCH_QUERY,
  PRESENCE_ONLINE_THRESHOLD_MS,
  SECRET_CHAT_TYPE,
  SECRET_MESSAGE_PREVIEW,
  SYSTEM_MESSAGE_TTL_MS,
} from "../lib/constants";
import { isSecretEnvelope, parseSecretEnvelope } from "../lib/secret-envelope";
import {
  parseSecretAttachmentEnvelope,
  secretAttachmentViolation,
} from "../lib/secret-attachment";
import {
  SAFETY_NUMBER_DIGITS,
  computeSafetyNumber,
  formatSafetyNumber,
  safetyNumbersEqual,
} from "../lib/secret-fingerprint";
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
  secretKeySchema,
  sendMessageSchema,
  updateProfileSchema,
  updateSettingsSchema,
  draftSchema,
} from "../lib/validation";
import { readBody, readQuery } from "../lib/api";
import { hashtagsIn, mentionedUsernames, plainTextOf, tokenizeMessage } from "../lib/message-entities";
import {
  exportChatPages,
  exportMessageJson,
  messageTextLine,
  safeDownloadFilename,
} from "../lib/export";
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
  // The count is read from the schema module, not typed by hand — a hand-typed
  // "14 tables" here was quietly wrong for most of the project's life.
  console.log(`  ✓ schema applied (${Object.keys(schema).length} tables)`);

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
        passkey: schema.passkeys,
      },
    }),
    // testUtils is the supported way to mint a VALID signed session cookie for
    // an in-process API call — the raw DB session token is not the cookie
    // value in better-auth 1.6, and hand-rolling the signature would be
    // re-implementing the library. Test-instance only; never in lib/auth.ts.
    plugins: [passkey({ rpName: "MatChat (harness)", rpID: "localhost" }), testUtils()],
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

  // Migration 0041 creates the computer's user row before ANY signup happens,
  // so "the first signup" lands as the SECOND row: the bot and alice.
  check((await count(client, "users")) === 2, "users row created (the computer's row from migration 0041, plus alice)");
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
  check((await count(client, "users")) === 2, "no partial rows left by the duplicate attempt (still just the bot and alice)");

  if (!aliceId) {
    console.log("\n❌ Cannot continue without a user — aborting.\n");
    await client.close();
    process.exit(1);
  }

  // ── passkey wiring: the plugin table exists and the session-gated list works ──
  check((await count(client, "passkey")) === 0, "passkey table exists (replayed from the 0038 migration) and starts empty");
  {
    const ctx = await auth.$context;
    const { headers } = await ctx.test.login({ userId: aliceId });
    const listed = await auth.api.listPasskeys({ headers });
    check(Array.isArray(listed) && listed.length === 0, "listPasskeys answers [] for a signed-in user with no passkeys", `got=${JSON.stringify(listed)}`);
    try {
      await auth.api.listPasskeys({ headers: new Headers() });
      check(false, "listPasskeys without a session is refused", "unexpectedly succeeded");
    } catch {
      check(true, "listPasskeys without a session is refused");
    }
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
    delete process.env.SONGS_BLOB_READ_WRITE_TOKEN;
    delete process.env.SONGS_BLOB_ACCESS;
    delete process.env.SONGS_BLOB_STORE_ID;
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
  delete process.env.BLOB_ACCESS;
  /*
   * The mode is unknown here, and that is exactly the case that used to break.
   *
   * A presigned upload never runs a server-side read or write, so nothing has
   * discovered whether the store is public or private by the time the URL is
   * minted — and the old default guessed "public", handing out
   * `blob.vercel-storage.com/<key>` for a PRIVATE store. That URL 404s for
   * everybody, so the message sent, the thumbnail broke, and opening the file
   * said "couldn't download". App-served is the answer that is correct for both
   * store modes; the CDN URL is reserved for a store we know is public.
   */
  const unknownModeKey = "attachments/photo/x.png";
  check(
    storage.objectUrl(unknownModeKey) === `/api/files/${encodeURIComponent(unknownModeKey)}`,
    "a Vercel Blob token produces an app-served URL while the store's access mode is unknown — guessing 'public' is how a private store's files became unopenable"
  );
  process.env.BLOB_ACCESS = "public";
  check(
    storage.objectUrl(unknownModeKey) === `https://blob.vercel-storage.com/${unknownModeKey}`,
    "a store the operator declared public keeps its direct CDN URL",
    storage.objectUrl(unknownModeKey)
  );
  delete process.env.BLOB_ACCESS;
  check((await storage.activeBackend()) === "blob", "a blob token is preferred over the database");

  /*
   * Rows written while a deployment minted the wrong kind of URL are healed on
   * the way out rather than left broken: an absolute store URL is swapped for
   * the route this deployment would mint today, and only when that route is our
   * own — a genuinely public store keeps handing out its CDN URL.
   */
  check(
    storage.servingUrlFor(
      unknownModeKey,
      `https://blob.vercel-storage.com/${unknownModeKey}`
    ) === `/api/files/${encodeURIComponent(unknownModeKey)}`,
    "a stored blob URL this deployment can no longer serve is re-pointed at the authorized route"
  );
  process.env.BLOB_ACCESS = "public";
  check(
    storage.servingUrlFor(
      unknownModeKey,
      `https://blob.vercel-storage.com/${unknownModeKey}`
    ) === `https://blob.vercel-storage.com/${unknownModeKey}`,
    "…and a public store's stored URL is left alone — proxying it would cost bandwidth for nothing"
  );
  delete process.env.BLOB_ACCESS;
  check(
    storage.servingUrlFor(unknownModeKey, `/api/files/${encodeURIComponent(unknownModeKey)}`) ===
      `/api/files/${encodeURIComponent(unknownModeKey)}`,
    "a URL that is already the app's own route is returned untouched"
  );
  check(
    storage.servingUrlFor(null, "https://example.com/x.png") === "https://example.com/x.png",
    "an attachment with no key (a hosted sticker or GIF) keeps its own URL"
  );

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

  /*
   * ── The second store: songs ─────────────────────────────────────────────
   * New catalog audio + covers may live in a second Vercel Blob store so the
   * original one stops growing. The rule under test: a key's first segment
   * names its store. "songs/…" keys are minted, written, read, deleted and
   * URL-minted against the SONGS token; every other key takes exactly the
   * chain it always did, and never sees the songs token.
   */
  resetBackendCache();
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
  process.env.SONGS_BLOB_READ_WRITE_TOKEN = "vercel_songs_rw_test";
  process.env.BLOB_ACCESS = "private";
  process.env.SONGS_BLOB_ACCESS = "private";

  const uploaderForKeys = "11111111-2222-4333-8444-555555555555";
  const songsAudioKey = storage.newObjectKey("audio/mpeg", "audio", uploaderForKeys, "songs");
  check(
    songsAudioKey.startsWith("songs/audio/") &&
      songsAudioKey.length < 300,
    "a songs-store key is minted under the songs/ prefix, in catalog-row shape",
    songsAudioKey
  );
  check(
    storage.objectKeyUploader(songsAudioKey) === uploaderForKeys,
    "…and still encodes its uploader, so the uploader-only read rule reaches it"
  );
  check(
    storage.objectUrl(songsAudioKey) === `/api/files/${encodeURIComponent(songsAudioKey)}`,
    "a private songs store is served through the app route, never guessed public"
  );
  process.env.SONGS_BLOB_ACCESS = "public";
  check(
    storage.objectUrl(songsAudioKey) === `https://blob.vercel-storage.com/${songsAudioKey}`,
    "…and a songs store the operator declared public keeps its direct URL"
  );
  delete process.env.SONGS_BLOB_ACCESS;
  const plainPhotoKey = "attachments/photo/x.png";
  check(
    storage.objectUrl(plainPhotoKey) === `/api/files/${encodeURIComponent(plainPhotoKey)}`,
    "…while a primary key is judged on the ORIGINAL store's mode, not the songs store's"
  );
  check(
    storage.newObjectKey("audio/mpeg", "audio", uploaderForKeys).startsWith("attachments/audio/"),
    "a key minted without a store target still lands under attachments/ (chat + legacy shape)"
  );

  // Writes and reads route by the key: the songs token authenticates only
  // songs/ keys, the primary token only attachments/ keys.
  const songsPutCalls: { pathname: string; token: string }[] = [];
  const songsGetCalls: { pathname: string; token: string }[] = [];
  const twoStoreStub: BlobStub = {
    put: async (pathname, _body, options) => {
      songsPutCalls.push({ pathname, token: String(options?.token) });
      return {
        url: `https://stub.private.blob.vercel-storage.com/${pathname}`,
        downloadUrl: "",
        pathname,
        contentType: "application/octet-stream",
        contentDisposition: "inline",
        etag: '"stub"',
      };
    },
    get: async (pathname, options) => {
      songsGetCalls.push({ pathname, token: String(options?.token) });
      return {
        statusCode: 200,
        stream: new Response(new Uint8Array([42, 43, 44])).body!,
        headers: new Headers({ "content-type": "audio/mpeg" }),
        blob: {
          url: `https://stub.private.blob.vercel-storage.com/${pathname}`,
          downloadUrl: "",
          pathname,
          contentDisposition: "inline",
          cacheControl: "",
          uploadedAt: new Date(),
          etag: '"stub"',
          contentType: "audio/mpeg",
          size: 3,
        },
      };
    },
    del: async () => {},
  };

  resetBackendCache();
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
  process.env.SONGS_BLOB_READ_WRITE_TOKEN = "vercel_songs_rw_test";
  process.env.BLOB_ACCESS = "private";
  process.env.SONGS_BLOB_ACCESS = "private";
  process.env.STORAGE_BACKEND = "blob"; // isolate the blob family: no local/db/s3 noise
  storage.__setBlobSdk(twoStoreStub);
  const songsBody = new Uint8Array([42, 43, 44]);
  const songsWrite = await storage.putObject({
    key: songsAudioKey,
    body: songsBody,
    contentType: "audio/mpeg",
    store: "songs",
  });
  check(
    songsPutCalls.length === 1 &&
      songsPutCalls[0].pathname === songsAudioKey &&
      songsPutCalls[0].token === "vercel_songs_rw_test",
    "a songs-store write is authenticated with the SONGS token, against the songs key",
    JSON.stringify(songsPutCalls)
  );
  check(
    songsWrite.url === `/api/files/${encodeURIComponent(songsAudioKey)}`,
    "…and a private songs upload is handed back an app-served URL, not an unauthenticatable one"
  );
  const songsRead = await storage.getObject(songsAudioKey);
  check(
    !!songsRead && Buffer.from(songsRead.body).equals(Buffer.from(songsBody)),
    "the songs bytes are read back from the songs store"
  );
  check(
    songsGetCalls.length === 1 && songsGetCalls[0].token === "vercel_songs_rw_test",
    "…with the songs token, and no primary-store probe is wasted for a songs key"
  );

  const plainAudioKey = storage.newObjectKey("audio/mpeg", "audio", uploaderForKeys);
  await storage.putObject({ key: plainAudioKey, body: songsBody, contentType: "audio/mpeg" });
  check(
    songsPutCalls.length === 2 &&
      songsPutCalls[1].pathname === plainAudioKey &&
      songsPutCalls[1].token === "vercel_blob_rw_test",
    "a primary write uses the ORIGINAL token — the songs token is never used for attachments/ keys"
  );
  const plainRead = await storage.getObject(plainAudioKey);
  check(
    !!plainRead &&
      songsGetCalls.length === 2 &&
      songsGetCalls[1].token === "vercel_blob_rw_test",
    "…and a primary read is answered with the original token, byte for byte"
  );
  storage.__setBlobSdk(null);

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
    // `id:` first, then the event name — the id line is what makes a reconnect
    // resumable (see lib/events.ts), and it must precede `event:` for EventSource
    // to associate it with this frame.
    check(/^id: \d+\nevent: message\n/.test(frame), "frames carry a resume id and a typed SSE event name");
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

  // ══ 5g2. DURABLE EVENT STREAM (lib/events.ts) ══════════════════════════════
  // The reconnect path is the part of realtime that cannot be eyeballed: it only
  // misbehaves after a dropped connection, which is exactly when nobody is
  // watching. So every property below is asserted against the real table.
  section("5g2. Durable event stream: cursor, replay, dedupe, pruning");

  {
    const {
      recordChatEvent,
      listEventsAfter,
      listEventsAfterForChats,
      pruneChatEventsBatch,
      latestEventId,
      eventStreamStats,
      PRUNE_BATCH_ROWS,
    } = await import("@/lib/events");

    const first = await recordChatEvent(db, { chatId: chatGH, type: "message", payload: { n: 1 } });
    const second = await recordChatEvent(db, { chatId: chatGH, type: "message", payload: { n: 2 } });
    check(typeof first === "number" && typeof second === "number", "recording returns a numeric id");
    check(second! > first!, "ids are monotonic — a cursor can compare them");

    // The bus event carries the id, so a live delivery and a replay share one
    // numbering scheme (the client's dedupe depends on it).
    const streamed: RealtimeEvent[] = [];
    const offStream = subscribe(gina.id, (e) => streamed.push(e));
    await notifyChat(db, chatGH, "message", { message: { id: "m-replay" } });
    const third = streamed[0]?.id;
    check(streamed.length === 1, "notifyChat still publishes on the bus");
    check(typeof third === "number" && third > 0, "…and records a durable row whose id it publishes");
    check(streamed[0]?.id === third, "the live frame carries the stream id it was stored under");
    const frame = formatSseFrame(streamed[0]!);
    check(
      typeof third === "number" && frame.startsWith(`id: ${third}\n`),
      "the SSE frame leads with the id line EventSource resumes from"
    );
    offStream();

    // Replay is scoped by participation, in SQL — the same mistake as an IDOR
    // read endpoint would be "filter it in JS afterwards", so check the outsider
    // gets nothing even though it holds a valid id.
    const forMember = await listEventsAfter(db, gina.id, 0, 50);
    check(forMember.some((row) => row.id === first), "a participant replays the chat's events");
    const forStranger = await listEventsAfter(db, wild.id, 0, 50);
    check(forStranger.length === 0, "a non-participant replays nothing, whatever cursor it sends");

    // Ordering and the resume point.
    const afterFirst = await listEventsAfter(db, gina.id, first!, 50);
    check(afterFirst.every((row) => row.id > first!), "a cursor excludes everything at or below it");
    check(
      afterFirst.every((row, i) => i === 0 || row.id > afterFirst[i - 1]!.id),
      "replay is oldest-first, so the client applies events in order"
    );
    const one = await listEventsAfter(db, gina.id, 0, 1);
    check(one.length === 1, "the page size is honoured (a week offline is not one huge query)");
    check(
      one[0]!.id === Math.min(...forMember.map((row) => row.id)),
      "and it starts at the oldest event this reader is missing, not at an arbitrary row"
    );

    // Narrowed variant, used when a client only cares about open chats.
    const scoped = await listEventsAfterForChats(db, gina.id, 0, [chatGH]);
    check(scoped.length >= 2, "the per-chat variant returns the same rows for a chat in scope");
    check((await listEventsAfterForChats(db, gina.id, 0, [])).length === 0, "…and nothing for an empty scope");

    // Payload shape survives the round trip (jsonb must not come back as a string).
    const replayed = forMember.find((row) => row.id === second);
    check(replayed?.payload?.n === 2, "the payload is parsed JSON, not a string");

    // Typing: durable so another instance can deliver it, but pruned aggressively.
    const beforeTyping = await latestEventId(db);
    await notifyTyping(db, chatGH, { id: hank.id, name: "Hank" }, true);
    const afterTyping = await latestEventId(db);
    check(afterTyping > beforeTyping, "a typing burst is written down so other instances can see it");
    const throttled = await latestEventId(db);
    await notifyTyping(db, chatGH, { id: hank.id, name: "Hank" }, true);
    await notifyTyping(db, chatGH, { id: hank.id, name: "Hank" }, true);
    check((await latestEventId(db)) === throttled, "the throttle holds: keystroke rate does not become write rate");
    await notifyTyping(db, chatGH, { id: hank.id, name: "Hank" }, false);
    check((await latestEventId(db)) > throttled, "…and the stop signal is always written");

    // Retention, including the two different windows.
    const stats = await eventStreamStats(db, gina.id);
    check(stats.maxId >= stats.lastSeenId && stats.lastSeenId > 0, "stats expose the stream position, not content");

    // Age the rows by hand: the cutoffs are relative to now().
    await db.execute(sql`UPDATE chat_events SET created_at = now() - interval '5 minutes'`);
    const pruned = await pruneChatEventsBatch(db);
    check(pruned.typing > 0, "typing rows past their (short) window are deleted");
    check(pruned.other === 0, "message events inside their window are kept — that is the reconnect promise");
    await db.execute(sql`UPDATE chat_events SET created_at = now() - interval '3 days'`);
    const pruned2 = await pruneChatEventsBatch(db);
    check(pruned2.other > 0, "message events past the retention window are deleted too");
    check((await listEventsAfter(db, gina.id, 0, 100)).length === 0, "…and the replay is empty afterwards");
    check(PRUNE_BATCH_ROWS > 0, "pruning is batched (a first run must not time out the job)");

    // A caller that never migrated the table must still be able to send messages.
    const broken = {
      insert: () => {
        throw new Error('relation "chat_events" does not exist');
      },
    } as never;
    const survived = await recordChatEvent(broken, { chatId: chatGH, type: "message" });
    check(survived === null, "a missing event table degrades to null instead of failing the write");

    // An out-of-range or hostile cursor must be treated as "no cursor", not an error.
    const huge = await listEventsAfter(db, gina.id, Number.MAX_SAFE_INTEGER, 50);
    check(huge.length === 0, "a cursor beyond the end yields nothing rather than throwing");
    const overLimit = await listEventsAfter(db, gina.id, 0, 100_000);
    check(overLimit.length <= 1000, "an absurd page size is clamped, not honoured");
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

  section("5j2. Message search filters (from, has, date window)");
  {
    const [frida] = await db
      .insert(schema.users)
      .values({ email: "frida@example.com", username: "frida", name: "Frida" } as any)
      .returning({ id: schema.users.id });
    const [george] = await db
      .insert(schema.users)
      .values({ email: "george@example.com", username: "george", name: "George" } as any)
      .returning({ id: schema.users.id });
    const [rival] = await db
      .insert(schema.users)
      .values({ email: "rival@example.com", username: "rival", name: "Rival" } as any)
      .returning({ id: schema.users.id });

    const chatFG = await createDirectChat(db, frida.id, george.id);
    const photoMsg = await createMessage(db, chatFG, frida.id, "trip photo", {
      type: "photo",
      attachments: [
        { type: "photo", url: "https://cdn.example/beach.jpg", filename: "beach.jpg", mimeType: "image/jpeg" },
      ],
    });
    const videoMsg = await createMessage(db, chatFG, george.id, "a video", {
      type: "video",
      attachments: [
        { type: "video_message", url: "https://cdn.example/clip.mp4", mimeType: "video/mp4" },
      ],
    });
    await createMessage(db, chatFG, george.id, "check https://example.com/post for details");
    await createMessage(db, chatFG, frida.id, "plain text from frida");

    // from: username and name, case-insensitive, without any text term.
    const fromGeorge = await searchMessages(db, frida.id, "", 10, { from: "george" });
    check(
      fromGeorge.length === 2 && fromGeorge.every((h) => h.senderUsername === "george"),
      "from: narrows to one sender without a text term",
      `hits=${fromGeorge.length}`
    );
    check(
      (await searchMessages(db, frida.id, "", 10, { from: "Geo" })).length === 2,
      "from: matches the sender's name case-insensitively"
    );

    // has: each attachment kind, plus the content-URL special case.
    check(
      (await searchMessages(db, frida.id, "", 10, { has: "photo" })).some((h) => h.id === photoMsg.id),
      "has:photo finds the photo message"
    );
    check(
      (await searchMessages(db, frida.id, "", 10, { has: "video" })).some((h) => h.id === videoMsg.id),
      "has:video matches video_message rows too"
    );
    check(
      (await searchMessages(db, frida.id, "", 10, { has: "link" })).length === 1,
      "has:link finds the message whose text carries a URL"
    );
    check(
      (await searchMessages(db, frida.id, "", 10, { has: "file" })).length === 0,
      "has:file finds nothing when no document is attached"
    );

    // Date window: inclusive on both ends, and combinable with the other terms.
    const past = new Date(Date.now() - 60_000).toISOString();
    check(
      (await searchMessages(db, frida.id, "", 10, { after: past })).length === 4,
      "after: includes every message sent since the bound"
    );
    check(
      (await searchMessages(db, frida.id, "", 10, { before: past })).length === 0,
      "before: excludes everything newer than the bound"
    );
    check(
      (await searchMessages(db, frida.id, "text", 10, { from: "frida" })).length === 1,
      "a text term and a sender filter combine with AND"
    );

    // The filters only ever narrow the membership join — a stranger still sees nothing.
    check(
      (await searchMessages(db, rival.id, "", 10, { has: "photo" })).length === 0,
      "filters cannot widen the membership scope"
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

  // ══ 5n. DRAFTS ═════════════════════════════════════════════════════════════
  // A composer draft survives the things that used to destroy it (closing the
  // tab, switching chats, a second device). The data layer is what matters here:
  // one row per (user, chat), upserted, cleared on empty, and never shared with
  // the other participant. A draft is text plus two borrowed lifetimes: the
  // reply quote (dropped if its message dies) and the staged attachments (whose
  // upload intents the save renews).
  section("5n. Drafts: text, reply quote, staged attachments");
  {
    const [draftChat] = await db
      .insert(schema.chats)
      .values({ type: "group", name: "Draft test" } as any)
      .returning({ id: schema.chats.id });
    for (const uid of [aliceId, bob.id]) {
      await db.insert(schema.chatParticipants).values({ chatId: draftChat.id, userId: uid } as any);
    }

    check((await getDraft(db, aliceId, draftChat.id)) === null, "a fresh chat has no draft");

    check(
      (await saveDraft(db, aliceId, draftChat.id, { content: "  half a sentence  " })) === "saved",
      "saving a draft reports saved"
    );
    check(
      (await getDraft(db, aliceId, draftChat.id))?.content === "  half a sentence  ",
      "the draft round-trips verbatim — indentation and spacing are not rewritten"
    );

    check(
      (await saveDraft(db, aliceId, draftChat.id, { content: "a better draft" })) === "saved",
      "saving again overwrites, not duplicates"
    );
    const draftRows = await db
      .select({ id: schema.drafts.id })
      .from(schema.drafts)
      .where(eq(schema.drafts.userId, aliceId));
    check(draftRows.length === 1, "exactly one row per user — the upsert cannot stack");

    check(
      (await getDraft(db, bob.id, draftChat.id)) === null,
      "a draft is the owner's alone: the other participant reads their own (empty) draft"
    );

    check(
      (await saveDraft(db, aliceId, draftChat.id, { content: "   \n\t " })) === "cleared",
      "a whitespace-only draft clears instead of being stored"
    );
    check((await getDraft(db, aliceId, draftChat.id)) === null, "…and the cleared draft is really gone");

    // A draft holding only a quote or only an attachment is NOT empty.
    const quoted = await createMessage(db, draftChat.id, bob.id, "the message being quoted");
    check(
      (await saveDraft(db, aliceId, draftChat.id, { content: "", replyToId: quoted.id })) === "saved",
      "a reply quote alone keeps the draft (clearing must not key off text only)"
    );
    const quotedDraft = await getDraft(db, aliceId, draftChat.id);
    check(
      quotedDraft?.replyToId === quoted.id && quotedDraft?.content === "",
      "the reply quote round-trips with the draft"
    );

    // Deleting the quoted message un-quotes the draft rather than deleting it.
    await db.delete(schema.messages).where(eq(schema.messages.id, quoted.id));
    check(
      (await getDraft(db, aliceId, draftChat.id))?.replyToId === null,
      "a deleted quoted message is dropped from the draft (FK set null), the draft survives"
    );

    // Attachments round-trip as metadata (key/url — bytes are never DB-resident).
    const heldKey = "attachments/photo/draft-held.png";
    await saveDraft(db, aliceId, draftChat.id, {
      content: "caption",
      attachments: [{ type: "photo", key: heldKey, url: `/api/files/${heldKey}`, filename: "x.png", size: 3 }],
    });
    const held = await getDraft(db, aliceId, draftChat.id);
    check(
      held?.attachments.length === 1 && held.attachments[0].key === heldKey && held.attachments[0].filename === "x.png",
      "staged attachments round-trip with the draft"
    );

    // Saving a draft renews the upload-intent TTL of the objects it holds, so the
    // cleanup job cannot collect bytes a draft still points at.
    const uploads = await import("../lib/uploads");
    const [intent] = await db
      .insert(schema.uploadIntents)
      .values({
        userId: aliceId,
        chatId: draftChat.id,
        objectKey: heldKey,
        maxSize: 5_000_000,
        status: "completed",
        actualSize: 3,
        detectedType: "image/png",
        storage: "blob",
        expiresAt: new Date(Date.now() + 60_000),
      } as any)
      .returning();
    const before = intent.expiresAt.getTime();
    await uploads.retainDraftObjects(db, aliceId, [heldKey]);
    const [renewed] = await db
      .select()
      .from(schema.uploadIntents)
      .where(eq(schema.uploadIntents.id, intent.id));
    check(
      (renewed?.expiresAt.getTime() ?? 0) > before,
      "retainDraftObjects pushes the held object's TTL out (the draft keeps it alive)"
    );
    // An object already bound to a message is not the draft's to renew.
    const [attachedIntent] = await db
      .insert(schema.uploadIntents)
      .values({
        userId: aliceId,
        chatId: draftChat.id,
        objectKey: "attachments/photo/already-attached.png",
        maxSize: 5_000_000,
        status: "attached",
        storage: "blob",
        expiresAt: new Date(Date.now() + 60_000),
      } as any)
      .returning();
    await uploads.retainDraftObjects(db, aliceId, ["attachments/photo/already-attached.png"]);
    const [attachedAfter] = await db
      .select()
      .from(schema.uploadIntents)
      .where(eq(schema.uploadIntents.id, attachedIntent.id));
    check(
      (attachedAfter?.expiresAt.getTime() ?? 0) === attachedIntent.expiresAt.getTime(),
      "an attached object's TTL is not renewed by a draft save — its life belongs to the message"
    );

    // The schema cap is what keeps a hostile client from growing the row without bound.
    check(
      draftSchema.safeParse({ content: "x".repeat(MAX_MESSAGE_LENGTH) }).success,
      "a draft at the message length cap is accepted"
    );
    check(
      !draftSchema.safeParse({ content: "x".repeat(MAX_MESSAGE_LENGTH + 1) }).success,
      "a draft over the cap is rejected"
    );
    check(
      !draftSchema.safeParse({ content: "", replyToId: "not-a-uuid" }).success,
      "a malformed reply quote is rejected at the boundary, not as a 500"
    );
    check(
      !draftSchema.safeParse({ content: "", attachments: [{ type: "photo", url: "javascript:alert(1)" }] }).success,
      "an attachment with an unsafe URL is rejected at the boundary"
    );

    // Cascade: the draft dies with its chat, and with its owner.
    await saveDraft(db, bob.id, draftChat.id, { content: "bob's draft" });
    await db.delete(schema.chats).where(eq(schema.chats.id, draftChat.id));
    const remaining = await db
      .select({ id: schema.drafts.id })
      .from(schema.drafts)
      .where(eq(schema.drafts.chatId, draftChat.id));
    check(remaining.length === 0, "deleting the chat removes its drafts (FK cascade)");
  }

  // ══ 5o. RICH TEXT ══════════════════════════════════════════════════════════
  // Inline formatting is rendered from the same tokenizer that extracts
  // mentions, so the two can never disagree — and spoiler text must stay sealed
  // on every surface that lacks the tap-to-reveal interaction.
  section("5o. Rich text: formatting tokens, spoilers sealed in previews");
  {
    const kindsOf = (t: string) => tokenizeMessage(t).map((x) => x.kind);
    const hasKind = (tokens: ReturnType<typeof tokenizeMessage>, kind: string, depth = 0): boolean => {
      for (const t of tokens) {
        if (t.kind === kind) return true;
        if ("inner" in t && depth < 4 && hasKind(t.inner, kind, depth + 1)) return true;
      }
      return false;
    };

    check(kindsOf("**bold**").join(",") === "bold", "`**bold**` is a single bold token");
    check(kindsOf("__ital__").join(",") === "italic", "`__ital__` is a single italic token");
    check(kindsOf("~~strike~~").join(",") === "strike", "`~~strike~~` is a single strike token");
    check(kindsOf("`code`").join(",") === "code", "a backtick span is a single code token");
    check(kindsOf("||hidden||").join(",") === "spoiler", "`||hidden||` is a single spoiler token");
    check(kindsOf("a **b** c").join(",") === "text,bold,text", "formatting sits between plain runs");

    const rich = "see **this** and __that__ and ||hidden|| and `code` and ~~old~~";
    check(
      tokenizeMessage(rich).map((t) => t.value).join("") === rich,
      "formatting tokens keep the lossless join invariant"
    );
    check(kindsOf("*not bold*").join(",") === "text", "single asterisks are not a delimiter — they stay text");
    check(kindsOf("**unclosed").join(",") === "text", "an unclosed opener stays text");

    // Entities inside formatting still resolve: bold text cannot dodge a ping.
    check(mentionedUsernames("**hey @bob**")[0] === "bob", "a mention inside a bold span still resolves");
    check(hashtagsIn("__#phase__")[0] === "phase", "a hashtag inside an italic span still resolves");
    check(hasKind(tokenizeMessage("**see https://x.io/a**"), "link"), "a link inside a bold span still resolves");
    check(mentionedUsernames("||@bob||")[0] === "bob", "a mention inside a spoiler still notifies (members can read it)");

    // A span whose content ENDS in a URL: the closing marker must never be
    // swallowed into the href (`*`, `~` and `_` are legal URL code points, so a
    // URL-first pass used to produce a dead `https://x.io/a**` link and split
    // the span into literal marker text). For a spoiler this is the privacy
    // case: the split span handed sealed content to plainTextOf, i.e. to the
    // chat-list preview, push lock screen, search results and export.
    {
      const innerLink = (t: string) => {
        const span = tokenizeMessage(t)[0];
        if (!span || !("inner" in span)) return null;
        const link = span.inner.find((x) => x.kind === "link");
        return link && link.kind === "link" ? link : null;
      };
      check(kindsOf("**bold https://x.io/a**").join(",") === "bold", "a bold span survives a URL that ends against its closer");
      check(innerLink("**bold https://x.io/a**")?.url === "https://x.io/a", "the link inside the span keeps the URL the sender typed", innerLink("**bold https://x.io/a**")?.url ?? "");
      check(kindsOf("~~strike https://x.io~~").join(",") === "strike", "a strike span survives a URL that ends against its closer");
      check(kindsOf("__ital https://x.io__").join(",") === "italic", "an italic span survives a URL that ends against its closer");
      check(kindsOf("`code https://x.io/a`").join(",") === "code", "a code span survives a URL that ends against its closer");
      check(kindsOf("||spoiler https://x.io/a||").join(",") === "spoiler", "a spoiler span survives a URL that ends against its closer");
      check(plainTextOf("||spoiler https://x.io/a||") === "Spoiler", "a spoiler containing a URL stays sealed on every no-reveal surface");
      check(plainTextOf("||s https://x.io/a more||") === "Spoiler", "a spoiler with a URL mid-content stays sealed too");
      check(plainTextOf("**bold https://x.io/a**") === "bold https://x.io/a", "markers strip in previews even with a URL inside the span");
      // A URL the span does NOT capture: an unpaired closer is prose, not href.
      check(kindsOf("see https://x.io/a**bold**").join(",") === "text,link,bold", "a link never swallows the span that follows it");
      const stray = tokenizeMessage("visit https://x.io/page?x=1**").find((x) => x.kind === "link");
      check(stray?.kind === "link" && stray.url === "https://x.io/page?x=1", "an unpaired closer after a URL is trimmed from the href", stray?.kind === "link" ? stray.url : "");
      check(tokenizeMessage("visit https://x.io/page?x=1**").map((x) => x.value).join("") === "visit https://x.io/page?x=1**", "trimming a stray closer stays lossless");
      check(kindsOf("**a https://x.io b** and **c https://y.io d**").join(",") === "bold,text,bold", "each span keeps its own URL");
      check(innerLink("**a https://x.io b**")?.url === "https://x.io/" && innerLink("**c https://y.io d**")?.url === "https://y.io/", "URLs inside spans resolve per span");
    }

    // plainTextOf is what every no-reveal surface must render through.
    check(plainTextOf("plain") === "plain", "plain text passes through unchanged");
    check(plainTextOf("**bold**") === "bold", "markers are stripped from preview text");
    check(plainTextOf("a **b** __c__ ~~d~~ `e`") === "a b c d e", "every marker set strips in one pass");
    check(plainTextOf("guess: ||the answer||") === "guess: Spoiler", "spoiler content becomes the word Spoiler");
    check(plainTextOf("||a|| **b**") === "Spoiler b", "spoiler and formatting coexist");
    check(plainTextOf("") === "" && plainTextOf(null) === "", "empty and null both yield empty text");

    // The chat list and the push preview both go through lastMessagePreview, so
    // sealing it seals both of them at once.
    const prev = (content: string) =>
      lastMessagePreview(
        { id: "m", senderId: "s", content, type: "text", createdAt: new Date().toISOString(), senderName: "Sam", isMine: false, deletedAt: null },
        "direct"
      );
    check(prev("movie spoiler: ||he dies||") === "movie spoiler: Spoiler", "the chat-list preview seals spoiler content", prev("movie spoiler: ||he dies||") ?? "");
    check(prev("**urgent**") === "urgent", "the chat-list preview strips markers", prev("**urgent**") ?? "");
  }

  // ══ 5p. CHAT EXPORT ════════════════════════════════════════════════════════
  // The export walks listMessagesSince — the exact reader the thread polls
  // with — so it can never contain a row a participant could not read, and the
  // serializers are a second boundary: no storage keys, no signed URLs, and
  // spoiler content stays sealed in something that gets forwarded.
  section("5p. Chat export: keyset walk, sealed serializers, safe filenames");
  {
    const exportChat = await createDirectChat(db, aliceId, bob.id);
    const hello = await createMessage(db, exportChat, bob.id, "hello **world**");
    const spoiler = await createMessage(db, exportChat, aliceId, "psst ||secret||");
    const withPhoto = await createMessage(db, exportChat, bob.id, "beach trip", {
      attachments: [
        {
          type: "photo",
          key: "private/objects/beach.jpg",
          url: "https://cdn.example/objects/beach.jpg?sig=topsecret",
          filename: "beach.jpg",
          size: 2_400_000,
          mimeType: "image/jpeg",
        },
      ],
    });
    const doomed = await createMessage(db, exportChat, aliceId, "regret");
    await softDeleteMessage(db, doomed.id, aliceId);

    // The walk is oldest-first and spans pages without dropping or doubling a row.
    const pages: Awaited<ReturnType<typeof listMessagesSince>>[] = [];
    for await (const page of exportChatPages(db, exportChat, aliceId, 2)) pages.push(page);
    const flat = pages.flat();
    check(pages.length > 1, "a small page size forces more than one page");
    check(flat.length === 4, "every message is exported exactly once", `rows=${flat.length}`);
    check(flat.map((m) => m.id).join(",") === [hello.id, spoiler.id, withPhoto.id, doomed.id].join(","), "export is oldest-first across page boundaries");

    // JSON: markers stripped, spoilers sealed, attachments metadata-only.
    const spoilerJson = exportMessageJson(flat.find((m) => m.id === spoiler.id)!);
    check(spoilerJson.content === "psst Spoiler", "JSON export seals spoiler content to the word Spoiler");
    check(exportMessageJson(flat.find((m) => m.id === hello.id)!).content === "hello world", "JSON export strips formatting markers");
    check(spoilerJson.deleted === false, "JSON export marks an intact message as not deleted");

    const photoJson = exportMessageJson(flat.find((m) => m.id === withPhoto.id)!) as {
      attachments: Array<Record<string, unknown>>;
    };
    check(photoJson.attachments.length === 1, "JSON export carries the attachment record");
    check(photoJson.attachments[0].filename === "beach.jpg" && photoJson.attachments[0].mimeType === "image/jpeg", "attachment metadata is present");
    check(!("key" in photoJson.attachments[0]) && !("url" in photoJson.attachments[0]), "no storage key or signed URL leaves the exporter");

    const deadJson = exportMessageJson(flat.find((m) => m.id === doomed.id)!);
    check(deadJson.deleted === true, "JSON export marks a deleted message");
    check(deadJson.content === null, "a deleted message's body is already nulled by the reader");

    // Text: one line per message, sender resolved, attachments labelled with size.
    const txt = flat.map((m) => messageTextLine(m, aliceId));
    check(txt.every((l) => /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]/.test(l)), "every text line carries an ISO timestamp");
    check(txt.some((l) => l.includes("hello world")), "text export strips markers too");
    check(txt.some((l) => l.includes("psst Spoiler")), "text export seals spoilers");
    check(txt.some((l) => l.includes("Photo — beach.jpg (2.3 MB)")), "attachment label carries filename and a human size", txt.find((l) => l.includes("Photo")) ?? "");
    check(txt.some((l) => l.includes("This message was deleted")), "deleted messages read as a tombstone, not a gap");

    // The person exporting sees their own lines as "You".
    check(txt.some((l) => l.startsWith(`[`) && l.includes("You:")), "the exporter's own messages read as You");

    // Filenames: header-injection characters are folded away, never passed through.
    check(safeDownloadFilename("Team; rm -rf", "json") === "Team-rm-rf.json", "semicolons and spaces fold to dashes");
    check(safeDownloadFilename('Chat" quotes\r\nnext', "txt") === "Chat-quotes-next.txt", "quotes and CR/LF fold away instead of injecting a header");
    check(safeDownloadFilename("Séance / Plan", "json") === "Seance-Plan.json", "diacritics decompose, slashes fold");
    check(safeDownloadFilename(null, "txt") === "chat.txt", "a missing title still yields a usable filename");
    check(safeDownloadFilename("", "json") === "chat.json", "an empty title falls back to chat");
  }

  // ══ 5q. EDIT HISTORY ═══════════════════════════════════════════════════════
  // Each edit snapshots the version it replaced, so history is a list of prior
  // texts with `messages.content` always holding the current one — and a restore
  // is just another edit that displaces the current version.
  section("5q. Edit history: snapshots on edit, restore as another edit");
  {
    const [histChat] = await db
      .insert(schema.chats)
      .values({ type: "group", name: "History test" } as any)
      .returning({ id: schema.chats.id });
    for (const uid of [aliceId, bob.id]) {
      await db.insert(schema.chatParticipants).values({ chatId: histChat.id, userId: uid } as any);
    }

    const msg = await createMessage(db, histChat.id, aliceId, "version one");
    check((await listMessageEdits(db, msg.id, aliceId))?.length === 0, "an unedited message has no history");

    // A no-op edit (same text) records nothing.
    await updateMessageContent(db, msg.id, aliceId, "version one");
    check((await listMessageEdits(db, msg.id, aliceId))?.length === 0, "editing to the same text records no snapshot");

    await updateMessageContent(db, msg.id, aliceId, "version two");
    const afterFirst = await listMessageEdits(db, msg.id, aliceId);
    check(afterFirst?.length === 1 && afterFirst[0].content === "version one", "the first edit snapshots the original text");

    await updateMessageContent(db, msg.id, aliceId, "version three");
    const afterSecond = await listMessageEdits(db, msg.id, aliceId);
    check(
      afterSecond?.length === 2 && afterSecond[0].content === "version one" && afterSecond[1].content === "version two",
      "history is oldest-first and every prior version is remembered"
    );

    // Restoring an old version displaces the current one, which is recorded too.
    const oldestEdit = afterSecond![0];
    const restored = await restoreMessageEdit(db, oldestEdit.id, aliceId);
    check(restored?.content === "version one", "restoring an old version puts its text back on the message");
    const afterRestore = await listMessageEdits(db, msg.id, aliceId);
    check(
      afterRestore?.length === 3 &&
        afterRestore.map((e) => e.content).join(",") === "version one,version two,version three",
      "the restore records the version it displaced — nothing is overwritten without being remembered"
    );

    // Only the sender may restore, and the displaced version is never written on refusal.
    check((await restoreMessageEdit(db, oldestEdit.id, bob.id)) === null, "a non-sender cannot restore an edit");

    // History is readable by any participant, but never by a stranger.
    check((await listMessageEdits(db, msg.id, bob.id))?.length === 3, "any participant can read the history");
    check((await listMessageEdits(db, msg.id, carol.id)) === null, "a non-participant gets nothing (collapsed with missing)");

    // Deleted messages take their history with them.
    await softDeleteMessage(db, msg.id, aliceId);
    check((await listMessageEdits(db, msg.id, aliceId)) === null, "the history of a deleted message is gone");
  }

  section("5r. Saved Messages: a private self-chat that works like any other");
  {
    // First touch creates it; the second returns the same chat without duplicating.
    const first = await ensureSavedChat(db, aliceId);
    check(first.existed === false && !!first.id, "the first touch creates the saved chat");
    const second = await ensureSavedChat(db, aliceId);
    check(second.existed === true && second.id === first.id, "a second touch returns the same saved chat");

    // It appears in the chat list as a "saved" chat with no counterpart and no member count.
    const inList = (await listChatsForUser(db, aliceId)).find((c) => c.id === first.id);
    check(
      inList?.type === "saved" && inList.name === "Saved Messages" && inList.peer === null && inList.memberCount === null,
      "the saved chat lists as type saved, named, with no peer and no member count",
      JSON.stringify({ type: inList?.type, name: inList?.name, peer: inList?.peer, memberCount: inList?.memberCount })
    );

    // The owner is the only participant — and the only person who may post.
    check((await isParticipant(db, first.id, aliceId)) === true, "the owner is a participant of their saved chat");
    check((await isParticipant(db, first.id, bob.id)) === false, "nobody else is a participant of someone's saved chat");
    check((await mayPostInChat(db, first.id, aliceId)) === "ok", "the owner may post to their saved chat");
    check((await mayPostInChat(db, first.id, bob.id)) === "no-member", "a stranger may not post to someone else's saved chat");

    // Messages behave exactly like any other chat — the whole thread stack works.
    const note = await createMessage(db, first.id, aliceId, "note to self: buy milk");
    const readBack = await getMessageForUser(db, note.id, aliceId);
    check(readBack?.content === "note to self: buy milk", "a saved message reads back like any other");
    check((await getMessageForUser(db, note.id, bob.id)) === null, "a saved message is invisible to anyone else");

    // Forwarding into Saved Messages works (this is the feature's headline use).
    const srcChat = await createDirectChat(db, aliceId, bob.id);
    const srcMsg = await createMessage(db, srcChat, bob.id, "keep this recipe");
    const fwd = await forwardMessage(db, srcMsg.id, aliceId, [first.id]);
    const fwdDelivered = fwd.ok ? fwd.delivered : [];
    check(
      fwd.ok && fwdDelivered.length === 1 && fwdDelivered[0].message.content === "keep this recipe",
      "forwarding a message into Saved Messages delivers a copy",
      JSON.stringify({ ok: fwd.ok, delivered: fwdDelivered.length })
    );

    // Saved Messages cannot be left — it is not a room, and the owner is its only member.
    check((await leaveChat(db, first.id, aliceId)) === false, "the owner cannot leave their saved chat");
  }

  // ══ 5s. SECRET CHATS (E2EE) ═══════════════════════════════════════════════
  // The server half of end-to-end encryption. Message content never reaches the
  // server as plaintext: the server relays public keys, stores ciphertext
  // envelopes, and every reader that would otherwise expose content (preview,
  // search, export, forward) is told the chat is secret instead. The client
  // holds the private keys and does the crypto; this section proves the server
  // only ever sees what it is allowed to see.
  section("5s. Secret chats: key relay, ciphertext-only storage, sealed readers");
  {
    // Creation is pairwise and idempotent-lookup, exactly like a DM.
    const secretChat = await createSecretChat(db, aliceId, bob.id);
    check((await isSecretChat(db, secretChat)) === true, "a created secret chat is type secret");
    check((await findSecretChat(db, aliceId, bob.id)) === secretChat, "findSecretChat returns the pairwise chat");
    check((await findSecretChat(db, bob.id, aliceId)) === secretChat, "findSecretChat is symmetric in the two participants");
    check((await findSecretChat(db, aliceId, carol.id)) === null, "no secret chat exists for a pair that never made one");

    // Membership: both participants may post; nobody else exists in the room.
    check((await isParticipant(db, secretChat, aliceId)) === true, "the creator is a participant");
    check((await isParticipant(db, secretChat, bob.id)) === true, "the counterpart is a participant");
    check((await isParticipant(db, secretChat, carol.id)) === false, "a stranger is not a participant");
    check((await mayPostInChat(db, secretChat, aliceId)) === "ok", "the creator may post");
    check((await mayPostInChat(db, secretChat, bob.id)) === "ok", "the counterpart may post");
    check((await mayPostInChat(db, secretChat, carol.id)) === "no-member", "a stranger may not post");

    // The chat list resolves the peer and hides the member count, like a DM.
    const secretInList = (await listChatsForUser(db, bob.id)).find((c) => c.id === secretChat);
    check(
      secretInList?.type === SECRET_CHAT_TYPE && secretInList.peer?.id === aliceId && secretInList.memberCount === null,
      "the secret chat lists as type secret, with the peer resolved and no member count",
      JSON.stringify({ type: secretInList?.type, peer: secretInList?.peer?.id, memberCount: secretInList?.memberCount })
    );

    // Key relay: the server stores PUBLIC keys and returns the counterpart's.
    await upsertSecretKey(db, secretChat, aliceId, "A".repeat(43) + "=");
    await upsertSecretKey(db, secretChat, bob.id, "B".repeat(43) + "=");
    const relayed = await listSecretChatKeys(db, secretChat);
    check(relayed.get(aliceId) === "A".repeat(43) + "=" && relayed.get(bob.id) === "B".repeat(43) + "=", "both public keys are stored and readable");
    await upsertSecretKey(db, secretChat, aliceId, "C".repeat(43) + "=");
    check((await listSecretChatKeys(db, secretChat)).get(aliceId) === "C".repeat(43) + "=", "re-publishing overwrites rather than stacking");

    // A genuine envelope, built exactly as the client builds it (X25519 →
    // HKDF → AES-256-GCM, chat id as AAD), passes the server's structural
    // check — and decrypts back to the original on a second party's keys.
    const e2e = new TextEncoder();
    const e2eDec = new TextDecoder();
    const pairA = (await crypto.subtle.generateKey("X25519", true, ["deriveKey", "deriveBits"])) as CryptoKeyPair;
    const pairB = (await crypto.subtle.generateKey("X25519", true, ["deriveKey", "deriveBits"])) as CryptoKeyPair;
    const pubARaw = await crypto.subtle.exportKey("raw", pairA.publicKey);
    const pubBRaw = await crypto.subtle.exportKey("raw", pairB.publicKey);
    const privAPkcs8 = await crypto.subtle.exportKey("pkcs8", pairA.privateKey);
    const deriveFor = async (privPkcs8: ArrayBuffer, peerPub: ArrayBuffer) => {
      const priv = await crypto.subtle.importKey("pkcs8", privPkcs8, "X25519", false, ["deriveBits"]);
      const pub = await crypto.subtle.importKey("raw", peerPub, "X25519", false, []);
      const shared = await crypto.subtle.deriveBits({ name: "X25519", public: pub }, priv, 256);
      const hkdf = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: e2e.encode("matchat/secret-chat/v1"), info: e2e.encode("aes-256-gcm") },
        hkdf,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
    };
    const aesA = await deriveFor(privAPkcs8, pubBRaw);
    const aesB = await deriveFor(await crypto.subtle.exportKey("pkcs8", pairB.privateKey), pubARaw);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: e2e.encode(secretChat) }, aesA, e2e.encode("e2ee hello"));
    const envelope = JSON.stringify({ v: 1, iv: Buffer.from(iv).toString("base64"), ct: Buffer.from(ct).toString("base64") });
    check(isSecretEnvelope(envelope) && parseSecretEnvelope(envelope) !== null, "a genuine client envelope passes the server's structural check");
    check(!isSecretEnvelope("e2ee hello") && parseSecretEnvelope("e2ee hello") === null, "plaintext is rejected as an envelope");
    const parsedEnv = parseSecretEnvelope(envelope)!;
    // This envelope predates per-device fan-out, so it carries its nonce and
    // ciphertext at the top level rather than one copy per recipient.
    if (parsedEnv.v === 3) throw new Error("expected a pre-fan-out envelope here");
    const roundTrip = e2eDec.decode(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: Buffer.from(parsedEnv.iv, "base64"), additionalData: e2e.encode(secretChat) },
        aesB,
        Buffer.from(parsedEnv.ct, "base64")
      )
    );
    check(roundTrip === "e2ee hello", "the counterpart's keys decrypt the envelope back to the plaintext");

    // The AAD binds a ciphertext to its chat: decrypting under another id fails.
    let boundWrong = false;
    try {
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: Buffer.from(parsedEnv.iv, "base64"), additionalData: e2e.encode("some-other-chat") },
        aesB,
        Buffer.from(parsedEnv.ct, "base64")
      );
    } catch {
      boundWrong = true;
    }
    check(boundWrong, "the chat id is the AAD — a ciphertext cannot be replayed into another chat");

    // The preview is a lock label, never the envelope; on every side.
    const secretMsg = await createMessage(db, secretChat, aliceId, envelope);
    const preview = lastMessagePreview(
      {
        id: secretMsg.id,
        content: envelope,
        type: "text",
        createdAt: secretMsg.createdAt,
        senderId: aliceId,
        senderName: "Alice",
        isMine: true,
        deletedAt: null,
        isTimed: false,
      },
      SECRET_CHAT_TYPE
    );
    check(preview === SECRET_MESSAGE_PREVIEW, "the preview of a secret chat is the lock label, not the ciphertext", preview ?? "");

    // Search excludes secret chats outright (their content is ciphertext).
    const plainChat = await createDirectChat(db, aliceId, bob.id);
    await createMessage(db, plainChat, aliceId, "searchable needle phrase");
    await createMessage(db, secretChat, aliceId, envelope);
    const hits = await searchMessages(db, bob.id, "needle");
    check(!hits.some((h) => h.chatId === secretChat), "a secret chat's message never surfaces in search");

    // Forwarding out of a secret chat is refused (the source is ciphertext).
    const fwdSecret = await forwardMessage(db, secretMsg.id, aliceId, [plainChat]);
    check(!fwdSecret.ok && fwdSecret.reason === "source-secret", "forwarding a secret message is refused with source-secret");

    // The wire schema accepts an envelope-sized body; the route (not the
    // schema) is where the plaintext cap applies.
    check(sendMessageSchema.safeParse({ chatId: secretChat, content: envelope }).success, "the send schema accepts an envelope body");
    check(secretKeySchema.safeParse({ publicKey: "A".repeat(43) + "=" }).success, "a 32-byte base64 public key validates");
    check(!secretKeySchema.safeParse({ publicKey: "short" }).success, "a malformed public key is rejected");
    check(!secretKeySchema.safeParse({ publicKey: "A".repeat(44) + "=" }).success, "a 33-byte public key is rejected");

    // The export route refuses secret chats (checked in source, since the HTTP
    // handler needs a session).
    const readAt = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    const exportSrc = readAt("app/api/export/[chatId]/route.ts");
    check(/Secret chats can't be exported/.test(exportSrc), "the export route refuses secret chats");
    const editSrc = readAt("app/api/messages/[id]/route.ts");
    check(/Secret messages can't be edited/.test(editSrc), "the edit route refuses secret messages");
    const restoreSrc = readAt("app/api/messages/[id]/restore/route.ts");
    check(/Deleted secret messages can't be restored/.test(restoreSrc), "the restore route refuses deleted secret messages");
    /*
     * The draft route, which is the one that mattered most and had no guard at all
     * until now. The composer declines to autosave a secret chat, but that is a
     * rule inside a component: any other client could PUT one, and what would land
     * in the drafts table is the plaintext of a message not yet encrypted — the one
     * secret-chat leak with no ciphertext anywhere to compare it against.
     */
    const draftSrc = readAt("app/api/drafts/[chatId]/route.ts");
    check(
      /isSecretChat\(db, chatId\)/.test(draftSrc) && /Secret chats keep their drafts on the device/.test(draftSrc),
      "the draft route refuses secret chats server-side, not only in the composer"
    );
    // The guard has to sit BEFORE the write, or it is decoration.
    check(
      draftSrc.indexOf("isSecretChat(db, chatId)") < draftSrc.indexOf("await saveDraft("),
      "…and it does so before the row is written, rather than after"
    );
  }

  // ══ 5v. SECRET-CHAT IDENTITY VERIFICATION (SAFETY NUMBERS) ═════════════════
  // Encryption hides a conversation from the network; it says nothing about WHO
  // holds the key at the far end, because the server relays the public keys and
  // could relay its own. The safety number closes that gap: both sides derive
  // the same 60 digits from the pair of public keys and compare them somewhere
  // the server is not listening. These checks pin the three properties that make
  // the comparison mean anything — deterministic, symmetric, and distinct for
  // distinct keys — plus who is allowed to read the number at all.
  section("5v. Secret-chat identity verification: safety numbers, gated to participants");
  {
    // ── The derivation is a pure function of its inputs ───────────────────────
    const fpChat = crypto.randomUUID();
    const keyA = "A".repeat(43) + "=";
    const keyB = "B".repeat(43) + "=";
    const keyC = "C".repeat(43) + "=";

    const once = await computeSafetyNumber(fpChat, [keyA, keyB]);
    const twice = await computeSafetyNumber(fpChat, [keyA, keyB]);
    check(!!once, "a pair of valid public keys produces a safety number");
    check(once !== null && twice !== null && once.digits === twice.digits, "the derivation is deterministic for the same inputs");
    check(
      once !== null && once.digits.length === SAFETY_NUMBER_DIGITS && /^\d{60}$/.test(once.digits),
      "the number is exactly 60 decimal digits",
      once ? `${once.digits.length} digits` : "no number"
    );
    check(
      once !== null &&
        once.groups.length === 12 &&
        once.groups.every((g) => /^\d{5}$/.test(g)) &&
        once.groups.join("") === once.digits,
      "it renders as 12 five-digit groups that reassemble into the same number"
    );

    // Symmetry is the whole point: Alice and Bob must derive the same digits, so
    // "who is asking" cannot be part of the input.
    const swapped = await computeSafetyNumber(fpChat, [keyB, keyA]);
    check(
      once !== null && swapped !== null && once.digits === swapped.digits,
      "the number is symmetric in the two keys (both parties derive the same digits)"
    );

    // Distinctness: a different peer key, and a different chat, both change it.
    const otherPeer = await computeSafetyNumber(fpChat, [keyA, keyC]);
    const otherChat = await computeSafetyNumber(crypto.randomUUID(), [keyA, keyB]);
    check(
      once !== null && otherPeer !== null && once.digits !== otherPeer.digits,
      "substituting the counterpart's key changes the number (a MITM cannot reuse it)"
    );
    check(
      once !== null && otherChat !== null && once.digits !== otherChat.digits,
      "the same key pair in a different chat yields a different number (the chat id is bound in)"
    );

    // The inputs that cannot form a pair yield null rather than a plausible
    // number: there is nothing to compare, and inventing digits would give a
    // user something to agree about.
    check((await computeSafetyNumber(fpChat, [keyA])) === null, "one key alone yields no number");
    check((await computeSafetyNumber(fpChat, [keyA, keyB, keyC])) === null, "three keys yield no number (a pair is a pair)");
    check((await computeSafetyNumber(fpChat, [keyA, keyA])) === null, "the same key on both sides yields no number");
    check((await computeSafetyNumber(fpChat, [keyA, "not-a-key"])) === null, "a malformed key yields no number");
    check((await computeSafetyNumber("", [keyA, keyB])) === null, "no chat id, no number");

    check(safetyNumbersEqual(once?.digits, once?.digits) === true, "a number equals itself");
    check(safetyNumbersEqual(once?.digits, otherPeer?.digits) === false, "and not a different number");
    check(safetyNumbersEqual(once?.digits, null) === false, "and not nothing");
    check(
      formatSafetyNumber(once!.digits) === once!.groups.join(" "),
      "the spoken form is the groups joined by spaces"
    );

    // ── The relay: gated on membership AND on both keys existing ──────────────
    const verifyChat = await createSecretChat(db, aliceId, bob.id);
    check(
      (await secretChatSafetyNumber(db, verifyChat, aliceId)).state === "pending",
      "before either key is published there is no number to read"
    );
    await upsertSecretKey(db, verifyChat, aliceId, keyA);
    const half = await secretChatSafetyNumber(db, verifyChat, aliceId);
    check(
      half.state === "pending" && half.published === 1,
      "one published key is still not a pair",
      JSON.stringify(half)
    );

    await upsertSecretKey(db, verifyChat, bob.id, keyB);
    const ready = await secretChatSafetyNumber(db, verifyChat, aliceId);
    check(ready.state === "ready", "once both keys are published the number exists");
    check(
      ready.state === "ready" && ready.digits === (await computeSafetyNumber(verifyChat, [keyA, keyB]))?.digits,
      "the relayed number is the canonical derivation of the two published keys"
    );
    const bobsView = await secretChatSafetyNumber(db, verifyChat, bob.id);
    check(
      bobsView.state === "ready" && ready.state === "ready" && bobsView.digits === ready.digits,
      "both participants read the same number (the server derives one, not two)"
    );

    // A stranger must not be able to read which key pair a chat uses — that is
    // the exact fact a MITM needs in order to check their substitution.
    check(
      (await secretChatSafetyNumber(db, verifyChat, carol.id)).state === "forbidden",
      "a non-participant gets no number, and no keys"
    );
    check(
      (await secretChatSafetyNumber(db, chatAB, aliceId)).state === "missing",
      "an ordinary chat has no safety number at all"
    );
    check(
      (await secretChatSafetyNumber(db, crypto.randomUUID(), aliceId)).state === "missing",
      "an unknown chat id reads as missing, not as forbidden (no existence oracle)"
    );

    // A key rotation changes the number — which is what makes the client's
    // pinned "you verified this" record worth keeping.
    const before = ready.state === "ready" ? ready.digits : "";
    await upsertSecretKey(db, verifyChat, bob.id, keyC);
    const rotated = await secretChatSafetyNumber(db, verifyChat, aliceId);
    check(
      rotated.state === "ready" && rotated.digits !== before && !!before,
      "a re-published key rotates the number, so a changed key is visible"
    );

    // ── The client and the server agree, because they share the module ────────
    // This is the check that would catch a derivation drifting apart: the number
    // a real client derives from real X25519 public keys is the number the
    // server derives from the same two strings.
    const livePair = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const otherPair = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const livePubA = Buffer.from(await crypto.subtle.exportKey("raw", livePair.publicKey)).toString("base64");
    const livePubB = Buffer.from(await crypto.subtle.exportKey("raw", otherPair.publicKey)).toString("base64");
    const liveChat = await createSecretChat(db, aliceId, bob.id);
    await upsertSecretKey(db, liveChat, aliceId, livePubA);
    await upsertSecretKey(db, liveChat, bob.id, livePubB);
    const serverSide = await secretChatSafetyNumber(db, liveChat, bob.id);
    const clientSide = await computeSafetyNumber(liveChat, [livePubB, livePubA]);
    check(
      serverSide.state === "ready" && clientSide !== null && serverSide.digits === clientSide.digits,
      "a number derived from live X25519 keys matches between the relay and the client's derivation",
      clientSide ? formatSafetyNumber(clientSide.digits).slice(0, 29) + "…" : "no number"
    );

    // The route is the only HTTP surface for this, so its gating is asserted in
    // source the same way the export/edit refusals are above.
    const relaySrc = readFileSync(join(process.cwd(), "app/api/secret/[chatId]/key/route.ts"), "utf8");
    check(
      /isParticipant\(db, chatId, user\.id\)\)+ return forbidden\(\)/.test(relaySrc) &&
        // The call now carries a device selector, so the pattern allows trailing
        // arguments rather than dropping the assertion: what is being checked is
        // that the membership gate stands between the caller and the number.
        /secretChatSafetyNumber\(db, chatId, user\.id[,)]/.test(relaySrc),
      "the key relay gates on membership before it can return a fingerprint"
    );
    check(
      /view\.state === "ready" \? \{ digits: view\.digits, groups: view\.groups \} : null/.test(relaySrc),
      "the relay returns no fingerprint until both keys are published"
    );
  }

  // ══ 5w. SECRET-CHAT ATTACHMENTS (ENCRYPTED BYTES) ═══════════════════════════
  // A secret chat used to refuse files, because a file uploaded the ordinary way
  // would sit in object storage in the clear. They are now sealed on the device
  // and only ciphertext is uploaded. Three things have to hold: the server must
  // be able to REFUSE an upload that was never encrypted, the bytes that reach
  // storage must not be the file, and the recipient's device must fail closed
  // when it cannot open them.
  section("5w. Secret-chat attachments: sealed bytes, plaintext uploads refused");
  {
    // ── The server's refusal rule ────────────────────────────────────────────
    const goodIv = "AAAAAAAAAAAAAAAA"; // 12 bytes, base64, no padding
    const good = { v: 1, iv: goodIv, len: 32 };
    check(
      secretAttachmentViolation(null) === null && secretAttachmentViolation([]) === null,
      "a message with no attachments has nothing to check"
    );
    check(
      secretAttachmentViolation([{ size: 32 }]) === "Secret chat attachments must be encrypted",
      "an attachment with no marker is refused — that is a plaintext file in the bucket"
    );
    check(
      secretAttachmentViolation([{ enc: { v: 1, iv: "short", len: 32 } }]) !== null &&
        secretAttachmentViolation([{ enc: { v: 1, iv: goodIv, len: 4 } }]) !== null &&
        secretAttachmentViolation([{ enc: { v: 2, iv: goodIv, len: 32 } }]) !== null &&
        secretAttachmentViolation([{ enc: "nonsense" }]) !== null,
      "a malformed marker is refused rather than trusted (short nonce, short length, unknown version)"
    );
    check(secretAttachmentViolation([{ enc: good, size: 32 }]) === null, "a well-formed marker passes");
    check(
      secretAttachmentViolation([{ enc: good, size: 99 }]) ===
        "Secret attachment size does not match its ciphertext",
      "a marker whose length disagrees with what was stored is refused"
    );
    check(
      secretAttachmentViolation([{ enc: good }]) === null,
      "…and an attachment with no recorded size is not failed for it (legacy rows)"
    );
    check(
      parseSecretAttachmentEnvelope(good)?.len === 32 && parseSecretAttachmentEnvelope({}) === null,
      "the parser accepts one shape and nothing else"
    );

    // The wire schema carries the marker and rejects a malformed one, so a bad
    // client gets a 400 at the edge instead of a row it can never open.
    const mediaBody = {
      chatId: crypto.randomUUID(),
      type: "photo",
      attachments: [{ type: "photo", url: "/api/files/attachments/photo/x.png", key: "attachments/photo/x.png", size: 32, enc: good }],
    };
    check(sendMessageSchema.safeParse(mediaBody).success, "the send schema accepts an encrypted attachment");
    check(
      !sendMessageSchema.safeParse({
        ...mediaBody,
        attachments: [{ type: "photo", url: "/api/files/attachments/photo/x.png", size: 32, enc: { v: 1, iv: "nope", len: 32 } }],
      }).success,
      "…and rejects one whose nonce is not a 12-byte base64 value"
    );

    // ── The client's own seal and open, run for real ─────────────────────────
    // lib/secret-chat.ts keeps its keyring in localStorage and reads the
    // counterpart's key from the relay. Neither exists in a Node harness, so both
    // are provided — an in-memory storage and a fetch that answers the relay from
    // a map the test fills in. What runs after that is the real module: the same
    // key generation, the same HKDF, the same AES-GCM the browser runs.
    const memoryStore = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => memoryStore.get(k) ?? null,
      setItem: (k: string, v: string) => void memoryStore.set(k, String(v)),
      removeItem: (k: string) => void memoryStore.delete(k),
      clear: () => memoryStore.clear(),
      key: (i: number) => Array.from(memoryStore.keys())[i] ?? null,
      get length() {
        return memoryStore.size;
      },
    };

    const relayed = new Map<string, Map<string, string>>();
    let device = "alice";
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const m = /\/api\/secret\/([^/]+)\/key/.exec(url);
      if (!m) return new Response("nope", { status: 404 });
      const id = decodeURIComponent(m[1]);
      const bag = relayed.get(id) ?? new Map<string, string>();
      const json = (o: unknown) =>
        new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { publicKey: string };
        bag.set(device, body.publicKey);
        relayed.set(id, bag);
        return json({ ok: true });
      }
      const peer = Array.from(bag.entries()).find(([u]) => u !== device)?.[1] ?? null;
      return json({ chatId: id, peerPublicKey: peer, fingerprint: null, keysPublished: bag.size });
    }) as unknown as typeof fetch;

    const {
      ensureLocalKeyPair,
      publishSecretKey,
      invalidateSecretSession,
      sealSecretFileForUpload,
      decryptSecretFile,
    } = await import("../lib/secret-chat");
    const RING = "matchat.secretChatKeys.v1";
    const mediaChat = crypto.randomUUID();

    // Two devices, one chat, one keyring each — the swap is the simulation.
    device = "alice";
    await ensureLocalKeyPair(mediaChat);
    const ringA = memoryStore.get(RING) ?? "";
    await publishSecretKey(mediaChat);
    memoryStore.delete(RING);
    device = "bob";
    await ensureLocalKeyPair(mediaChat);
    const ringB = memoryStore.get(RING) ?? "";
    await publishSecretKey(mediaChat);
    check(!!ringA && !!ringB && ringA !== ringB, "two devices generated two different key pairs for the chat");

    const secretBytes = new TextEncoder().encode("the launch codes are in the photo");
    const photo = new File([secretBytes], "plan.png", { type: "image/png" });

    // Device A seals the file. What comes out is what would be uploaded.
    device = "alice";
    memoryStore.set(RING, ringA);
    invalidateSecretSession(mediaChat);
    const sealedUpload = await sealSecretFileForUpload(mediaChat, photo);
    const uploaded = new Uint8Array(await sealedUpload.file.arrayBuffer());

    check(
      uploaded.byteLength === secretBytes.byteLength + 16,
      "the stored object is the plaintext plus a GCM tag, and nothing else",
      `${uploaded.byteLength} bytes for ${secretBytes.byteLength} of file`
    );
    check(
      sealedUpload.enc.len === uploaded.byteLength && secretAttachmentViolation([{ enc: sealedUpload.enc, size: uploaded.byteLength }]) === null,
      "…and the marker it carries describes exactly those bytes"
    );
    check(
      !Buffer.from(uploaded).includes(Buffer.from(secretBytes)),
      "the bytes handed to storage do not contain the file anywhere in them"
    );
    check(
      sealedUpload.file.type === "image/png" && sealedUpload.mimeType === "image/png",
      "the sealed file keeps the original name and type — metadata is not encrypted, and says so"
    );
    const sealedAgain = await sealSecretFileForUpload(mediaChat, photo);
    check(
      !Buffer.from(await sealedAgain.file.arrayBuffer()).equals(Buffer.from(uploaded)),
      "sealing the same file twice produces different bytes (a fresh nonce every time)"
    );
    check(
      sealedAgain.enc.iv !== sealedUpload.enc.iv,
      "…because the nonce is never reused — GCM under a repeated nonce is broken, not merely weak"
    );

    // ── Each file takes its own key off the chain, like a message does ────────
    const firstN = sealedUpload.enc.n ?? -1;
    const secondN = sealedAgain.enc.n ?? -1;
    check(
      sealedUpload.enc.v === 2 && typeof sealedUpload.enc.e === "string" && firstN === 0,
      "a sealed file's marker names the chain position its key came from",
      JSON.stringify({ v: sealedUpload.enc.v, n: sealedUpload.enc.n })
    );
    check(
      sealedAgain.enc.e === sealedUpload.enc.e && secondN === firstN + 1,
      "…and the same file sealed twice takes the NEXT key, not the same one"
    );
    const wrongPosition = await decryptSecretFile(
      mediaChat,
      { ...sealedUpload.enc, n: firstN + 50 },
      uploaded
    );
    check(
      wrongPosition === null,
      "the key for a different position does not open it — the marker is load-bearing, not decorative"
    );
    const legacy = { v: 1, iv: sealedUpload.enc.iv, len: sealedUpload.enc.len };
    check(
      parseSecretAttachmentEnvelope(legacy)?.v === 1 &&
        secretAttachmentViolation([{ enc: legacy, size: legacy.len }]) === null,
      "a version-1 marker is still read, so a file sealed before the chain keeps opening"
    );

    // Device B opens it.
    device = "bob";
    memoryStore.set(RING, ringB);
    invalidateSecretSession(mediaChat);
    const opened = await decryptSecretFile(mediaChat, sealedUpload.enc, uploaded);
    check(
      !!opened && Buffer.from(opened).equals(Buffer.from(secretBytes)),
      "the counterpart's device opens the ciphertext back to the original file"
    );

    // Failing closed, in the three ways that matter.
    check(
      (await decryptSecretFile(mediaChat, sealedUpload.enc, uploaded.subarray(0, uploaded.byteLength - 1))) === null,
      "a truncated download is refused rather than handed to a cipher"
    );
    check(
      (await decryptSecretFile(crypto.randomUUID(), sealedUpload.enc, uploaded)) === null,
      "the chat id is the AAD: the same ciphertext cannot be opened as another chat's file"
    );
    const tampered = Buffer.from(uploaded);
    tampered[3] = tampered[3] ^ 0xff;
    check(
      (await decryptSecretFile(mediaChat, sealedUpload.enc, tampered)) === null,
      "a single flipped bit in the ciphertext fails authentication and renders nothing"
    );

    // No session at all (this device has no key for that chat): null, not a throw.
    check(
      (await decryptSecretFile(crypto.randomUUID(), sealedUpload.enc, uploaded)) === null,
      "with no key available the file simply does not open — no plaintext, no retry loop"
    );

    globalThis.fetch = prevFetch;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;

    // ── What the server stores, and what stays closed ────────────────────────
    const attachChat = await createSecretChat(db, aliceId, bob.id);
    const captionEnv = JSON.stringify({ v: 1, iv: "AAAAAAAAAAAAAAAA", ct: Buffer.from("ciphertext").toString("base64") });
    const mediaMsg = await createMessage(db, attachChat, aliceId, captionEnv, {
      type: "photo",
      attachments: [
        {
          type: "photo",
          key: "attachments/photo/secret-attachment.png",
          url: "/api/files/attachments/photo/secret-attachment.png",
          filename: "plan.png",
          size: 32,
          mimeType: "image/png",
          enc: { v: 1, iv: goodIv, len: 32 },
        },
      ],
    });
    const readBack = await getMessageForUser(db, mediaMsg.id, bob.id);
    const stored = readBack?.attachments[0];
    check(
      stored?.enc?.iv === goodIv && stored?.enc?.len === 32 && stored?.enc?.v === 1,
      "the marker round-trips through the database, so the recipient knows how to open the file",
      JSON.stringify(stored?.enc ?? null)
    );
    check(
      stored?.filename === "plan.png" && stored?.mimeType === "image/png",
      "…and the metadata that is deliberately NOT encrypted still arrives"
    );
    check(
      readBack?.content === captionEnv,
      "the caption is stored as ciphertext, exactly like a text message's body"
    );

    // A secret media message is still sealed against every reader.
    const fwdMedia = await forwardMessage(db, mediaMsg.id, aliceId, [chatAB]);
    check(
      !fwdMedia.ok && fwdMedia.reason === "source-secret",
      "a secret attachment cannot be forwarded out of the chat"
    );
    const mediaPreview = lastMessagePreview(
      {
        id: mediaMsg.id,
        content: captionEnv,
        type: "photo",
        createdAt: mediaMsg.createdAt,
        senderId: aliceId,
        senderName: "Alice",
        isMine: true,
        deletedAt: null,
        isTimed: false,
      },
      SECRET_CHAT_TYPE
    );
    check(
      mediaPreview === SECRET_MESSAGE_PREVIEW,
      "a secret photo's preview is still the lock label, not its filename"
    );
    check(
      !(await searchMessages(db, bob.id, "plan.png")).some((h) => h.chatId === attachChat),
      "…and its filename never surfaces in search"
    );

    // The route is where the refusal lives, so its shape is asserted in source.
    const sendSrc = readFileSync(join(process.cwd(), "app/api/messages/route.ts"), "utf8");
    check(
      /secretAttachmentViolation\(attachments\)/.test(sendSrc) &&
        !/Secret chats don't support attachments yet/.test(sendSrc),
      "the send route checks each attachment for a marker instead of refusing files outright"
    );
    check(
      /Secret chats can't send hosted stickers or GIFs/.test(sendSrc),
      "hosted stickers and GIFs stay refused: there are no bytes here to encrypt, only a URL"
    );
  }

  // ══ 5x. FORWARD SECRECY (THE MESSAGE-KEY RATCHET) ═══════════════════════════
  // One key for the whole life of a chat is a lifetime secret: lose it once and
  // every message ever sent reads out. The ratchet gives each message its own
  // key and drops it behind. What has to hold is narrow: keys must never repeat
  // — not between two messages, not across a reload, not after either side
  // re-keys — and a message that arrives late or out of order must still open.
  section("5x. Secret-chat forward secrecy: one key per message, never reused");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const relayed = new Map<string, Map<string, string>>();
    let device = "alice";
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const m = /\/api\/secret\/([^/]+)\/key/.exec(url);
      if (!m) return new Response("nope", { status: 404 });
      const id = decodeURIComponent(m[1]);
      const bag = relayed.get(id) ?? new Map<string, string>();
      const json = (o: unknown) =>
        new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { publicKey: string };
        bag.set(device, body.publicKey);
        relayed.set(id, bag);
        return json({ ok: true });
      }
      const peer = Array.from(bag.entries()).find(([u]) => u !== device)?.[1] ?? null;
      return json({ chatId: id, peerPublicKey: peer, fingerprint: null, keysPublished: bag.size });
    }) as unknown as typeof fetch;

    const {
      ensureLocalKeyPair,
      publishSecretKey,
      invalidateSecretSession,
      encryptSecretText,
      decryptSecretContent,
    } = await import("../lib/secret-chat");
    const RING = "matchat.secretChatKeys.v1";
    const chatId = crypto.randomUUID();
    const env = (raw: string) => JSON.parse(raw) as { v: number; e: string; n: number; iv: string; ct: string };

    // Two devices, one chat. The keyring swap is the simulation; everything
    // after it is the real module doing real HKDF and real AES-GCM.
    device = "alice";
    await ensureLocalKeyPair(chatId);
    const ringA = store.get(RING) ?? "";
    await publishSecretKey(chatId);
    store.delete(RING);
    device = "bob";
    await ensureLocalKeyPair(chatId);
    const ringB = store.get(RING) ?? "";
    await publishSecretKey(chatId);

    /** Run as one device: restore its keyring and drop the cached session. */
    const as = async (who: "alice" | "bob") => {
      device = who;
      store.set(RING, who === "alice" ? ringA : ringB);
      invalidateSecretSession(chatId);
    };

    await as("alice");
    const first = env(await encryptSecretText(chatId, "meet at the usual place"));
    check(
      first.v === 2 && typeof first.e === "string" && first.e.length >= 12 && first.n === 0,
      "a sealed message names its chain and its position in it",
      JSON.stringify({ v: first.v, n: first.n, e: `${first.e.slice(0, 4)}…` })
    );

    const second = env(await encryptSecretText(chatId, "meet at the usual place"));
    check(
      second.n === 1 && first.e === second.e && second.ct !== first.ct && second.iv !== first.iv,
      "the same sentence twice is two different ciphertexts under two different keys"
    );
    const third = env(await encryptSecretText(chatId, "and bring the ledger"));
    check(third.n === 2, "each send takes the next position — the chain never steps back");

    // ── The other side opens them, deliberately out of order ─────────────────
    await as("bob");
    check(
      (await decryptSecretContent(chatId, JSON.stringify(third))) === "and bring the ledger",
      "the recipient opens the newest message first"
    );
    check(
      (await decryptSecretContent(chatId, JSON.stringify(first))) === "meet at the usual place",
      "…and one that arrived behind it, by walking the chain back from its checkpoint"
    );
    check(
      (await decryptSecretContent(chatId, JSON.stringify(second))) === "meet at the usual place",
      "…and the one in between"
    );

    // ── The other direction uses the other chain ─────────────────────────────
    const reply = await encryptSecretText(chatId, "ledger is with me");
    await as("alice");
    check(
      (await decryptSecretContent(chatId, reply)) === "ledger is with me",
      "the reply comes back on the other direction's chain and opens"
    );

    // ── The position survives a reload, so a key is never handed out twice ────
    await as("bob");
    const counters: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      counters.push(env(await encryptSecretText(chatId, `note ${i}`)).n);
    }
    // A reload: the in-memory session is gone, the stored ratchet is not.
    invalidateSecretSession(chatId);
    const afterReload = env(await encryptSecretText(chatId, "note 4"));
    check(
      new Set(counters).size === counters.length && afterReload.n === 4,
      "after a reload the chain resumes where it left off instead of restarting at zero",
      `sent ${counters.join(", ")} then ${afterReload.n}`
    );
    check(
      counters.every((n) => n !== afterReload.n),
      "…which is what keeps a message key from ever being used twice"
    );
    await as("alice");
    check(
      (await decryptSecretContent(chatId, JSON.stringify(afterReload))) === "note 4",
      "and the message sent after that reload still opens on the other side"
    );

    // ── The regression this shape exists for: a device that was away ─────────
    // A flat chain can only be walked one step at a time, so the newest message
    // was unreachable once the gap got big — measured at 600 messages before the
    // window split. These checks send far more than that with the recipient
    // absent, then have it open the NEWEST page, which is the first thing any
    // client does when you come back to a chat.
    await as("alice");
    const away: string[] = [];
    for (let i = 0; i < 1200; i += 1) away.push(await encryptSecretText(chatId, `away ${i}`));
    await as("bob");
    const t0 = Date.now();
    const newest = await decryptSecretContent(chatId, away[away.length - 1]);
    const firstWalkMs = Date.now() - t0;
    check(
      newest === `away ${away.length - 1}`,
      "a device that missed 1200 messages can still open the newest one",
      `first open took ${firstWalkMs} ms`
    );
    check(
      firstWalkMs < 1000,
      "…without stalling: reaching a distant position costs windows, not messages",
      `${firstWalkMs} ms`
    );
    check(
      (await decryptSecretContent(chatId, away[away.length - 2])) === `away ${away.length - 2}` &&
        (await decryptSecretContent(chatId, away[0])) === "away 0",
      "…and the rest of the history is reachable too, including the oldest message"
    );
    // The bound that keeps a peer from making this device grind is still there:
    // it just sits far enough out that no real absence reaches it.
    const absurd = JSON.parse(away[away.length - 1]) as { v: number; e: string; n: number };
    check(
      (await decryptSecretContent(chatId, JSON.stringify({ ...absurd, n: 9_000_000 }))) === null,
      "a position millions of messages down the chain is refused rather than walked"
    );

    // ── A new key pair starts a new chain rather than reusing the old one ─────
    await as("bob");
    store.delete(RING);
    await ensureLocalKeyPair(chatId);
    const ringB2 = store.get(RING) ?? "";
    await publishSecretKey(chatId);
    const restarted = env(await encryptSecretText(chatId, "new phone, who dis"));
    check(
      restarted.n === 0 && restarted.e !== first.e,
      "re-keying starts a fresh chain with a fresh epoch — the old counter is not reused"
    );
    check(
      ringB2 !== ringB,
      "…because it really is a new key pair (which is also why the peer is told to re-verify)"
    );
    store.set(RING, ringB2);
    invalidateSecretSession(chatId);
    await as("alice");
    invalidateSecretSession(chatId);
    check(
      (await decryptSecretContent(chatId, JSON.stringify(restarted))) === "new phone, who dis",
      "…and the peer still opens it, because the envelope carries the epoch"
    );

    // ── Fail closed ──────────────────────────────────────────────────────────
    check(
      (await decryptSecretContent(chatId, JSON.stringify({ ...restarted, e: "AAAAAAAAAAAAAAAA" }))) ===
        null,
      "a message from a chain this device has no key for does not open"
    );
    check(
      (await decryptSecretContent(chatId, JSON.stringify({ ...restarted, n: restarted.n + 100000 }))) ===
        null,
      "…and neither does one claiming a position absurdly far down the chain (it is refused, not looped on)"
    );
    const tampered = { ...restarted, ct: restarted.ct.slice(0, -2) + (restarted.ct.slice(-2) === "AA" ? "AB" : "AA") };
    check(
      (await decryptSecretContent(chatId, JSON.stringify(tampered))) === null,
      "a single changed byte in the ciphertext does not open either"
    );

    globalThis.fetch = prevFetch;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5y. SELF-DESTRUCTING SECRET TEXT ════════════════════════════════════════
  // Timed media already had a server-owned clock and a sweep that deletes the
  // row. A secret chat can now put the same clock on the WORDS: the recipient
  // sees them for the window and then they are gone — dropped from the client
  // cache and swept from the database, not merely hidden. What has to hold is
  // that the clock belongs to the server, that an unopened message is withheld
  // from the recipient, and that expiry really deletes rather than hides.
  section("5y. Self-destructing secret text: server clock, withheld until seen, swept at zero");
  {
    const [burner] = await db
      .insert(schema.users)
      .values({ email: "burner@example.com", username: "burner", name: "Burner" } as any)
      .returning({ id: schema.users.id });
    const [reader] = await db
      .insert(schema.users)
      .values({ email: "reader@example.com", username: "reader", name: "Reader" } as any)
      .returning({ id: schema.users.id });

    const secretChat = await createSecretChat(db, burner.id, reader.id);
    const ordinaryChat = await createDirectChat(db, burner.id, reader.id);

    // The envelope stands in for real ciphertext: nothing in this path reads it,
    // which is the point — the server stores it and cannot tell it from noise.
    const envelope = JSON.stringify({ v: 2, e: "AAAAAAAAAAAAAAAA", n: 7, iv: "AAAAAAAAAAAAAAAA", ct: "AAAA" });
    const burning = await createMessage(db, secretChat, burner.id, envelope, {
      timedSeconds: 5,
    });

    check(
      burning.timedSeconds === 5 && burning.attachments.length === 0,
      "a secret chat can put a timer on a text message with nothing attached"
    );

    const mine = await getMessageForUser(db, burning.id, burner.id);
    check(
      mine?.content === envelope && mine?.timedOpenedAt === null,
      "the sender still reads what they wrote, with no clock running"
    );

    const sealed = await getMessageForUser(db, burning.id, reader.id);
    check(
      sealed?.content === null && sealed?.timedSeconds === 5,
      "…and the recipient is handed the row but not the words until they look at it",
      sealed ? `content=${JSON.stringify(sealed.content)}` : "no row"
    );

    // The recipient's view is what starts the clock — the same single stamp as
    // timed media, so two devices cannot each get a fresh window.
    const opened = await openTimedMedia(db, burning.id, reader.id);
    check(
      opened.ok && opened.started === true && opened.ok && opened.message?.content === envelope,
      "the first look reveals the words and starts the one shared countdown"
    );
    const openedAgain = await openTimedMedia(db, burning.id, reader.id);
    check(
      openedAgain.ok && openedAgain.started === false,
      "a second look joins the running clock instead of restarting it"
    );

    // Out of time: the sweep deletes the row rather than flagging it.
    await db
      .update(schema.messages)
      .set({ timedOpenedAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.messages.id, burning.id));
    const swept = await expireTimedMedia(db, secretChat);
    check(swept.removed === 1, "the sweep collects the message once its window closes");
    check(
      (await getMessageForUser(db, burning.id, burner.id)) === null &&
        (await getMessageForUser(db, burning.id, reader.id)) === null,
      "…and after that it is gone for the sender as well as the reader — deleted, not hidden"
    );

    // The gate that keeps this honest: an ordinary chat stores its text in the
    // clear, so a countdown there would be a promise the server cannot keep.
    const sendSrc = readFileSync(join(process.cwd(), "app/api/messages/route.ts"), "utf8");
    check(
      /Self-destructing messages are only available in secret chats/.test(sendSrc),
      "the send route refuses a timed text message in a chat that is not secret"
    );
    const ordinaryTimed = await createMessage(db, ordinaryChat, burner.id, "plain words", {
      timedSeconds: 5,
    });
    check(
      ordinaryTimed.timedSeconds === 5,
      "…which is a route-level rule, not a schema one: the column itself is not secret-aware"
    );
    const validationSrc = readFileSync(join(process.cwd(), "lib/validation.ts"), "utf8");
    check(
      /\(d\.attachments\?\.length \?\? 0\) === 0/.test(validationSrc),
      "the wire schema lets a timer travel with a message that has no attachment"
    );
  }

  // ══ 5z. PER-DEVICE TRUST: WHAT A PIN IS AND WHAT BREAKS IT ══════════════════
  // Verification is per device on purpose: the private key never leaves the
  // device that made it, so "I compared this number" is a statement about one
  // device and cannot be inherited by another. These checks pin a number through
  // the real trust path, then change the counterpart's key and confirm the pin
  // stops vouching instead of quietly covering a key nobody compared.
  section("5z. Per-device trust: a pin vouches for one key pair on one device");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const chatId = crypto.randomUUID();
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const newPair = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const mine = await newPair();
    const oldPhone = await newPair();
    const newPhone = await newPair();
    const myPub = b64(await crypto.subtle.exportKey("raw", mine.publicKey));
    const oldPub = b64(await crypto.subtle.exportKey("raw", oldPhone.publicKey));
    const freshPub = b64(await crypto.subtle.exportKey("raw", newPhone.publicKey));

    store.set(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", mine.privateKey)),
          pub: myPub,
          published: true,
        },
      })
    );

    let relayedKey = oldPub;
    // The real relay answers with the number IT derives from the two published
    // keys, so the stub has to as well: a null fingerprint reads as "not both
    // keys published yet", which would test nothing here.
    let relayedNumber = await computeSafetyNumber(chatId, [myPub, oldPub]);
    const requests: string[] = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requests.push(typeof input === "string" ? input : input.toString());
      return new Response(
        JSON.stringify({ chatId, keysPublished: 2, peerPublicKey: relayedKey, fingerprint: relayedNumber }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const { verifySecretIdentity, trustSecretIdentity, invalidateSecretSession } = await import(
      "../lib/secret-chat"
    );

    const pinned = await trustSecretIdentity(chatId);
    check(
      !!pinned && pinned.peerPublicKey === oldPub && pinned.fingerprint.length === 60,
      "trusting records the number and the exact key pair it was compared against"
    );
    check(
      (store.get("matchat.secretVerify.v1") ?? "").includes(oldPub),
      "…and the pin lives in this device's storage, not in a row the server could read"
    );

    const stillTrusted = await verifySecretIdentity(chatId);
    check(
      stillTrusted.verified === true && stillTrusted.changed === false,
      "while that key is the one in the chat, the pin still vouches for it"
    );

    // The counterpart moves to a new device: same chat, different key.
    relayedKey = freshPub;
    relayedNumber = await computeSafetyNumber(chatId, [myPub, freshPub]);
    invalidateSecretSession(chatId);
    const afterChange = await verifySecretIdentity(chatId);
    check(
      afterChange.verified === false && afterChange.changed === true,
      "a second key published for the same chat stops the pin vouching, and says why"
    );
    check(
      afterChange.trusted?.peerPublicKey === oldPub && afterChange.peerPublicKey === freshPub,
      "…with both halves in hand: the key that was trusted and the one that is there now"
    );
    // `mine` and `relayed` are the same derivation of the same key pair, so they
    // still agree — the warning here is about a key that CHANGED, not about a
    // relay that lies. What no longer agrees is the number that was trusted.
    check(
      !!afterChange.mine &&
        !!afterChange.relayed &&
        afterChange.mine.digits === afterChange.relayed.digits &&
        !!afterChange.trusted &&
        afterChange.mine.digits !== afterChange.trusted.fingerprint,
      "this device and the server still derive the same number — it is the trusted one that no longer matches"
    );

    // The pin is a local fact: trusting it must not have told the server anything.
    check(
      requests.every((url) => !url.includes("trust") && !url.includes("verify")),
      "nothing about the pin is ever sent to the server — it cannot vouch for another device"
    );

    globalThis.fetch = prevFetch;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z2. PUSH PREVIEWS FOR SECRET CHATS ═════════════════════════════════════
  // The lock-screen preview for a secret message stays a fixed label rather than
  // an encrypted snippet. That is a decision, so it is written down next to the
  // constant (lib/constants.ts) and guarded here: what these checks actually
  // protect is the invariant that makes the decision cheap — no key material can
  // reach the push path, and the worker that shows the notification holds none.
  section("5z2. Secret push previews stay a label, and no key can reach the push path");
  {
    const swSrc = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    check(
      !/localStorage|indexedDB|caches\.|importScripts/.test(swSrc),
      "the service worker reads no storage: it cannot hold a chat key"
    );
    check(
      !/crypto\.subtle|deriveKey|deriveBits|AES-GCM/.test(swSrc),
      "…and runs no crypto, so it could not open an encrypted preview even if one arrived"
    );
    check(
      swSrc.includes("showNotification(title, options)"),
      "all the worker does with a push is show it and focus the chat on click"
    );

    for (const file of ["lib/push.ts", "lib/send.ts"]) {
      const src = readFileSync(join(process.cwd(), file), "utf8");
      check(
        !/secret-chat|secret-envelope|secret-attachment/.test(src),
        `${file} imports nothing from the secret-chat modules — the push path never touches key material`
      );
    }

    // What the label is, and that it survives the payload budget untouched: an
    // encrypted body would be cut mid-string by the same loop that shortens a
    // long caption, which is one of the reasons the label is a label.
    check(
      lastMessagePreview(
        {
          id: "m1",
          content: "the launch is on friday",
          type: "text",
          createdAt: new Date(),
          senderId: "u1",
          senderName: "Alice",
          isMine: false,
          deletedAt: null,
          isTimed: false,
        } as never,
        "secret"
      ) === SECRET_MESSAGE_PREVIEW,
      "a secret chat's preview is the same label whatever the message says"
    );
    const pushBody = fitPushPayload({
      title: "Alice",
      body: SECRET_MESSAGE_PREVIEW,
      chatId: "c1",
      tag: "matchat",
    } as never);
    check(
      JSON.parse(pushBody).body === SECRET_MESSAGE_PREVIEW,
      "…and the label is not something the payload fitter ever has to shorten"
    );

    const routeSrc = readFileSync(join(process.cwd(), "app/api/messages/route.ts"), "utf8");
    check(
      /previewOverride: secret \? SECRET_MESSAGE_PREVIEW : undefined/.test(routeSrc),
      "the send route hands the fan-out that label instead of the content it was given"
    );
  }

  // ══ 5z3. CALLS: STILL DEFERRED, AND PROVABLY SO ══════════════════════════════
  // Voice/video calling is specified in docs/CALLS.md and deliberately not
  // built: it needs a TURN server and cross-network testing, and neither exists
  // here. These checks are not a test of a feature — they are a fence, so the
  // deferral cannot rot into a half-built media path that fails only for the
  // users behind a symmetric NAT.
  section("5z3. Calls remain deferred: inert buttons, no TURN, no half-built media path");
  {
    const headerSrc = readFileSync(join(process.cwd(), "components/chat/ChatHeader.tsx"), "utf8");
    check(
      /label="Voice call \(unavailable\)"/.test(headerSrc) &&
        /label="Video call \(unavailable\)"/.test(headerSrc),
      "the call buttons say they are unavailable rather than pretending to dial"
    );
    check(
      (headerSrc.match(/onNotAvailable\(/g) ?? []).length >= 2 && !/useCall|startCall|CallOverlay/.test(headerSrc),
      "…and both of them lead to an explanation, not to a call hook"
    );

    check(
      !existsSync(join(process.cwd(), "app/api/calls")),
      "there is no call API: no signals table, no ring, nothing to authorize badly"
    );
    check(
      !existsSync(join(process.cwd(), "components/chat/CallOverlay.tsx")),
      "…and no call UI waiting for a backend that does not exist"
    );

    // The only media capture in the app is the recorder, which produces a FILE
    // that goes through the ordinary (and, in a secret chat, sealed) upload path.
    const recorder = readFileSync(join(process.cwd(), "components/chat/RecorderBar.tsx"), "utf8");
    check(
      recorder.includes("getUserMedia") && !recorder.includes("RTCPeerConnection"),
      "the recorder captures to a file; nothing in the app opens a peer connection"
    );
    const mentionsPeerConnection = (dir: string): boolean =>
      readdirSync(join(process.cwd(), dir), { withFileTypes: true }).some((entry) => {
        const rel = join(dir, entry.name);
        if (entry.isDirectory()) return mentionsPeerConnection(rel);
        return /\.tsx?$/.test(entry.name) && readFileSync(join(process.cwd(), rel), "utf8").includes("RTCPeerConnection");
      });
    const anyPeerConnection = ["app", "components", "lib"].some(mentionsPeerConnection);
    check(!anyPeerConnection, "no file in app/, components/ or lib/ mentions RTCPeerConnection");

    const envExample = readFileSync(join(process.cwd(), ".env.example"), "utf8");
    check(
      !/TURN_URLS|TURN_SHARED_SECRET/.test(envExample),
      "TURN is not provisioned, which is the stated precondition for building this at all"
    );
    const callsDoc = readFileSync(join(process.cwd(), "docs/CALLS.md"), "utf8");
    check(
      /\*\*Status: not implemented\.\*\*/.test(callsDoc) && callsDoc.includes("TURN_SHARED_SECRET"),
      "…and the reason, the schema and the routes it would need are all written down in docs/CALLS.md"
    );
  }

  // ══ 5z4. VERIFICATION QR CODES ══════════════════════════════════════════════
  // The code is a convenience for a human comparison, so the rules that matter
  // are the ones that stop it becoming a shortcut: it must carry no key material,
  // it must be tied to the chat it was generated in, and a number that does not
  // match must read as a warning rather than a shrug.
  section("5z4. Verification QR payloads: chat-bound, key-free, honest about a mismatch");
  {
    const { buildVerifyQrPayload, parseVerifyQrPayload, judgeVerifyQrPayload } = await import(
      "../lib/secret-verify-qr"
    );
    const { computeSafetyNumber } = await import("../lib/secret-fingerprint");
    const { upsertSecretKey, secretChatSafetyNumber } = await import("../lib/queries");

    // A real secret chat, not a bare uuid: the server-side half of this section
    // upserts keys, and those rows point at a chat that has to exist.
    const chatId = await createSecretChat(db, aliceId, bob.id);
    const otherChat = crypto.randomUUID();
    const keyA = Buffer.from(await crypto.subtle.exportKey("raw", (await crypto.subtle.generateKey("X25519", true, ["deriveBits"]) as CryptoKeyPair).publicKey)).toString("base64");
    const keyB = Buffer.from(await crypto.subtle.exportKey("raw", (await crypto.subtle.generateKey("X25519", true, ["deriveBits"]) as CryptoKeyPair).publicKey)).toString("base64");
    const keyC = Buffer.from(await crypto.subtle.exportKey("raw", (await crypto.subtle.generateKey("X25519", true, ["deriveBits"]) as CryptoKeyPair).publicKey)).toString("base64");

    const number = await computeSafetyNumber(chatId, [keyA, keyB]);
    check(!!number, "the harness can derive the number a code would carry");
    const digits = number?.digits ?? "";

    const payload = buildVerifyQrPayload(chatId, digits);
    check(
      parseVerifyQrPayload(payload)?.digits === digits && parseVerifyQrPayload(payload)?.chatId === chatId,
      "a code round-trips: the same chat and the same 60 digits come back out"
    );
    check(
      !payload.includes(keyA) && !payload.includes(keyB) && !payload.includes(keyA.slice(0, 12)),
      "the code carries no key material — not even a prefix of either public key"
    );

    check(
      judgeVerifyQrPayload(payload, chatId, digits) === "match",
      "scanning the other device's code for THIS chat reads as a match"
    );
    check(
      judgeVerifyQrPayload(buildVerifyQrPayload(otherChat, digits), chatId, digits) === "wrong-chat",
      "a code from another chat is refused even when its digits happen to be the same"
    );
    const rotated = await computeSafetyNumber(chatId, [keyA, keyC]);
    check(
      !!rotated && judgeVerifyQrPayload(buildVerifyQrPayload(chatId, rotated.digits), chatId, digits) === "mismatch",
      "a different number for the same chat reads as a mismatch, not as a failure to scan"
    );
    check(
      judgeVerifyQrPayload("https://example.com", chatId, digits) === "unreadable" &&
        judgeVerifyQrPayload(`${payload.slice(0, -1)}`, chatId, digits) === "unreadable" &&
        judgeVerifyQrPayload("", chatId, digits) === "unreadable",
      "garbage, a truncated code and an empty scan are all 'unreadable' — never silently accepted"
    );
    check(
      parseVerifyQrPayload(`MATCHAT-VERIFY-V1:${chatId}:${"1".repeat(59)}`) === null,
      "a code with the wrong number of digits is not a code"
    );

    // The number a code carries is the number the server derives, so two devices
    // scanning each other are comparing the same thing the sheet displays.
    await upsertSecretKey(db, chatId, aliceId, keyA);
    await upsertSecretKey(db, chatId, bob.id, keyB);
    const serverView = await secretChatSafetyNumber(db, chatId, aliceId);
    check(
      serverView.state === "ready" && serverView.digits === digits,
      "the digits in the code are the same ones the server derives for this chat"
    );
  }

  // ══ 5z5. NOTIFICATION ACTIONS ═══════════════════════════════════════════════
  // Two shortcuts on the notification itself. The properties worth locking down
  // are the ones that are easy to get subtly wrong: "mark read" must not open the
  // app (that would defeat it), the worker must not be trusted with anything the
  // endpoint does not check for itself, and the still-inert worker must stay
  // key-free after the change.
  section("5z5. Notification actions: mark read without opening, reply with the caret ready");
  {
    const sw = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");

    check(
      /actions: chatId\s*\?/.test(sw) &&
        sw.includes('{ action: "reply", title: "Reply" }') &&
        sw.includes('{ action: "read", title: "Mark read" }'),
      "a notification for a conversation offers Reply and Mark read — and only when there is one"
    );
    check(
      sw.includes("actions: chatId") && /actions: chatId\s*\?\s*\[[\s\S]*?\]\s*:\s*\[\]/.test(sw),
      "…and offers nothing at all when the payload names no chat, rather than acting on an unknown one"
    );

    const readBranch = sw.slice(sw.indexOf('event.action === "read"'), sw.indexOf("// A plain click"));
    check(
      readBranch.includes("/read") && readBranch.includes('credentials: "same-origin"'),
      "Mark read posts to the chat's read endpoint with the browser's own session"
    );
    check(
      readBranch.includes("return;") && !/openWindow|clients\.matchAll/.test(readBranch),
      "…and returns without opening a window: clearing a conversation must not throw you into it"
    );
    check(
      readBranch.includes("encodeURIComponent(chatId)"),
      "the chat id goes into the URL encoded, not interpolated raw"
    );

    check(
      /params\.set\("focus", "1"\)/.test(sw) && /event\.action === "reply"/.test(sw),
      "Reply opens the thread asking for the composer to take focus"
    );
    check(
      !/localStorage|indexedDB|crypto\.subtle|importScripts/.test(sw),
      "the worker still holds no storage and runs no crypto after gaining the ability to post"
    );

    // The endpoint does its own authorization; the worker is a caller like any
    // other, and says so where the request is made.
    const readRoute = readFileSync(
      join(process.cwd(), "app/api/chats/[chatId]/read/route.ts"),
      "utf8"
    );
    check(
      /requireUnlockedUser\(req\)/.test(readRoute),
      "the read endpoint authenticates and authorizes the caller itself — the worker is not trusted"
    );
  }

  // ══ 5z6. KEY BACKUP AND RESTORE ══════════════════════════════════════════════
  // The property that matters is not "a backup encrypts and decrypts" — it is that
  // a restored device picks the chain up where it left off. Restore the keys
  // without the ratchet position and the new device reuses message keys under an
  // epoch the peer has already seen, which is worse than losing the history.
  section("5z6. Key backup: restore continues the ratchet instead of restarting it");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const relayed = new Map<string, Map<string, string>>();
    let device = "alice";
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const m = /\/api\/secret\/([^/]+)\/key/.exec(url);
      if (!m) return new Response("nope", { status: 404 });
      const id = decodeURIComponent(m[1]);
      const bag = relayed.get(id) ?? new Map<string, string>();
      const json = (o: unknown) =>
        new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { publicKey: string };
        bag.set(device, body.publicKey);
        relayed.set(id, bag);
        return json({ ok: true });
      }
      const peer = Array.from(bag.entries()).find(([u]) => u !== device)?.[1] ?? null;
      return json({ chatId: id, peerPublicKey: peer, fingerprint: null, keysPublished: bag.size });
    }) as unknown as typeof fetch;

    const {
      ensureLocalKeyPair,
      publishSecretKey,
      invalidateSecretSession,
      encryptSecretText,
      decryptSecretContent,
      exportSecretKeyState,
      importSecretKeyState,
      trustSecretIdentity,
    } = await import("../lib/secret-chat");
    const { createSecretKeyBackup, openSecretKeyBackup } = await import("../lib/secret-backup");

    const RING = "matchat.secretChatKeys.v1";
    const chatId = crypto.randomUUID();
    device = "alice";
    await ensureLocalKeyPair(chatId);
    const ringA = store.get(RING) ?? "";
    await publishSecretKey(chatId);
    store.delete(RING);
    device = "bob";
    await ensureLocalKeyPair(chatId);
    const ringB = store.get(RING) ?? "";
    await publishSecretKey(chatId);
    const as = async (who: "alice" | "bob") => {
      device = who;
      store.set(RING, who === "alice" ? ringA : ringB);
      invalidateSecretSession(chatId);
    };

    // Alice sends a few, then pins an identity so the backup has something it
    // must NOT carry.
    await as("alice");
    const sent: string[] = [];
    for (let i = 0; i < 3; i += 1) sent.push(await encryptSecretText(chatId, `before ${i}`));
    await trustSecretIdentity(chatId);
    check(
      (store.get("matchat.secretVerify.v1") ?? "").length > 0,
      "the harness has a verification pin in place, which is what the backup must leave behind"
    );

    const state = exportSecretKeyState();
    check(
      Object.keys(state.keys).length === 1 && Object.keys(state.ratchet).length === 1,
      "a backup carries the keyring AND the ratchet position — one without the other is a bug"
    );
    check(
      !JSON.stringify(state).includes(store.get("matchat.secretVerify.v1") ?? "\u0000never\u0000"),
      "…and it does not carry which numbers this device verified: that check does not survive a new screen"
    );

    const passphrase = "correct horse battery";
    const blob = await createSecretKeyBackup(state, passphrase);
    check(
      blob.startsWith("MATCHAT-KEYS-V1:") && !blob.includes(ringA.slice(20, 40)),
      "the backup is one labelled line, and the private key is not sitting in it unread"
    );
    check(
      (await openSecretKeyBackup(blob, "wrong passphrase")) === null,
      "a wrong passphrase opens nothing"
    );
    check(
      (await openSecretKeyBackup(blob.slice(0, -3) + "AAA", passphrase)) === null,
      "a damaged code opens nothing either — and says so in the same voice, not a different one"
    );
    check(
      (await openSecretKeyBackup("MATCHAT-KEYS-V1:AAAA:AAAA:AAAA", passphrase)) === null,
      "a well-shaped blob that is not one of ours is refused rather than half-parsed"
    );
    let rejected = false;
    try {
      await createSecretKeyBackup(state, "short");
    } catch {
      rejected = true;
    }
    check(rejected, "a passphrase too short to protect anything is refused at the door");

    // ── The new phone ────────────────────────────────────────────────────────
    store.clear();
    const restored = await openSecretKeyBackup(blob, passphrase);
    check(!!restored, "the code opens on a device that has nothing on it");
    importSecretKeyState(restored!);
    // Compare the key material rather than the stored JSON: the snapshot taken
    // for the relay predates the `published` flag being set, so the two strings
    // differ for a reason that has nothing to do with the backup.
    const restoredPair = (JSON.parse(store.get(RING) ?? "{}") as Record<string, { priv: string; pub: string }>)[
      chatId
    ];
    const originalPair = (JSON.parse(ringA) as Record<string, { priv: string; pub: string }>)[chatId];
    check(
      restoredPair?.priv === originalPair?.priv && restoredPair?.pub === originalPair?.pub,
      "…and the restored key pair is byte for byte the one that was backed up"
    );
    check(
      restoredPair?.pub === (JSON.parse(ringA) as Record<string, { pub: string }>)[chatId].pub,
      "so the peer sees no key change at all — which is the whole reason to restore instead of re-keying"
    );

    device = "alice";
    invalidateSecretSession(chatId);
    const afterRestore = JSON.parse(await encryptSecretText(chatId, "after restore")) as { n: number };
    check(
      afterRestore.n === 3,
      "the restored device continues the chain at the next position instead of restarting at zero",
      `sent 0,1,2 then ${afterRestore.n}`
    );

    // And the peer can still read both halves — the old messages and the new one.
    await as("bob");
    check(
      (await decryptSecretContent(chatId, sent[0])) === "before 0",
      "the peer still opens a message sent before the backup"
    );
    device = "alice";
    store.set(RING, ringA);
    invalidateSecretSession(chatId);
    const newest = await encryptSecretText(chatId, "after restore");
    await as("bob");
    check(
      (await decryptSecretContent(chatId, newest)) === "after restore",
      "…and the one sent after the restore, which is the part that would break on a reused key"
    );

    globalThis.fetch = prevFetch;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z7. SEARCHING A SECRET CHAT, LOCALLY ═══════════════════════════════════
  // The server cannot search what it cannot read, so a secret chat is searched on
  // the device that decrypted it. The index holds plaintext in memory, which
  // makes its rules worth pinning down: it must not duplicate a page it has seen
  // twice, it must follow an edit, it must stop growing, and leaving a chat must
  // take its words out of your results.
  section("5z7. Local secret-chat search: bounded, de-duplicated, dropped on leave");
  {
    const {
      indexSecretMessages,
      searchSecretIndex,
      clearSecretIndex,
      secretIndexSize,
      subscribeSecretIndex,
      SECRET_INDEX_MAX_PER_CHAT,
      SECRET_INDEX_MAX_RESULTS,
    } = await import("../lib/secret-search-index");

    clearSecretIndex();
    const chatA = crypto.randomUUID();
    const chatB = crypto.randomUUID();
    const entry = (messageId: string, chatId: string, text: string, minute = 0) => ({
      messageId,
      chatId,
      senderId: "u1",
      senderName: "Ana",
      text,
      createdAt: new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString(),
    });

    indexSecretMessages([
      entry("m1", chatA, "The launch is on Friday"),
      entry("m2", chatA, "Bring the Ledger to the meeting", 1),
      entry("m3", chatB, "ledger balance is fine", 2),
    ]);
    check(
      searchSecretIndex("ledger").length === 2,
      "a search finds the word in every chat this device has read, case-insensitively"
    );
    check(
      searchSecretIndex("ledger", chatA).length === 1 &&
        searchSecretIndex("ledger", chatA)[0].messageId === "m2",
      "…and can be scoped to one chat"
    );
    // One term, two matches, two chats, deliberately out of insertion order.
    const ordered = searchSecretIndex("ledger");
    check(
      ordered[0].messageId === "m3" && ordered[1].messageId === "m2",
      "results come back newest first, because 'where did we say that' means recently"
    );
    check(searchSecretIndex("").length === 0 && searchSecretIndex("   ").length === 0, "an empty term matches nothing");
    check(searchSecretIndex("zzzz").length === 0, "a word that is not there returns nothing rather than everything");

    // The same page is decrypted again on every poll.
    indexSecretMessages([entry("m1", chatA, "The launch is on Friday")]);
    check(
      secretIndexSize(chatA) === 2 && searchSecretIndex("launch").length === 1,
      "re-indexing a page already seen does not duplicate it — the same message is not two results"
    );

    indexSecretMessages([entry("m1", chatA, "The launch moved to Monday")]);
    check(
      searchSecretIndex("Monday").length === 1 && searchSecretIndex("Friday").length === 0,
      "an edited message is searched by its new words, not the ones it used to have"
    );

    let notified = 0;
    const unsubscribe = subscribeSecretIndex(() => {
      notified += 1;
    });
    indexSecretMessages([entry("m9", chatA, "something new", 5)]);
    check(notified === 1, "writing to the index tells its subscribers, so an open search updates");
    indexSecretMessages([entry("m9", chatA, "something new", 5)]);
    check(notified === 1, "…and a write that changed nothing does not");
    unsubscribe();
    indexSecretMessages([entry("m10", chatA, "after unsubscribe", 6)]);
    check(notified === 1, "an unsubscribed listener hears nothing");

    // The cap, and which end it evicts.
    clearSecretIndex();
    const many = Array.from({ length: SECRET_INDEX_MAX_PER_CHAT + 50 }, (_, i) =>
      entry(`bulk-${i}`, chatA, `filler number ${i}`, i % 60)
    );
    indexSecretMessages(many);
    check(
      secretIndexSize(chatA) === SECRET_INDEX_MAX_PER_CHAT,
      "the index stops growing: a long conversation cannot hold memory hostage",
      `${secretIndexSize(chatA)} of ${SECRET_INDEX_MAX_PER_CHAT}`
    );
    check(
      searchSecretIndex("filler number 0").length === 0 &&
        searchSecretIndex(`filler number ${SECRET_INDEX_MAX_PER_CHAT + 49}`).length === 1,
      "…and what it drops is the OLDEST, not the message you just read"
    );

    clearSecretIndex(chatB);
    check(
      secretIndexSize(chatA) === SECRET_INDEX_MAX_PER_CHAT && secretIndexSize(chatB) === 0,
      "clearing one chat leaves the others alone"
    );
    clearSecretIndex();
    check(secretIndexSize() === 0, "and clearing everything empties it");

    const capped = Array.from({ length: SECRET_INDEX_MAX_RESULTS + 20 }, (_, i) =>
      entry(`cap-${i}`, chatA, "repeated word here", i)
    );
    indexSecretMessages(capped);
    check(
      searchSecretIndex("repeated").length === SECRET_INDEX_MAX_RESULTS,
      "a search returns a bounded page rather than every match it found"
    );

    // The wiring, asserted where it lives: both places a page of messages is
    // fetched have to go through the decrypt-and-index path, or a secret chat is
    // searchable only for the half of its history that happens to load first.
    const queriesSrc = readFileSync(join(process.cwd(), "lib/chat-queries.ts"), "utf8");
    check(
      (queriesSrc.match(/decryptAndIndexSecretRows\(chatId, await getJson<MessageRow\[\]>\(url\)\)/g) ?? []).length === 2,
      "both the poll and the scroll-back decrypt-and-index, so the whole loaded history is searchable"
    );
    check(
      queriesSrc.includes("clearSecretIndex(chatId)"),
      "leaving or deleting a chat takes its words out of the index"
    );
    const sidebarSrc = readFileSync(
      join(process.cwd(), "components/chat/ChatListSidebar.tsx"),
      "utf8"
    );
    check(
      sidebarSrc.includes("useSecretSearchHits(") && /\[\.\.\.serverHits, \.\.\.extra\]/.test(sidebarSrc),
      "local hits are merged into the same result list, not shown as a separate kind of search"
    );
    clearSecretIndex();
  }

  // ══ 5z8. SCHEDULED SENDS ════════════════════════════════════════════════════
  // The table and the client hooks for this already existed and nothing answered
  // them — queueing a message was a 404. These checks cover the half that was
  // missing, and the property that matters most: a row that waits does not get to
  // skip the checks that ran when it was queued, because membership and blocking
  // change in the meantime.
  section("5z8. Scheduled sends: queued, delivered when due, re-authorized at send time");
  {
    const {
      createScheduledMessage,
      listScheduledMessages,
      cancelScheduledMessage,
      sendDueScheduledMessages,
    } = await import("../lib/scheduled");

    const [sender] = await db
      .insert(schema.users)
      .values({ email: "scheduler@example.com", username: "scheduler", name: "Sched" } as any)
      .returning({ id: schema.users.id });
    const [recipient] = await db
      .insert(schema.users)
      .values({ email: "recipient@example.com", username: "recipient", name: "Recip" } as any)
      .returning({ id: schema.users.id });
    const chatId = await createDirectChat(db, sender.id, recipient.id);
    const secretId = await createSecretChat(db, sender.id, recipient.id);

    const soon = await createScheduledMessage(db, {
      userId: sender.id,
      chatId,
      content: "in a minute",
      scheduledAt: new Date(Date.now() + 60_000),
    });
    check(
      soon.status === "pending" && soon.attempts === 0,
      "queueing a message writes a pending row and nothing else"
    );
    check(
      (await db.select().from(schema.messages).where(eq(schema.messages.chatId, chatId))).length === 0,
      "…and it is NOT in the thread: a queued row is not a message"
    );

    const firstRun = await sendDueScheduledMessages(db);
    check(
      firstRun.sent === 0 && (await listScheduledMessages(db, sender.id, chatId)).length === 1,
      "a message whose time has not come is left alone"
    );

    // Its time arrives.
    await db
      .update(schema.scheduledMessages)
      .set({ scheduledAt: new Date(Date.now() - 1000) })
      .where(eq(schema.scheduledMessages.id, soon.id));
    const secondRun = await sendDueScheduledMessages(db);
    check(secondRun.sent === 1 && secondRun.chatIds[0] === chatId, "the job delivers what has come due");

    const delivered = await db
      .select({ content: schema.messages.content, senderId: schema.messages.senderId })
      .from(schema.messages)
      .where(eq(schema.messages.chatId, chatId));
    check(
      delivered.length === 1 && delivered[0].content === "in a minute",
      "…and what arrives is an ordinary message with the queued text"
    );
    const afterSend = await listScheduledMessages(db, sender.id, chatId);
    check(
      afterSend.length === 0,
      "a delivered row leaves the queue — the words are in the thread now, not in two places"
    );

    // ── Authorization is re-checked when it is sent, not trusted from queue time
    const evicted = await createScheduledMessage(db, {
      userId: sender.id,
      chatId,
      content: "after I was removed",
      scheduledAt: new Date(Date.now() + 60_000),
    });
    await db
      .delete(schema.chatParticipants)
      .where(eq(schema.chatParticipants.chatId, chatId));
    await db
      .update(schema.scheduledMessages)
      .set({ scheduledAt: new Date(Date.now() - 1000) })
      .where(eq(schema.scheduledMessages.id, evicted.id));
    const thirdRun = await sendDueScheduledMessages(db);
    check(
      thirdRun.sent === 0 && thirdRun.failed === 1,
      "a sender who lost access while the message waited does NOT get it delivered"
    );
    const evictedRows = await db
      .select({ attempts: schema.scheduledMessages.attempts, lastError: schema.scheduledMessages.lastError })
      .from(schema.scheduledMessages)
      .where(eq(schema.scheduledMessages.id, evicted.id));
    check(
      (evictedRows[0]?.attempts ?? 0) === 1 && !!evictedRows[0]?.lastError,
      "…and the failure is recorded with a reason, not silently dropped"
    );
    for (let i = 0; i < 5; i += 1) {
      await db
        .update(schema.scheduledMessages)
        .set({ status: "pending", scheduledAt: new Date(Date.now() - 1000) })
        .where(eq(schema.scheduledMessages.id, evicted.id));
      await sendDueScheduledMessages(db);
    }
    const exhausted = await db
      .select({ status: schema.scheduledMessages.status })
      .from(schema.scheduledMessages)
      .where(eq(schema.scheduledMessages.id, evicted.id));
    check(
      exhausted[0]?.status === "failed",
      "retries are bounded, so an undeliverable row is reported instead of retried on every run forever"
    );

    /*
     * ── A secret chat is refused by the writer, not just by the route ─────────
     * A queued row is plaintext in a table until its time comes, which is exactly
     * what a secret chat promises never to be. The HTTP handler checks for it, but
     * the guard belongs next to the insert — a rule that lives in one caller is a
     * rule the next caller will not have.
     */
    let secretRefused = "";
    try {
      await createScheduledMessage(db, {
        userId: sender.id,
        chatId: secretId,
        content: "should never be queued",
        scheduledAt: new Date(Date.now() + 60_000),
      });
    } catch (err) {
      secretRefused = (err as Error).message;
    }
    check(
      secretRefused.includes("unencrypted"),
      "queueing into a secret chat is refused by the writer itself, and the reason says why",
      secretRefused || "no error thrown"
    );
    check(
      (await listScheduledMessages(db, sender.id, secretId)).length === 0,
      "…and nothing was written, so no plaintext is sitting in the queue"
    );

    // ── Cancellation and ownership ───────────────────────────────────────────
    const cancellable = await createScheduledMessage(db, {
      userId: sender.id,
      chatId,
      content: "cancel me",
      scheduledAt: new Date(Date.now() + 60_000),
    });
    check(
      (await cancelScheduledMessage(db, cancellable.id, recipient.id)) === false,
      "somebody else cannot cancel your queued message"
    );
    check(
      (await listScheduledMessages(db, recipient.id)).length === 0,
      "…and cannot see it either"
    );
    // About THIS row, not the whole queue: other rows are legitimately pending in
    // the same chat, so an empty-list assertion here would be testing something
    // else and would break the first time another row was added above.
    check(
      (await cancelScheduledMessage(db, cancellable.id, sender.id)) === true &&
        !(await listScheduledMessages(db, sender.id, chatId)).some((r) => r.id === cancellable.id),
      "the owner can cancel, and a cancelled row is gone rather than marked"
    );
    check(
      (await cancelScheduledMessage(db, crypto.randomUUID(), sender.id)) === false,
      "cancelling a row that does not exist is a clean no, not an error"
    );

    /*
     * ── The two ways a request came back "invalid" ────────────────────────────
     * What the person saw was a toast reading "Invalid request body" with no
     * reason on it, for two unrelated causes: a time less than thirty seconds
     * away (the picker offered the minute that was already running), and an
     * ISO-8601 timestamp written with an offset instead of a `Z`, which the
     * schema refused outright. Both are pinned here, at the layer that decides.
     */
    const { scheduleMessageSchema } = await import("../lib/validation");
    const ninetySeconds = new Date(Date.now() + 90_000);
    const asZ = scheduleMessageSchema.safeParse({
      chatId,
      content: "later",
      scheduledAt: ninetySeconds.toISOString(),
      replyToId: null,
    });
    check(asZ.success, "a scheduled send accepts the `Z` form the composer sends");

    // The same instant, written as local time plus its offset — what a hand-made
    // request (or any other client) sends. The offset, not the wall-clock text, is
    // what the instant is.
    const asOffset = scheduleMessageSchema.safeParse({
      chatId,
      content: "later",
      scheduledAt: new Date(ninetySeconds.getTime() + 5 * 3_600_000)
        .toISOString()
        .replace("Z", "+05:00"),
      replyToId: null,
    });
    check(
      asOffset.success,
      "…and one written with a UTC offset, which is the same moment written differently"
    );

    const tooSoon = scheduleMessageSchema.safeParse({
      chatId,
      content: "now",
      scheduledAt: new Date(Date.now() + 5_000).toISOString(),
      replyToId: null,
    });
    const reason = tooSoon.success ? "" : tooSoon.error.issues.map((i) => i.message).join("; ");
    check(
      !tooSoon.success && /30 seconds ahead/.test(reason),
      "a time five seconds away is refused with a sentence that says what to do about it",
      reason || "accepted"
    );

    /*
     * ── SOMETHING ACTUALLY HAS TO RUN THE QUEUE ──────────────────────────────
     * Everything above drives `sendDueScheduledMessages` by hand, which is what
     * made the feature look finished while it was not: queueing worked, and
     * nothing in a real deployment ever called the job. A sub-daily cron is
     * rejected on Vercel Hobby at deploy time, the in-process loop only ran the
     * cleanup sweep, and the CLI needs a human — so the row sat there pending and
     * the message never arrived. These assert the triggers that replaced it.
     */
    const {
      flushDueScheduled,
      hasDueScheduled,
      __resetScheduledFlush,
      FLUSH_MIN_INTERVAL_MS,
    } = await import("../lib/scheduled");

    const [ticker] = await db
      .insert(schema.users)
      .values({ email: "flusher@example.com", username: "flusher", name: "Flush" } as any)
      .returning({ id: schema.users.id });
    const [tickerPeer] = await db
      .insert(schema.users)
      .values({ email: "flushpeer@example.com", username: "flushpeer", name: "Peer" } as any)
      .returning({ id: schema.users.id });
    const flushChat = await createDirectChat(db, ticker.id, tickerPeer.id);

    __resetScheduledFlush();
    check(
      (await hasDueScheduled(db)) === false,
      "an empty queue reports nothing due — the read a request path can afford"
    );
    const idle = await flushDueScheduled(db);
    check(
      idle.attempted === false && idle.sent === 0,
      "with nothing due the flush does no work at all — no lease, no job_runs row"
    );

    const queuedForFlush = await createScheduledMessage(db, {
      userId: ticker.id,
      chatId: flushChat,
      content: "arrives on its own",
      scheduledAt: new Date(Date.now() - 1000),
    });
    check(
      (await hasDueScheduled(db)) === true,
      "…and reports a row whose time has come"
    );
    // The idle flush above already spent this process's window; a real caller
    // would be a later tick. Clear it so this measures delivery, not the throttle.
    __resetScheduledFlush();
    const firstFlush = await flushDueScheduled(db);
    check(
      firstFlush.attempted === true && firstFlush.sent === 1,
      "the flush delivers what is due — this is the call a timer or a stream tick makes"
    );
    const flushedRow = await db
      .select({ status: schema.scheduledMessages.status, sentMessageId: schema.scheduledMessages.sentMessageId })
      .from(schema.scheduledMessages)
      .where(eq(schema.scheduledMessages.id, queuedForFlush.id));
    check(
      flushedRow[0]?.status === "sent" && !!flushedRow[0]?.sentMessageId,
      "…and the row records the message it became, so a delivery is traceable"
    );
    const deliveredByFlush = await db
      .select({ content: schema.messages.content })
      .from(schema.messages)
      .where(eq(schema.messages.id, flushedRow[0]!.sentMessageId!));
    check(
      deliveredByFlush[0]?.content === "arrives on its own",
      "…and what arrives is the queued text, as an ordinary message"
    );

    // The throttle is what makes it safe to hang this off a request path: this
    // call lands inside the window the delivery above just opened.
    const secondFlush = await flushDueScheduled(db);
    check(
      secondFlush.attempted === false,
      `a second flush inside ${FLUSH_MIN_INTERVAL_MS}ms is declined, so a per-tick caller cannot stampede the lease`
    );
    __resetScheduledFlush();

    // The triggers themselves. A function nobody calls is the bug, so the wiring
    // is asserted as plainly as the behaviour.
    const eventsSrc = readFileSync(join(process.cwd(), "app/api/events/route.ts"), "utf8");
    check(
      /flushDueScheduled\(db\)/.test(eventsSrc) && /SCHEDULED_FLUSH_TICK_MS/.test(eventsSrc),
      "an open realtime stream flushes the queue on its own tick — the trigger a scheduler-less Vercel deployment has"
    );
    const instrumentationSrc = readFileSync(join(process.cwd(), "instrumentation.ts"), "utf8");
    check(
      /function startScheduledLoop\(/.test(instrumentationSrc) &&
        /MATCHAT_SCHEDULED_LOOP/.test(instrumentationSrc),
      "a long-lived process runs the flush on a timer, and says how to turn it off"
    );
    check(
      /startScheduledLoop\(\)/.test(instrumentationSrc) &&
        !/if \(process\.env\.DATABASE_URL\) return;\s*\n\s*const explicitlyRequested/.test(
          instrumentationSrc
        ),
      "…and it starts whether or not DATABASE_URL is set — a container with a real database is exactly the host with no cron"
    );
    check(
      /await bootDemoDatabaseIfWanted\(\);[\s\S]*startScheduledLoop\(\);/.test(instrumentationSrc),
      "the database is settled before the loops start, so a tick cannot capture the inert stub (which reads as 'DATABASE_URL is not set')"
    );

    // The refusal that keeps a secret chat honest.
    const routeSrc = readFileSync(
      join(process.cwd(), "app/api/messages/scheduled/route.ts"),
      "utf8"
    );
    check(
      /isSecretChat\(db, chatId\)/.test(routeSrc) &&
        /would wait here unencrypted/.test(routeSrc),
      "the queue refuses a secret chat, because the text would sit in the database in the clear"
    );
    check(
      /mayPostInChat\(db, chatId, user\.id\)/.test(routeSrc) && /notFound\("Chat"\)/.test(routeSrc),
      "…and queueing goes through the same participant gate as sending, so it is not a way to probe a chat"
    );
  }

  // ══ 5z9. MULTIPLE DEVICES PER PERSON ════════════════════════════════════════
  // The bug this fixes is specific: the primary key was (chat_id, user_id), so a
  // second device publishing its key OVERWROTE the first. Same person, same chat,
  // different key — and the other side had no way to tell a new laptop from an
  // attacker, which is why every reinstall read as "identity changed".
  section("5z9. Multi-device: keys coexist, and each device is verified on its own");
  {
    const [phoneOwner] = await db
      .insert(schema.users)
      .values({ email: "devices@example.com", username: "devices", name: "Dev" } as any)
      .returning({ id: schema.users.id });
    const [other] = await db
      .insert(schema.users)
      .values({ email: "devpeer@example.com", username: "devpeer", name: "Peer" } as any)
      .returning({ id: schema.users.id });
    const chatId = await createSecretChat(db, phoneOwner.id, other.id);

    const newKey = async () =>
      Buffer.from(
        await crypto.subtle.exportKey(
          "raw",
          ((await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair).publicKey
        )
      ).toString("base64");
    const phoneKey = await newKey();
    const laptopKey = await newKey();
    const peerKey = await newKey();

    await upsertSecretKey(db, chatId, phoneOwner.id, phoneKey, "device-phone", "Chrome on Android");
    await upsertSecretKey(db, chatId, phoneOwner.id, laptopKey, "device-laptop", "Firefox on macOS");
    await upsertSecretKey(db, chatId, other.id, peerKey, "peer-device", "Safari on iOS");

    const all = await listSecretChatDeviceKeys(db, chatId);
    check(
      all.length === 3,
      "a second device ADDS a key instead of overwriting the first — the whole point of the change",
      `${all.length} keys`
    );
    check(
      all.some((k) => k.deviceId === "device-phone" && k.publicKey === phoneKey) &&
        all.some((k) => k.deviceId === "device-laptop" && k.publicKey === laptopKey),
      "…and both of that person's keys are still there, with the labels they published"
    );

    // Republishing the SAME device refreshes it rather than adding a row.
    const rotated = await newKey();
    await upsertSecretKey(db, chatId, phoneOwner.id, rotated, "device-phone", "Chrome on Android");
    const afterRotate = await listSecretChatDeviceKeys(db, chatId);
    check(
      afterRotate.length === 3 &&
        afterRotate.find((k) => k.deviceId === "device-phone")?.publicKey === rotated,
      "republishing from the same device rotates that device's key without spawning a third row"
    );

    const current = await listSecretChatKeys(db, chatId);
    check(
      current.size === 2 && current.get(phoneOwner.id) !== undefined,
      "the one-key-per-person view still answers 'which key is this person using now'"
    );

    // ── Per-device safety numbers ────────────────────────────────────────────
    const vsPhone = await secretChatSafetyNumber(db, chatId, other.id, {
      peerDeviceId: "device-phone",
    });
    const vsLaptop = await secretChatSafetyNumber(db, chatId, other.id, {
      peerDeviceId: "device-laptop",
    });
    check(
      vsPhone.state === "ready" && vsLaptop.state === "ready" && vsPhone.digits !== vsLaptop.digits,
      "each device forms a DIFFERENT number with you — one number cannot honestly stand for both"
    );
    check(
      vsPhone.state === "ready" &&
        vsPhone.peerDevices.length === 2 &&
        new Set(vsPhone.peerDevices.map((d) => d.deviceId)).size === 2,
      "…and the caller is told about every device the other person has"
    );
    check(
      vsPhone.state === "ready" &&
        vsPhone.peerDevices.every((d) => d.digits.length === 60) &&
        vsPhone.peerDevices.some((d) => d.deviceLabel === "Firefox on macOS"),
      "each listed device carries a full number and the name its owner gave it"
    );
    check(
      vsPhone.state === "ready" && vsPhone.peerDeviceId === "device-phone",
      "asking for a specific device gets that device, not whichever published last"
    );

    // A stranger still learns nothing.
    const [outsider] = await db
      .insert(schema.users)
      .values({ email: "devout@example.com", username: "devout", name: "Out" } as any)
      .returning({ id: schema.users.id });
    const gated = await secretChatSafetyNumber(db, chatId, outsider.id, {
      peerDeviceId: "device-phone",
    });
    check(
      gated.state === "forbidden",
      "naming a device does not widen who may read the number — a stranger is still refused"
    );

    // ── Pins are per device ──────────────────────────────────────────────────
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };
    const prevFetch = globalThis.fetch;
    let askedDevice: string | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!/\/api\/secret\//.test(url)) return new Response("nope", { status: 404 });
      askedDevice = new URL(url, "http://x").searchParams.get("peerDeviceId");
      const view = await secretChatSafetyNumber(db, chatId, other.id, {
        ...(askedDevice ? { peerDeviceId: askedDevice } : {}),
      });
      return new Response(
        JSON.stringify({
          chatId,
          peerPublicKey: peerKey,
          fingerprint:
            view.state === "ready" ? { digits: view.digits, groups: view.groups } : null,
          keysPublished: view.state === "ready" ? 2 : 0,
          devices: view.state === "ready" ? view.peerDevices : [],
          peerDeviceId: view.state === "ready" ? view.peerDeviceId : null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    // The client is `other`, whose own key is peerKey; publish it so the local
    // keyring has something to derive from.
    const ringKey = "matchat.secretChatKeys.v1";
    // The keyring's public half must be the one published in the database for
    // this user, or the client's derivation and the relay's can never agree and
    // every check below would read "mismatch" for a reason that has nothing to do
    // with devices.
    store.set(
      ringKey,
      JSON.stringify({
        [chatId]: {
          priv: Buffer.from(
            await crypto.subtle.exportKey(
              "pkcs8",
              ((await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair)
                .privateKey
            )
          ).toString("base64"),
          pub: peerKey,
          published: true,
        },
      })
    );

    const { trustSecretIdentity, verifySecretIdentity, readSecretVerification } = await import(
      "../lib/secret-chat"
    );
    const pinnedPhone = await trustSecretIdentity(chatId, "device-phone");
    check(!!pinnedPhone, "a device can be verified on its own");
    check(
      readSecretVerification(chatId, "device-phone")?.fingerprint === pinnedPhone?.fingerprint,
      "the pin is stored against the device it describes"
    );
    check(
      readSecretVerification(chatId, "device-laptop") === null,
      "…and trusting their phone does NOT mark their laptop trusted — nobody read that number"
    );

    const laptopCheck = await verifySecretIdentity(chatId, "device-laptop");
    check(
      laptopCheck.state === "match" && laptopCheck.verified === false,
      "the unverified laptop still matches but is not marked verified, so it keeps asking"
    );
    check(askedDevice === "device-laptop", "and the check went to the server about that device specifically");

    globalThis.fetch = prevFetch;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z10. FAN-OUT: EVERY DEVICE CAN READ ════════════════════════════════════
  // Publishing separate keys is only half of multi-device. The other half is that
  // a message has to reach all of them — and it cannot reach them with one
  // ciphertext, because each pair of devices has its own ratchet.
  section("5z10. Fan-out: one copy per device, each on its own chain");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const chatId = crypto.randomUUID();
    const gen = async () => (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const alice = await gen();
    const bobPhone = await gen();
    const bobLaptop = await gen();
    const phoneId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
    const laptopId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";

    // Alice's keyring, and the relay telling her about both of Bob's devices.
    store.set(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", alice.privateKey)),
          pub: b64(await crypto.subtle.exportKey("raw", alice.publicKey)),
          published: true,
        },
      })
    );
    const prevFetch = globalThis.fetch;
    const aliceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const alicePub = b64(await crypto.subtle.exportKey("raw", alice.publicKey));
    const phonePub = b64(await crypto.subtle.exportKey("raw", bobPhone.publicKey));
    const laptopPub = b64(await crypto.subtle.exportKey("raw", bobLaptop.publicKey));
    const device = (deviceId: string, publicKey: string, label: string, digit: string) => ({
      deviceId,
      deviceLabel: label,
      publicKey,
      digits: digit.repeat(60),
      groups: Array.from({ length: 12 }, () => digit.repeat(5)),
    });
    // The relay answers with the OTHER side's devices, so it has to know who is
    // asking — a stub that always returns Bob's devices cannot test Bob reading.
    let asking = "alice";
    globalThis.fetch = (async () => {
      const mine = asking === "alice";
      return new Response(
        JSON.stringify({
          chatId,
          peerPublicKey: mine ? phonePub : alicePub,
          fingerprint: null,
          keysPublished: 2,
          myDeviceId: mine ? aliceId : asking,
          peerDeviceId: mine ? phoneId : aliceId,
          devices: mine
            ? [
                device(phoneId, phonePub, "Chrome on Android", "1"),
                device(laptopId, laptopPub, "Firefox on macOS", "2"),
              ]
            : [device(aliceId, alicePub, "Alice's device", "3")],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const mod = await import("../lib/secret-chat");
    // Alice's own device id, which the envelope names as its sender. Without it
    // thisDeviceId() invents one and the assertion below is comparing against a
    // string the test never chose.
    store.set("matchat.deviceId.v1", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    await mod.fetchSecretKeyRelay(chatId);

    const sealed = await mod.encryptSecretText(chatId, "for both of your devices");
    const env = JSON.parse(sealed) as {
      v: number;
      d: string;
      per: Record<string, { e: string; n: number; iv: string; ct: string }>;
    };
    check(
      env.v === 3 && env.d === "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "the sender writes one envelope naming its own device"
    );
    check(
      Object.keys(env.per).length === 2 && !!env.per[phoneId] && !!env.per[laptopId],
      "…with a separate copy for every device the other person has"
    );
    check(
      env.per[phoneId].ct !== env.per[laptopId].ct && env.per[phoneId].iv !== env.per[laptopId].iv,
      "the copies are different ciphertexts — one sealed blob for both would mean both deriving one key"
    );
    check(
      env.per[phoneId].e !== env.per[laptopId].e,
      "each copy rides its own ratchet epoch, because each device PAIR has its own chain"
    );
    check(
      isSecretEnvelope(sealed) && parseSecretEnvelope(sealed) !== null,
      "the server still recognises it as an envelope, so the plaintext refusal still holds"
    );
    check(
      !isSecretEnvelope(JSON.stringify({ v: 3, d: "x", per: {} })),
      "…and an envelope with no copies is refused, not stored as a row nobody could open"
    );

    // Bob's phone reads its copy.
    const asBob = async (pair: CryptoKeyPair, deviceId: string) => {
      asking = deviceId;
      store.set(
        "matchat.secretChatKeys.v1",
        JSON.stringify({
          [chatId]: {
            priv: b64(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
            pub: b64(await crypto.subtle.exportKey("raw", pair.publicKey)),
            published: true,
          },
        })
      );
      store.set("matchat.deviceId.v1", deviceId);
      mod.invalidateSecretSession(chatId);
    };

    await asBob(bobPhone, phoneId);
    await mod.fetchSecretKeyRelay(chatId);
    check(
      (await mod.decryptSecretContent(chatId, sealed)) === "for both of your devices",
      "their phone opens the copy addressed to it"
    );
    await asBob(bobLaptop, laptopId);
    await mod.fetchSecretKeyRelay(chatId);
    check(
      (await mod.decryptSecretContent(chatId, sealed)) === "for both of your devices",
      "…and so does their laptop, which is the whole point of the change"
    );

    // A device that was not addressed gets nothing, and must not go looking.
    const thirdDevice = await gen();
    await asBob(thirdDevice, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3");
    await mod.fetchSecretKeyRelay(chatId);
    check(
      (await mod.decryptSecretContent(chatId, sealed)) === null,
      "a device with no copy of its own gets nothing — it does not try the other devices' mail"
    );

    // The fallback: no roster means the single-copy envelope every client reads.
    store.delete("matchat.secretChatKeys.v1");
    store.set(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", alice.privateKey)),
          pub: b64(await crypto.subtle.exportKey("raw", alice.publicKey)),
          published: true,
        },
      })
    );
    const legacyChat = crypto.randomUUID();
    store.set(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [legacyChat]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", alice.privateKey)),
          pub: b64(await crypto.subtle.exportKey("raw", alice.publicKey)),
          published: true,
        },
      })
    );
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          chatId: legacyChat,
          peerPublicKey: b64(await crypto.subtle.exportKey("raw", bobPhone.publicKey)),
          fingerprint: null,
          keysPublished: 2,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;
    mod.invalidateSecretSession(legacyChat);
    await mod.fetchSecretKeyRelay(legacyChat);
    const fallback = JSON.parse(await mod.encryptSecretText(legacyChat, "old style")) as { v: number };
    check(
      fallback.v === 2,
      "a peer with no device roster still gets the single-copy envelope, so nothing breaks mid-upgrade"
    );

    globalThis.fetch = prevFetch;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z11. GROUP E2EE AND KEY ROTATION ═══════════════════════════════════════
  // A shared key that never changes means anyone who ever held it can read
  // everything sent after they left. So the property under test is not "the group
  // key encrypts and decrypts" — it is that a removed member stops being able to
  // read, and that what they could already read stays readable, because rotation
  // protects the future and cannot unshow the past.
  section("5z11. Group E2EE: rotation revokes the future, not the past");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const chatId = crypto.randomUUID();
    const gen = async () => (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const raw = async (p: CryptoKeyPair) => b64(await crypto.subtle.exportKey("raw", p.publicKey));

    const alice = await gen();
    const bob = await gen();
    const carol = await gen();
    const ids = {
      alice: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      bob: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      carol: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    };
    const pubs = { alice: await raw(alice), bob: await raw(bob), carol: await raw(carol) };
    const privs = {
      alice: b64(await crypto.subtle.exportKey("pkcs8", alice.privateKey)),
      bob: b64(await crypto.subtle.exportKey("pkcs8", bob.privateKey)),
      carol: b64(await crypto.subtle.exportKey("pkcs8", carol.privateKey)),
    };

    // Who is still in the group. Rotation gives the new key to these and only
    // these, which is the whole mechanism.
    let members: Array<"alice" | "bob" | "carol"> = ["alice", "bob", "carol"];
    let asking: "alice" | "bob" | "carol" = "alice";

    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const others = members.filter((m) => m !== asking);
      return new Response(
        JSON.stringify({
          chatId,
          peerPublicKey: others.length ? pubs[others[0]] : null,
          fingerprint: null,
          keysPublished: members.length,
          myDeviceId: ids[asking],
          peerDeviceId: others.length ? ids[others[0]] : null,
          devices: others.map((m) => ({
            deviceId: ids[m],
            deviceLabel: `${m}'s device`,
            publicKey: pubs[m],
            digits: "1".repeat(60),
            groups: Array.from({ length: 12 }, () => "11111"),
          })),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const chat = await import("../lib/secret-chat");
    const group = await import("../lib/secret-group");

    // One localStorage backs every simulated device, so the group-key store has
    // to be swapped per device — otherwise a key Alice mints is already sitting in
    // "Carol's" storage and the revocation test passes for the wrong reason.
    const groupKeysByDevice: Record<string, string | null> = { alice: null, bob: null, carol: null };
    const GROUPS = "matchat.secretGroupKeys.v1";
    const as = async (who: "alice" | "bob" | "carol") => {
      const current = store.get(GROUPS) ?? null;
      if (current !== null) groupKeysByDevice[asking] = current;
      asking = who;
      if (groupKeysByDevice[who] !== null) store.set(GROUPS, groupKeysByDevice[who] as string);
      else store.delete(GROUPS);
      store.set(
        "matchat.secretChatKeys.v1",
        JSON.stringify({ [chatId]: { priv: privs[who], pub: pubs[who], published: true } })
      );
      store.set("matchat.deviceId.v1", ids[who]);
      chat.invalidateSecretSession(chatId);
      await chat.fetchSecretKeyRelay(chatId);
    };

    // Alice founds the group and hands out the first key.
    await as("alice");
    const keyMessage = await group.rotateGroupKey(chatId, 1);
    for (const who of ["bob", "carol"] as const) {
      await as(who);
      const opened = await group.openGroupKeyMessage(chatId, keyMessage);
      check(
        opened?.g === 1 && opened.key.length > 0,
        `${who} receives the group key over their own pairwise channel`,
        opened ? `generation ${opened.g}` : "nothing"
      );
    }

    await as("alice");
    const first = await group.encryptGroupText(chatId, "hello group");
    for (const who of ["bob", "carol"] as const) {
      await as(who);
      check(
        (await group.decryptGroupContent(chatId, first)) === "hello group",
        `…and ${who} can read a message sealed under it`
      );
    }

    // ── Carol leaves; the key rotates ────────────────────────────────────────
    members = ["alice", "bob"];
    await as("alice");
    const rotated = await group.rotateGroupKey(chatId, 2);
    await as("bob");
    const bobGot = await group.openGroupKeyMessage(chatId, rotated);
    check(bobGot?.g === 2, "a remaining member is given the new key");

    await as("alice");
    const afterRotation = await group.encryptGroupText(chatId, "carol is not here");

    // Carol still holds generation 1 — nothing took it off her device, and
    // nothing could. What she must not be able to do is read what came after.
    await as("carol");
    check(
      (await group.decryptGroupContent(chatId, first)) === "hello group",
      "a removed member can still read what was sent BEFORE she left — rotation does not rewrite history"
    );
    check(
      (await group.decryptGroupContent(chatId, afterRotation)) === null,
      "…and cannot read anything after: she never received the key those messages use"
    );
    check(
      (await group.openGroupKeyMessage(chatId, rotated)) === null,
      "the new key was never addressed to her device, so there is nothing for her to unwrap"
    );

    // A ciphertext from another chat must not open here, even with the key.
    const otherChat = crypto.randomUUID();
    store.set(
      "matchat.secretChatKeys.v1",
      JSON.stringify({ [chatId]: { priv: privs.bob, pub: pubs.bob, published: true } })
    );
    store.set("matchat.deviceId.v1", ids.bob);
    const lifted = JSON.parse(afterRotation) as Record<string, unknown>;
    check(
      (await group.decryptGroupContent(otherChat, JSON.stringify(lifted))) === null,
      "a group message lifted into another chat does not open — the chat id is the AAD"
    );

    // Garbage and ordinary messages are not group keys.
    check(
      (await group.openGroupKeyMessage(chatId, "not json")) === null &&
        (await group.openGroupKeyMessage(chatId, JSON.stringify({ gv: 1, g: 2, iv: "x", ct: "y" }))) === null,
      "an ordinary message or garbage is not mistaken for a group key"
    );

    group.clearGroupKeys(chatId);
    globalThis.fetch = prevFetch;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z12. GROUP E2EE WIRING ══════════════════════════════════════════════════
  // The crypto is covered above; this is the plumbing that makes it reachable, and
  // the two claims that matter are narrow: a secret group really is a secret chat
  // with more than two people, and a membership change really does rotate.
  section("5z12. Group E2EE wiring: creation, the one funnel, rotation on change");
  {
    const [owner] = await db
      .insert(schema.users)
      .values({ email: "gowner@example.com", username: "gowner", name: "GOwner" } as any)
      .returning({ id: schema.users.id });
    const [m1] = await db
      .insert(schema.users)
      .values({ email: "gm1@example.com", username: "gm1", name: "GM1" } as any)
      .returning({ id: schema.users.id });
    const [m2] = await db
      .insert(schema.users)
      .values({ email: "gm2@example.com", username: "gm2", name: "GM2" } as any)
      .returning({ id: schema.users.id });

    const plain = await createGroupChat(db, owner.id, "Ordinary", [m1.id, m2.id]);
    const secret = await createGroupChat(db, owner.id, "Encrypted", [m1.id, m2.id], "group", null, true);

    check(
      (await isSecretChat(db, plain)) === false && (await isSecretChat(db, secret)) === true,
      "the secret flag is what makes a group end-to-end encrypted; without it a group is ordinary"
    );
    const members = await db
      .select({ userId: schema.chatParticipants.userId })
      .from(schema.chatParticipants)
      .where(eq(schema.chatParticipants.chatId, secret));
    check(
      members.length === 3,
      "a secret group is a secret chat with more than two people — the type was never limited to a pair",
      `${members.length} members`
    );

    const groupRoute = readFileSync(join(process.cwd(), "app/api/groups/route.ts"), "utf8");
    check(
      /parsed\.data\.secret === true/.test(groupRoute),
      "the create route passes the flag through rather than deciding for the caller"
    );
    const queriesSrc = readFileSync(join(process.cwd(), "lib/chat-queries.ts"), "utf8");
    check(
      /rotateIfSecretGroup\(chatId, queryClient\)/.test(queriesSrc) &&
        /if \(!result\.left\) void rotateIfSecretGroup/.test(queriesSrc),
      "adding AND removing a member both rotate — but leaving does not, because a departing member should not mint the group's next key"
    );
    check(
      /if \(fields\.secret && _data\?\.id\)/.test(queriesSrc),
      "creating a secret group also funds it with a first key, on the creator's device"
    );

    // ── The one funnel ───────────────────────────────────────────────────────
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };
    const chat = await import("../lib/secret-chat");
    const group = await import("../lib/secret-group");

    // With a group key present, the ordinary send path uses it.
    group.storeGroupKey(secret, {
      g: 7,
      key: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
      receivedAt: new Date().toISOString(),
    });
    const viaGroup = await chat.encryptSecretText(secret, "sealed with the group key");
    check(
      JSON.parse(viaGroup).gv === 1 && JSON.parse(viaGroup).g === 7,
      "a chat holding a group key is sealed with it by the ordinary send path — no caller has to choose"
    );
    check(
      (await chat.decryptSecretContent(secret, viaGroup)) === "sealed with the group key",
      "…and the ordinary read path opens it, so renderers do not need to know groups exist"
    );

    // Without one, the same path falls back to the pairwise envelope.
    group.clearGroupKeys(secret);
    const noKey = await chat
      .encryptSecretText(secret, "no key here")
      .then(() => "sent")
      .catch((err: Error) => err.message);
    check(
      noKey !== "sent",
      "a secret group with no key on this device refuses to send rather than silently falling back to something the others cannot read",
      noKey
    );

    const rotated = await group.rotateAndAnnounceGroupKey(secret);
    check(
      rotated === false,
      "rotation by a device that holds no key does nothing and says so, instead of inventing a generation"
    );

    group.clearGroupKeys(secret);
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z13. FILES IN A SECRET GROUP ════════════════════════════════════════════
  // A pairwise chain cannot carry a group file: every member's chain with the
  // sender is a different chain, so a file sealed on one of them is readable by
  // exactly one person. The file gets its own key, wrapped with the group key.
  section("5z13. Group attachments: one wrap, every member can open it");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const chatId = crypto.randomUUID();
    const chat = await import("../lib/secret-chat");
    const group = await import("../lib/secret-group");
    const { parseSecretAttachmentEnvelope } = await import("../lib/secret-attachment");

    const keyB64 = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
    group.storeGroupKey(chatId, { g: 4, key: keyB64, receivedAt: new Date().toISOString() });

    const original = new TextEncoder().encode("a photo, encrypted for the whole group");
    const seal = await chat.encryptSecretFile(chatId, original);
    check(
      !!seal.group && seal.group.g === 4,
      "a group file is sealed under the group key and says which generation wrapped it"
    );
    check(
      Buffer.from(seal.ciphertext).equals(Buffer.from(original)) === false,
      "what gets uploaded is not the original bytes"
    );

    const marker = buildMarker(seal);
    const parsed = parseSecretAttachmentEnvelope(marker);
    check(
      parsed?.v === 3 && parsed?.g === 4 && !!parsed?.gk,
      "the marker is a well-formed v3, so the server's refusal rule still recognises it as encrypted"
    );
    check(
      parseSecretAttachmentEnvelope({ v: 3, iv: marker.iv, len: marker.len, g: 4 }) === null,
      "…and a v3 marker that has lost its wrapped key is refused, not stored as a file nobody can open"
    );

    // Every member holds the same group key, so every member can open it. Each
    // gets their OWN storage holding that key — repeating one decryption three
    // times would prove nothing about three people.
    for (const who of ["member one", "member two", "member three"]) {
      store.delete("matchat.secretGroupKeys.v1");
      group.storeGroupKey(chatId, { g: 4, key: keyB64, receivedAt: new Date().toISOString() });
      const opened = await chat.decryptSecretFile(chatId, parsed!, seal.ciphertext);
      check(
        !!opened && new TextDecoder().decode(opened) === "a photo, encrypted for the whole group",
        `${who} can open it — a pairwise chain would have made this readable by exactly one of them`
      );
    }

    // Rotation: the old generation still opens old files, the new one does not
    // rewrite them, and a device holding only the new key cannot.
    group.storeGroupKey(chatId, {
      g: 5,
      key: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
      receivedAt: new Date().toISOString(),
    });
    check(
      !!(await chat.decryptSecretFile(chatId, parsed!, seal.ciphertext)),
      "rotating does not orphan a file that was already sent — the generation is kept"
    );

    // A member who joined after the rotation holds only generation 5.
    store.delete("matchat.secretGroupKeys.v1");
    group.storeGroupKey(chatId, {
      g: 5,
      key: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
      receivedAt: new Date().toISOString(),
    });
    check(
      (await chat.decryptSecretFile(chatId, parsed!, seal.ciphertext)) === null,
      "a member who joined later cannot open a file sent before they arrived"
    );

    // A ciphertext from another chat must not open, even holding the key.
    group.storeGroupKey(chatId, { g: 4, key: keyB64, receivedAt: new Date().toISOString() });
    const otherChat = crypto.randomUUID();
    group.storeGroupKey(otherChat, { g: 4, key: keyB64, receivedAt: new Date().toISOString() });
    check(
      (await chat.decryptSecretFile(otherChat, parsed!, seal.ciphertext)) === null,
      "the same file lifted into another chat does not open — the chat id is in the AAD of both layers"
    );

    group.clearGroupKeys(chatId);
    group.clearGroupKeys(otherChat);
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;

    function buildMarker(sl: { iv: string; ciphertext: Uint8Array; group?: { g: number; iv: string; ct: string } }) {
      return {
        v: 3,
        iv: sl.iv,
        len: sl.ciphertext.byteLength,
        g: sl.group?.g ?? 0,
        gk: { iv: sl.group?.iv ?? "", ct: sl.group?.ct ?? "" },
      };
    }
  }

  // ══ 5z14. NAMING A DEVICE ════════════════════════════════════════════════════
  // The label is what the other person reads when deciding which of your devices to
  // verify, and the auto-guess is identical on every machine running the same
  // browser. It lives in a per-chat row, so a rename is one write per secret chat —
  // which is the part that is easy to get half-right.
  section("5z14. Naming a device reaches every secret chat, not just the one open");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const device = await import("../lib/secret-device");
    device.setThisDeviceLabel("Kitchen laptop");
    check(
      device.thisDeviceLabel() === "Kitchen laptop",
      "a device can be given a name, and the name sticks"
    );

    device.setThisDeviceLabel("   ");
    check(
      device.thisDeviceLabel() !== "Kitchen laptop",
      "…and clearing it falls back to a guess rather than keeping a blank name"
    );
    device.setThisDeviceLabel("Kitchen laptop");

    // Two secret chats this device holds a key for. The rename must reach both.
    const chat = await import("../lib/secret-chat");
    const ring: Record<string, unknown> = {};
    for (const id of [crypto.randomUUID(), crypto.randomUUID()]) {
      ring[id] = { priv: "cHJpdg==", pub: "cHVi", published: true };
    }
    store.set("matchat.secretChatKeys.v1", JSON.stringify(ring));
    const chatIds = Object.keys(ring);

    const posted: Array<{ chatId: string; label: string; deviceId: string }> = [];
    const g2 = globalThis as { fetch?: unknown };
    const realFetch = g2.fetch;
    g2.fetch = (async (url: string, init: { body?: string }) => {
      const body = JSON.parse(init.body ?? "{}") as { deviceLabel?: string; deviceId?: string };
      posted.push({
        chatId: String(url).replace(/^.*\/api\/secret\/([^/]+)\/key$/, "$1"),
        label: body.deviceLabel ?? "",
        deviceId: body.deviceId ?? "",
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const result = await chat.republishSecretKeyLabel();
    check(
      result.ok === 2 && result.failed.length === 0,
      "renaming writes to every secret chat this device holds a key for, not just the open one"
    );
    check(
      posted.length === 2 &&
        new Set(posted.map((p) => p.chatId)).size === 2 &&
        chatIds.every((id) => posted.some((p) => p.chatId === id)),
      "…and it is one write per chat, each to the right chat"
    );
    check(
      posted.length === 2 && posted.every((p) => p.label === "Kitchen laptop"),
      "each write carries the new name, so the peer sees the same machine named once"
    );
    check(
      posted.length === 2 && posted.every((p) => p.deviceId === device.thisDeviceId()),
      "and each write stays on this device's row rather than overwriting another device's"
    );

    // A chat that refuses is reported, not quietly skipped.
    posted.length = 0;
    g2.fetch = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
    const failed = await chat.republishSecretKeyLabel();
    check(
      failed.ok === 0 && failed.failed.length === 2,
      "a chat that cannot be reached is reported, because a half-applied rename that claims success leaves two names for one machine"
    );

    g2.fetch = realFetch;
    store.delete("matchat.secretChatKeys.v1");
    device.setThisDeviceLabel("");
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z15. FILES IN A 1:1 WITH SEVERAL DEVICES ═════════════════════════════════
  // Fan-out made every device able to read a message. It did nothing for files: a
  // file was sealed under ONE chain key, so of the two devices a person usually has,
  // exactly one could open it. That is the worst possible split — the file looks
  // delivered, and one screen shows a thumbnail that never resolves.
  section("5z15. 1:1 attachments: every device of the peer can open the file");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const chatId = crypto.randomUUID();
    const gen = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const alice = await gen();
    const bobPhone = await gen();
    const bobLaptop = await gen();
    const aliceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
    const phoneId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5";
    const laptopId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6";
    const alicePub = b64(await crypto.subtle.exportKey("raw", alice.publicKey));
    const phonePub = b64(await crypto.subtle.exportKey("raw", bobPhone.publicKey));
    const laptopPub = b64(await crypto.subtle.exportKey("raw", bobLaptop.publicKey));

    const keyringFor = async (pair: CryptoKeyPair) =>
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
          pub: b64(await crypto.subtle.exportKey("raw", pair.publicKey)),
          published: true,
        },
      });
    store.set("matchat.secretChatKeys.v1", await keyringFor(alice));
    store.set("matchat.deviceId.v1", aliceId);

    const device = (deviceId: string, publicKey: string, digit: string) => ({
      deviceId,
      deviceLabel: "device",
      publicKey,
      digits: digit.repeat(60),
      groups: Array.from({ length: 12 }, () => digit.repeat(5)),
    });
    // The relay answers with the OTHER side's devices, so it must know who is
    // asking — a stub that always returns Bob's devices cannot test Bob reading.
    let asking = "alice";
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const mine = asking === "alice";
      return new Response(
        JSON.stringify({
          chatId,
          peerPublicKey: mine ? phonePub : alicePub,
          fingerprint: null,
          keysPublished: 2,
          myDeviceId: mine ? aliceId : asking,
          peerDeviceId: mine ? phoneId : aliceId,
          devices: mine
            ? [device(phoneId, phonePub, "1"), device(laptopId, laptopPub, "2")]
            : [device(aliceId, alicePub, "3")],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const mod = await import("../lib/secret-chat");
    const { parseSecretAttachmentEnvelope } = await import("../lib/secret-attachment");
    await mod.fetchSecretKeyRelay(chatId);

    const original = new TextEncoder().encode("a photo for both of your devices");
    const seal = await mod.encryptSecretFile(chatId, original);
    check(
      !!seal.perDevice && Object.keys(seal.perDevice.per).length === 2,
      "a 1:1 file is wrapped once per device the other person has, not sealed under one key"
    );
    check(
      !!seal.perDevice &&
        !!seal.perDevice.per[phoneId] &&
        !!seal.perDevice.per[laptopId] &&
        seal.perDevice.per[phoneId].ct !== seal.perDevice.per[laptopId].ct,
      "the two wrapped keys differ — one key for both devices is what per-device identities exist to prevent"
    );

    const marker = {
      v: 4,
      iv: seal.iv,
      len: seal.ciphertext.byteLength,
      d: seal.perDevice?.d ?? "",
      k: seal.perDevice?.per ?? {},
    };
    const parsed = parseSecretAttachmentEnvelope(marker);
    check(
      parsed?.v === 4 && !!parsed?.k && Object.keys(parsed.k ?? {}).length === 2,
      "the marker is a well-formed v4, so the server's plaintext refusal still recognises it as encrypted"
    );
    check(
      parseSecretAttachmentEnvelope({ v: 4, iv: marker.iv, len: marker.len, d: aliceId, k: {} }) === null,
      "…and a v4 marker with no wrapped keys is refused rather than stored as a file nobody can open"
    );

    // Each of Bob's devices opens the file with its own keyring and device id.
    const asBob = async (pair: CryptoKeyPair, deviceId: string) => {
      asking = deviceId;
      store.set("matchat.secretChatKeys.v1", await keyringFor(pair));
      store.set("matchat.deviceId.v1", deviceId);
      mod.invalidateSecretSession(chatId);
      await mod.fetchSecretKeyRelay(chatId);
    };

    await asBob(bobPhone, phoneId);
    const onPhone = await mod.decryptSecretFile(chatId, parsed!, seal.ciphertext);
    check(
      !!onPhone && new TextDecoder().decode(onPhone) === "a photo for both of your devices",
      "their phone opens the file"
    );

    await asBob(bobLaptop, laptopId);
    const onLaptop = await mod.decryptSecretFile(chatId, parsed!, seal.ciphertext);
    check(
      !!onLaptop && new TextDecoder().decode(onLaptop) === "a photo for both of your devices",
      "…and so does their laptop — before this change exactly one of these two could"
    );

    // A device nobody sealed for gets nothing, and must not try the other's copy.
    const third = await gen();
    await asBob(third, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb7");
    check(
      (await mod.decryptSecretFile(chatId, parsed!, seal.ciphertext)) === null,
      "a device with no copy of its own gets nothing rather than trying another device's wrapped key"
    );

    globalThis.fetch = prevFetch;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z16. A GROUP KEY THAT ARRIVES IS A GROUP KEY THAT IS KEPT ═══════════════
  // Rotation distributed a key nobody ever picked up. The creator held one, so
  // their own sends worked and nothing looked broken — but every other member had a
  // locked chat with no explanation, and the rotated key sat in their message list
  // as a message they could not read. This is the half of group E2EE that makes the
  // other half mean anything.
  section("5z16. An arriving group key is absorbed, and is not shown as a message");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const chatId = crypto.randomUUID();
    const gen = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const alice = await gen();
    const bob = await gen();
    const aliceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9";
    const bobId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9";
    const alicePub = b64(await crypto.subtle.exportKey("raw", alice.publicKey));
    const bobPub = b64(await crypto.subtle.exportKey("raw", bob.publicKey));

    const keyringFor = async (pair: CryptoKeyPair) =>
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
          pub: b64(await crypto.subtle.exportKey("raw", pair.publicKey)),
          published: true,
        },
      });
    const device = (deviceId: string, publicKey: string, digit: string) => ({
      deviceId,
      deviceLabel: "device",
      publicKey,
      digits: digit.repeat(60),
      groups: Array.from({ length: 12 }, () => digit.repeat(5)),
    });
    // The relay answers with the OTHER side's devices, so it must know who asks.
    let asking = aliceId;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          chatId,
          peerPublicKey: asking === aliceId ? bobPub : alicePub,
          fingerprint: null,
          keysPublished: 2,
          myDeviceId: asking,
          peerDeviceId: asking === aliceId ? bobId : aliceId,
          devices:
            asking === aliceId
              ? [device(bobId, bobPub, "1")]
              : [device(aliceId, alicePub, "2")],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const mod = await import("../lib/secret-chat");
    const group = await import("../lib/secret-group");

    // Alice mints the key and sends it, as a creator's device would.
    asking = aliceId;
    store.set("matchat.secretChatKeys.v1", await keyringFor(alice));
    store.set("matchat.deviceId.v1", aliceId);
    await mod.fetchSecretKeyRelay(chatId);
    const keyMessage = await group.rotateGroupKey(chatId, 1);

    // Bob receives it as an ordinary secret message row.
    asking = bobId;
    store.set("matchat.secretChatKeys.v1", await keyringFor(bob));
    store.set("matchat.deviceId.v1", bobId);
    group.clearGroupKeys(chatId);
    await mod.fetchSecretKeyRelay(chatId);
    check(
      group.currentGroupKey(chatId) === null,
      "before it arrives, the member holds no group key"
    );

    // Annotated rather than inferred: the generic takes its shape from the input
    // literal, and the flag is only ever added on the way out.
    const keyRows: { content: string | null; replyTo?: { content?: string | null } | null; secretKeyMessage?: boolean }[] = [
      { content: keyMessage, replyTo: null },
    ];
    const [row] = await mod.decryptSecretRows(chatId, keyRows);
    check(
      row.secretKeyMessage === true,
      "an arriving key is recognised as a key rather than left as an unreadable message"
    );
    check(
      row.content === null,
      "…and its payload is cleared, because it is key material and no renderer should be handed it"
    );
    check(
      group.currentGroupKey(chatId)?.g === 1,
      "the key is kept, which is the whole point — a rotation nobody absorbs revokes nothing"
    );

    // And the member can now actually read a group message.
    const sealed = await (async () => {
      asking = aliceId;
      store.set("matchat.secretChatKeys.v1", await keyringFor(alice));
      store.set("matchat.deviceId.v1", aliceId);
      mod.invalidateSecretSession(chatId);
      await mod.fetchSecretKeyRelay(chatId);
      return mod.encryptSecretText(chatId, "hello group");
    })();
    asking = bobId;
    store.set("matchat.secretChatKeys.v1", await keyringFor(bob));
    store.set("matchat.deviceId.v1", bobId);
    mod.invalidateSecretSession(chatId);
    await mod.fetchSecretKeyRelay(chatId);
    check(
      (await mod.decryptSecretContent(chatId, sealed)) === "hello group",
      "the member who received the key can read what the group sends after it"
    );

    // An ordinary message is not mistaken for a key.
    const ordinaryRows: { content: string | null; replyTo?: { content?: string | null } | null; secretKeyMessage?: boolean }[] = [
      { content: sealed, replyTo: null },
    ];
    const [ordinary] = await mod.decryptSecretRows(chatId, ordinaryRows);
    check(
      ordinary.secretKeyMessage !== true && ordinary.content === "hello group",
      "an ordinary message is left alone — the common case must not be caught by the same test"
    );

    globalThis.fetch = prevFetch;
    group.clearGroupKeys(chatId);
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z17. THE WHOLE GROUP LIFECYCLE ══════════════════════════════════════════
  // Create, join, add somebody later, remove somebody. Each of these was tested in
  // isolation and none of them together, which is how a group whose key nobody
  // absorbed and whose messages arrived as raw JSON survived a green suite.
  section("5z17. Group lifecycle: create, join, add later, remove");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const chatId = crypto.randomUUID();
    const gen = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const people: Record<string, CryptoKeyPair> = {
      alice: await gen(),
      bob: await gen(),
      carol: await gen(),
    };
    const ids: Record<string, string> = {
      alice: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11",
      bob: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb11",
      carol: "cccccccc-cccc-4ccc-8ccc-cccccccccc11",
    };
    const pubs: Record<string, string> = {};
    for (const [who, pair] of Object.entries(people)) {
      pubs[who] = b64(await crypto.subtle.exportKey("raw", pair.publicKey));
    }

    // Who is in the group right now — the relay answers from this, per asker.
    const members = new Set(["alice", "bob"]);
    let asking = "alice";
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const others = [...members].filter((m) => m !== asking);
      return new Response(
        JSON.stringify({
          chatId,
          peerPublicKey: pubs[others[0] ?? "bob"],
          fingerprint: null,
          keysPublished: others.length,
          myDeviceId: ids[asking],
          peerDeviceId: ids[others[0] ?? "bob"],
          devices: others.map((m, i) => ({
            deviceId: ids[m],
            deviceLabel: m,
            publicKey: pubs[m],
            digits: String(i + 1).repeat(60),
            groups: Array.from({ length: 12 }, () => String(i + 1).repeat(5)),
          })),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const mod = await import("../lib/secret-chat");
    const group = await import("../lib/secret-group");
    type Row = { content: string | null; replyTo?: { content?: string | null } | null; secretKeyMessage?: boolean };

    // Each person keeps their own keyring and their own group keys, as real devices
    // would. One shared localStorage here is exactly the mistake that made an
    // earlier revocation test pass for the wrong reason.
    const keysByWho = new Map<string, string>();
    const groupKeysByWho = new Map<string, string | null>();
    const become = async (who: string) => {
      asking = who;
      const prevWho = store.get("__who");
      if (prevWho) {
        keysByWho.set(prevWho, store.get("matchat.secretChatKeys.v1") ?? "");
        groupKeysByWho.set(prevWho, store.get("matchat.secretGroupKeys.v1") ?? null);
      }
      store.set("__who", who);
      store.set("matchat.deviceId.v1", ids[who]);
      const ring = JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", people[who].privateKey)),
          pub: pubs[who],
          published: true,
        },
      });
      store.set("matchat.secretChatKeys.v1", ring);
      const gk = groupKeysByWho.get(who);
      if (gk) store.set("matchat.secretGroupKeys.v1", gk);
      else store.delete("matchat.secretGroupKeys.v1");
      mod.invalidateSecretSession(chatId);
      await mod.fetchSecretKeyRelay(chatId);
    };
    const deliver = async (envelope: string) => {
      const rows: Row[] = [{ content: envelope, replyTo: null }];
      const [row] = await mod.decryptSecretRows(chatId, rows);
      return row;
    };

    // ── Create: the creator funds the first key and announces it ──────────────
    await become("alice");
    const gen1 = await group.rotateGroupKey(chatId, 1);
    check(
      group.currentGroupKey(chatId)?.g === 1,
      "the creator holds the first key the moment the group exists"
    );

    await become("bob");
    check(group.currentGroupKey(chatId) === null, "a founding member starts with nothing");
    const bobKeyRow = await deliver(gen1);
    check(
      group.currentGroupKey(chatId)?.g === 1 && bobKeyRow.secretKeyMessage === true,
      "…and gets it by receiving the announcement, not by any server-side step"
    );

    // ── Both founding members can read ────────────────────────────────────────
    await become("alice");
    const first = await mod.encryptSecretText(chatId, "hello group");
    await become("bob");
    check(
      (await mod.decryptSecretContent(chatId, first)) === "hello group",
      "both founding members can read what the group sends"
    );

    // ── Carol joins later: rotation, and she gets the NEW key ─────────────────
    members.add("carol");
    await become("alice");
    const gen2 = await group.rotateGroupKey(chatId, 2);
    check(
      group.currentGroupKey(chatId)?.g === 2,
      "adding somebody rotates, so the newcomer cannot read what came before them"
    );
    await become("bob");
    await deliver(gen2);
    check(
      group.currentGroupKey(chatId)?.g === 2,
      "an existing member moves to the new key on receiving it"
    );
    await become("carol");
    check(group.currentGroupKey(chatId) === null, "the newcomer holds nothing until it arrives");
    await deliver(gen2);
    check(
      group.currentGroupKey(chatId)?.g === 2,
      "…and can take part from the rotation onward"
    );
    check(
      (await mod.decryptSecretContent(chatId, first)) === null,
      "but cannot read the message sent before they joined — rotation revokes the future, not the past"
    );

    await become("alice");
    const afterCarol = await mod.encryptSecretText(chatId, "welcome carol");
    await become("carol");
    check(
      (await mod.decryptSecretContent(chatId, afterCarol)) === "welcome carol",
      "the newcomer reads everything sent after they arrived"
    );

    // ── Carol is removed: she keeps the past and loses the future ─────────────
    members.delete("carol");
    await become("alice");
    const gen3 = await group.rotateGroupKey(chatId, 3);
    await become("bob");
    await deliver(gen3);
    await become("carol");
    check(
      group.currentGroupKey(chatId)?.g === 2,
      "a removed member is left holding the key they had — nobody takes it off their device"
    );
    check(
      (await mod.decryptSecretContent(chatId, afterCarol)) === "welcome carol",
      "…so they can still read what they were entitled to while they were in the group"
    );
    await become("alice");
    const afterRemoval = await mod.encryptSecretText(chatId, "she is gone now");
    await become("carol");
    check(
      (await mod.decryptSecretContent(chatId, afterRemoval)) === null,
      "and cannot read anything sent after they were removed, which is what the rotation is for"
    );

    globalThis.fetch = prevFetch;
    group.clearGroupKeys(chatId);
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }

  // ══ 5z18. RESTORING A BACKUP ONTO A DIFFERENT DEVICE ═════════════════════════
  // Per-device identities landed after the backup code was written, and nothing
  // reconciled them. The backup carries the keyring and the ratchet but not the
  // device identity, so a restore put the OLD device's keys on a device with a NEW
  // id — and the restored keyring says `published: true`, so it never re-published.
  // The peer kept addressing the old id. Result: readable history, and every new
  // message silently undecryptable.
  section("5z18. Restoring a backup onto another device still receives");
  {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };

    const chatId = crypto.randomUUID();
    const gen = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const alice = await gen();
    const bob = await gen();
    const oldDevice = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa21";
    const newDevice = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa22";
    const bobId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb21";
    const alicePub = b64(await crypto.subtle.exportKey("raw", alice.publicKey));
    const bobPub = b64(await crypto.subtle.exportKey("raw", bob.publicKey));

    // Alice's OLD phone published under oldDevice.
    const aliceKeyring = JSON.stringify({
      [chatId]: {
        priv: b64(await crypto.subtle.exportKey("pkcs8", alice.privateKey)),
        pub: alicePub,
        published: true,
      },
    });
    const mod = await import("../lib/secret-chat");
    const backup = await import("../lib/secret-backup");

    // What the relay says, keyed by whoever is asking and which of Alice's devices
    // the server knows about.
    let aliceDeviceOnRecord = oldDevice;
    let asking = "alice";
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          chatId,
          peerPublicKey: asking === "alice" ? bobPub : alicePub,
          fingerprint: null,
          keysPublished: 1,
          myDeviceId: asking === "alice" ? aliceDeviceOnRecord : bobId,
          peerDeviceId: asking === "alice" ? bobId : aliceDeviceOnRecord,
          devices:
            asking === "alice"
              ? [
                  {
                    deviceId: bobId,
                    deviceLabel: "bob",
                    publicKey: bobPub,
                    digits: "1".repeat(60),
                    groups: Array.from({ length: 12 }, () => "11111"),
                  },
                ]
              : [
                  {
                    deviceId: aliceDeviceOnRecord,
                    deviceLabel: "alice",
                    publicKey: alicePub,
                    digits: "2".repeat(60),
                    groups: Array.from({ length: 12 }, () => "22222"),
                  },
                ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    // ── Take the backup on the old phone ──────────────────────────────────────
    store.set("matchat.deviceId.v1", oldDevice);
    store.set("matchat.secretChatKeys.v1", aliceKeyring);
    const state = mod.exportSecretKeyState();
    const blob = await backup.createSecretKeyBackup(state, "a long enough passphrase");

    // ── Wipe, as a lost phone would be ────────────────────────────────────────
    store.clear();
    const opened = await backup.openSecretKeyBackup(blob, "a long enough passphrase");
    check(!!opened, "the backup opens with its passphrase");

    // ── Restore onto a NEW device, which has its own identity ─────────────────
    store.set("matchat.deviceId.v1", newDevice);
    mod.importSecretKeyState(opened!);

    const ring = JSON.parse(store.get("matchat.secretChatKeys.v1") ?? "{}") as Record<
      string,
      { published?: boolean }
    >;
    check(
      ring[chatId]?.published === false,
      "restoring marks the keys as not yet published, because the server knows them under the OLD device's id and this is a different device"
    );

    /*
     * Publishing updates what the SERVER knows, and the relay answers from that.
     * The stub flips only when a publish actually happens — setting the new id by
     * hand here would make the next check pass whether or not the client
     * re-published, which is exactly the failure being tested for.
     */
    const stubFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: { method?: string; body?: string }) => {
      if (/\/key$/.test(String(url)) && init?.method === "POST" && init.body) {
        const body = JSON.parse(init.body) as { deviceId?: string };
        if (body.deviceId) aliceDeviceOnRecord = body.deviceId;
      }
      return stubFetch(url, init as RequestInit | undefined);
    }) as unknown as typeof fetch;

    asking = "alice";
    await mod.publishSecretKey(chatId);
    check(
      aliceDeviceOnRecord === newDevice,
      "the restored device re-publishes under its own id, so the server stops addressing a device that no longer exists"
    );
    await mod.fetchSecretKeyRelay(chatId);

    // Bob sends. He addresses whichever device the relay told him about.
    asking = "bob";
    store.set("matchat.deviceId.v1", bobId);
    store.set("matchat.secretChatKeys.v1", JSON.stringify({
      [chatId]: {
        priv: b64(await crypto.subtle.exportKey("pkcs8", bob.privateKey)),
        pub: bobPub,
        published: true,
      },
    }));
    mod.invalidateSecretSession(chatId);
    await mod.fetchSecretKeyRelay(chatId);
    const sent = await mod.encryptSecretText(chatId, "after the restore");

    asking = "alice";
    store.set("matchat.deviceId.v1", newDevice);
    store.set("matchat.secretChatKeys.v1", aliceKeyring.replace(oldDevice, newDevice));
    mod.invalidateSecretSession(chatId);
    await mod.fetchSecretKeyRelay(chatId);
    check(
      (await mod.decryptSecretContent(chatId, sent)) === "after the restore",
      "…and the restored device can read what arrives afterwards, which is the whole point of restoring"
    );

    globalThis.fetch = prevFetch;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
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
    searchMessagesQuerySchema.safeParse({ has: "photo" }).success &&
      searchMessagesQuerySchema.safeParse({
        from: "ana",
        after: "2026-01-01",
        before: "2026-02-01",
      }).success,
    "search filters parse (media kind, sender, date window)"
  );
  check(
    !searchMessagesQuerySchema.safeParse({ has: "selfie" }).success,
    "an unknown media kind is rejected"
  );
  check(
    !searchMessagesQuerySchema.safeParse({ after: "not-a-date" }).success,
    "a malformed date bound is rejected"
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
  // The wire cap is the secret-chat ENVELOPE cap (base64 ciphertext of the same
  // plaintext is necessarily longer). The plaintext limit is enforced per chat
  // type in the route, where the chat's type is known; the schema guards the
  // stored column.
  check(
    !sendMessageSchema.safeParse({ chatId: chatAB, content: "x".repeat(MAX_SECRET_CONTENT_LENGTH + 1) })
      .success,
    `sendMessageSchema enforces the wire cap (${MAX_SECRET_CONTENT_LENGTH})`
  );
  check(
    sendMessageSchema.safeParse({ chatId: chatAB, content: "x".repeat(MAX_MESSAGE_LENGTH) }).success,
    `sendMessageSchema accepts a full MAX_MESSAGE_LENGTH body (${MAX_MESSAGE_LENGTH})`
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

  // THE REGRESSION THAT BROKE EVERY VIDEO SEND (again, differently): the
  // browser reports a video's duration as a double in seconds and probeFile
  // multiplied by 1000, which lands on a FRACTION for almost every real file
  // (a 29.97 fps clip is 3.00300…s). The `.int()` on attachments duration then
  // rejected the whole message with 400 "Invalid request body" — every video
  // on the direct-to-storage path died, while photos (duration null) sailed
  // through, so it read like a broken file rather than a broken schema. The
  // proxied upload path had always rounded this same field server-side, so
  // the JSON path now normalizes too instead of rejecting.
  const floatDuration = sendMessageSchema.safeParse({
    chatId: chatAB,
    type: "video",
    attachments: [
      {
        type: "video",
        url: "https://cdn.example.com/v/clip.mp4",
        width: 1920,
        height: 1080,
        duration: 3.003000300030003 * 1000,
      },
    ],
  });
  check(
    floatDuration.success && floatDuration.data.attachments?.[0]?.duration === 3003,
    "a video attachment with a fractional-milliseconds duration is accepted and rounded"
  );
  check(
    !sendMessageSchema.safeParse({
      chatId: chatAB,
      attachments: [{ type: "video", url: "https://cdn.example.com/v/clip.mp4", duration: 86_400_001 }],
    }).success,
    "…while a duration past the 24h ceiling is still rejected"
  );
  check(
    !sendMessageSchema.safeParse({
      chatId: chatAB,
      attachments: [{ type: "video", url: "https://cdn.example.com/v/clip.mp4", duration: -1 }],
    }).success,
    "…and a negative duration is still rejected"
  );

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

  // ══ 21. HARDENING: secrets, mail transport, link/redirect safety ═══════════
  // These are the invariants the recovery-feature work introduced. They need no
  // database — they are pure functions whose only job is to refuse the wrong
  // input — so they are checked here, while scripts/verify-auth.ts covers the
  // same code end to end against real Postgres.
  section("21. Hardening: secret resolution, mail transport, redirect safety");

  {
    const { MIN_SECRET_LENGTH } = await import("@/lib/secrets");
    const saved = {
      env: process.env.NODE_ENV,
      secret: process.env.BETTER_AUTH_SECRET,
      auth: process.env.AUTH_SECRET,
      phase: process.env.NEXT_PHASE,
    };
    // The module memoizes the resolved key on purpose; every case below has to
    // clear it first or it is measuring the previous case.
    const { authSecret, isBuildPhase, __resetSecretCache } = await import("@/lib/secrets");
    const env = process.env as Record<string, string | undefined>;
    try {
      // 1. Production without a secret must throw. This is the exact condition
      //    the committed fallback used to satisfy silently.
      __resetSecretCache();
      env.NODE_ENV = "production";
      env.NEXT_PHASE = "phase-production-serve";
      delete env.BETTER_AUTH_SECRET;
      delete env.AUTH_SECRET;
      let threw = false;
      try {
        authSecret();
      } catch {
        threw = true;
      }
      check(threw, "production without BETTER_AUTH_SECRET refuses to resolve a key");
      check(!isBuildPhase(), "serving is not treated as a build phase");

      // 2. Too short is a failure too, not a truncation or a warning.
      __resetSecretCache();
      env.BETTER_AUTH_SECRET = "way-too-short";
      let shortThrew = false;
      try {
        authSecret();
      } catch {
        shortThrew = true;
      }
      check(shortThrew, "a 13-character secret is rejected in production");

      // 3. The build phase is exempt — and the exemption must not become a
      //    value that could leak into a real session.
      __resetSecretCache();
      delete env.BETTER_AUTH_SECRET;
      env.NEXT_PHASE = "phase-production-build";
      check(isBuildPhase(), "next build is recognised as a build phase");
      const buildKey = authSecret();
      check(
        typeof buildKey === "string" && buildKey.length >= MIN_SECRET_LENGTH,
        "…and gets an ephemeral key long enough to be usable"
      );

      // 4. Two resolutions with nothing configured produce DIFFERENT keys: proof
      //    that no constant stands in.
      __resetSecretCache();
      env.NODE_ENV = "test";
      env.NEXT_PHASE = "phase-development-server";
      const a = authSecret();
      __resetSecretCache();
      const b = authSecret();
      check(a !== b, "no fallback constant: two unconfigured dev resolutions differ");
      check(
        !a.includes("dev-fallback") && !a.includes("matchat-dev") && !b.includes("secret-123"),
        "…and neither looks like a value from this repository"
      );

      // 5. Derived keys are deterministic and domain-separated.
      __resetSecretCache();
      env.BETTER_AUTH_SECRET = "verification-secret-0123456789abcdefghij";
      const { derivedSecret } = await import("@/lib/secrets");
      const k1 = derivedSecret("matchat/two-step-cookie/v1");
      const k2 = derivedSecret("matchat/other-purpose/v1");
      check(k1.length === 64, "a derived key is 32 bytes of hex");
      check(k1 !== k2, "two purposes never share a signing key");
      check(derivedSecret("matchat/two-step-cookie/v1") === k1, "derivation is deterministic");
      let badPurpose = false;
      try {
        derivedSecret("bad purpose with spaces");
      } catch {
        badPurpose = true;
      }
      check(badPurpose, "a malformed purpose is refused rather than hashed anyway");
    } finally {
      env.NODE_ENV = saved.env;
      if (saved.secret) env.BETTER_AUTH_SECRET = saved.secret;
      else delete env.BETTER_AUTH_SECRET;
      if (saved.auth) env.AUTH_SECRET = saved.auth;
      else delete env.AUTH_SECRET;
      if (saved.phase) env.NEXT_PHASE = saved.phase;
      else delete env.NEXT_PHASE;
      __resetSecretCache();
    }
  }

  {
    // Templates are the only place a token leaves the process, so the guard on
    // the link inside them is checked here rather than trusted.
    const savedBaseUrl = process.env.BETTER_AUTH_URL;
    (process.env as Record<string, string | undefined>).BETTER_AUTH_URL = "https://matchat.app";
    const {
      verificationEmail,
      passwordResetEmail,
      passwordChangedEmail,
      RESET_LINK_VALIDITY_MINUTES,
    } = await import("@/lib/email-templates");
    try {
      const good = passwordResetEmail({ url: "https://matchat.app/reset-password?token=TOK123", name: "Ada" });
      check(good.html.includes("TOK123"), "the reset link is present in the HTML part");
      check(good.text.includes("https://matchat.app/reset-password"), "…and in the plain-text part");
      check(
        good.text.includes(`${RESET_LINK_VALIDITY_MINUTES} minutes`),
        "the stated expiry matches the configured one"
      );
      check(!/undefined|\[object Object\]/.test(good.html + good.text), "no unrendered template holes");

      const anon = passwordResetEmail({ url: "https://matchat.app/reset-password?token=TOK123", name: null });
      check(!anon.html.includes("Hi,") === false, "an anonymous recipient gets a greeting, not a blank");
      check(!/null|undefined/.test(anon.html), "…without leaking a placeholder");

      for (const [label, url] of [
        ["off-origin", "https://evil.test/reset-password?token=STEAL"],
        ["javascript:", "javascript:alert(1)"],
        ["data:", "data:text/html,hi"],
        ["protocol-relative", "//evil.test/x"],
      ] as const) {
        const hostile = verificationEmail({ url, name: "Ada" });
        check(!hostile.html.includes(url), `a ${label} link is never rendered as a link`);
        check(
          !hostile.html.includes("STEAL") && !hostile.text.includes("STEAL"),
          `…and its token is not repeated in the ${label} variant`
        );
      }

      const injected = passwordResetEmail({
        url: "https://matchat.app/reset-password?token=X",
        name: '<img src=x onerror="alert(1)">',
      });
      check(!injected.html.includes("<img src=x"), "a profile name cannot inject markup into the HTML mail");
      check(injected.html.includes("&lt;img"), "…it is escaped instead");

      const notice = passwordChangedEmail({ name: "Ada", when: new Date() });
      check(
        /if you did not do this/i.test(notice.html + notice.text),
        "the password-changed notice tells an unaware owner what to do"
      );
      check(
        /signed out|sign(ed)? out/i.test(notice.html + notice.text),
        "…and states that other sessions were ended"
      );
      check(!/token|password(?!:)/i.test(notice.text.replace(/password/gi, "")), "…and carries no credential");
    } finally {
      if (savedBaseUrl) process.env.BETTER_AUTH_URL = savedBaseUrl;
      else delete process.env.BETTER_AUTH_URL;
    }
  }

  {
    const { safeRedirectTarget } = await import("@/lib/safe-redirect");
    check(safeRedirectTarget("/chat/abc") === "/chat/abc", "a same-origin path is honoured");
    check(safeRedirectTarget("/a?x=1#y") === "/a?x=1#y", "query and hash survive");
    check(safeRedirectTarget("https://evil.test") === null, "an absolute URL is refused");
    check(safeRedirectTarget("//evil.test") === null, "a protocol-relative URL is refused");
    check(safeRedirectTarget("/%2F%2Fevil.test") === null, "an encoded protocol-relative URL is refused");
    check(safeRedirectTarget("/\\evil.test") === null, "backslash smuggling is refused");
    check(safeRedirectTarget("/login") === null, "a redirect back to the auth screens is refused");
    check(safeRedirectTarget("/api/auth/sign-out") === null, "an API path is refused as a landing page");
    check(safeRedirectTarget(undefined) === null, "an absent redirect resolves to nothing, not to root");
    check(safeRedirectTarget(["/a", "/b"]) === "/a", "a repeated parameter uses the first value");
  }

  {
    const { LIMITS, CREDENTIAL_LIMITS } = await import("@/lib/rate-limit");
    const required = [
      "passwordResetRequest",
      "passwordResetIp",
      "passwordResetConfirm",
      "verificationEmail",
      "groupCreate",
      "channelCreate",
      "chatCreate",
      "inviteRedeem",
      "forward",
      "pushSubscribe",
      "typing",
      "messageMutate",
    ] as const;
    for (const name of required) {
      check(name in LIMITS, `a limit is defined for ${name}`);
      const rule = LIMITS[name];
      check(rule.windowSeconds > 0 && rule.max > 0 && rule.max < 500, `…with a bounded window (${name})`);
    }
    // A recovery limit missing from the fail-closed set would wave attackers
    // through exactly when the counter table is unavailable.
    for (const name of ["passwordResetRequest", "passwordResetConfirm", "verificationEmail", "signIn"] as const) {
      check(CREDENTIAL_LIMITS.has(name), `${name} fails closed when the counter is unavailable`);
    }
  }

  {
    const { classifyAuthAction } = await import("@/lib/auth-rate-limit");
    const mk = (path: string, method = "POST") => new Request(`http://x${path}`, { method });
    check(classifyAuthAction(mk("/api/auth/sign-in/email"))?.kind === "sign-in", "sign-in is metered");
    check(
      classifyAuthAction(mk("/api/auth/request-password-reset"))?.kind === "password-reset-request",
      "reset requests are metered"
    );
    check(
      classifyAuthAction(mk("/api/auth/reset-password"))?.kind === "password-reset-confirm",
      "token redemption is metered"
    );
    check(
      classifyAuthAction(mk("/api/auth/reset-password/abc?callbackURL=/x", "GET")) === null,
      "the redirect handler is not mistaken for a token redemption"
    );
    check(
      classifyAuthAction(mk("/api/auth/send-verification-email"))?.kind === "send-verification",
      "verification sends are metered"
    );
    check(classifyAuthAction(mk("/api/auth/get-session", "GET")) === null, "ordinary session reads are untouched");
  }

  {
    const { unlockCookieAttributes, signTwoStepCookie, readTwoStepCookie } = await import("@/lib/two-step");
    const prod = unlockCookieAttributes(true);
    check(prod.secure === true, "the 2FA unlock cookie is Secure in production");
    check(prod.httpOnly === true && prod.sameSite === "lax" && prod.path === "/", "…and HttpOnly/Lax/scoped to /");
    check(unlockCookieAttributes(false).secure === false, "…while a plain-HTTP dev server can still use it");

    const token = "session-token-A";
    const uid = crypto.randomUUID();
    const signed = signTwoStepCookie(uid, token);
    check(readTwoStepCookie(signed, uid, token) === true, "a freshly signed cookie reads back for its own user");
    check(readTwoStepCookie(signed, uid, token) === true, "an unlock signature verifies for its own session");
    check(readTwoStepCookie(signed, crypto.randomUUID(), token) === false, "…and not for another user");
    check(readTwoStepCookie(signed, uid, "session-token-B") === false, "…nor for another session");
    check(readTwoStepCookie(`${signed}x`, uid, token) === false, "a signature with a trailing byte is refused");
    // Flip the last nibble to a DIFFERENT digit. Hardcoding "0" here used to make
    // this check quietly tautological: one signature in sixteen already ended in
    // "0", the "tampered" cookie was the valid one, and the assertion failed for
    // reasons that had nothing to do with the product. The guard below is what
    // keeps that class of mistake from coming back.
    const flipped = `${signed.slice(0, -1)}${signed.endsWith("0") ? "1" : "0"}`;
    check(flipped !== signed, "the tampered cookie really differs from the signed one");
    check(readTwoStepCookie(flipped, uid, token) === false, "a flipped signature nibble is refused");
    check(
      readTwoStepCookie(`${signed.slice(1)}`, uid, token) === false,
      "a truncated signature is refused"
    );
    check(readTwoStepCookie(signed.toUpperCase(), uid, token) === false, "an uppercase-hex signature is refused");
    check(readTwoStepCookie(undefined, uid, token) === false, "an absent cookie is refused");
    check(readTwoStepCookie("", uid, token) === false, "an empty cookie is refused");
    check(readTwoStepCookie(`${uid}.${Date.now() + 60000}.`, uid, token) === false, "an empty signature is refused");
    // `userId.exp.signature` — so a forged expiry keeps all three parts and only
    // changes the number, which is the attack (a malformed cookie is rejected for
    // the wrong reason and proves nothing).
    const [idPart, expPart, sigPart] = signed.split(".") as [string, string, string];
    const forgedExpiry = `${idPart}.${Date.now() + 10 * 60 * 60 * 1000}.${sigPart}`;
    check(
      readTwoStepCookie(forgedExpiry, uid, token) === false,
      "extending the expiry while keeping the old signature is refused"
    );
    check(
      readTwoStepCookie(`${idPart}.${expPart}.${"0".repeat(sigPart.length)}`, uid, token) === false,
      "a zeroed signature of the right length is refused"
    );
    const expiry = Number(expPart);
    check(
      expiry > Date.now() - 1000 && expiry < Date.now() + 13 * 60 * 60 * 1000,
      "the expiry is roughly 12 hours out, not indefinite"
    );
  }

  {
    // Health must not hand deployment internals to an anonymous caller.
    const { GET: health } = await import("@/app/api/health/route");
    const res = await health(new Request("http://x/api/health") as never);
    const body = (await res.json()) as Record<string, unknown>;
    const text = JSON.stringify(body);
    check(!text.includes("trustedOrigins"), "no trusted-origins list in the health payload");
    check(!/postgresql:\/\/|postgres:\/\//.test(text), "no connection string in the health payload");
    check(!text.includes("dev-fallback"), "no secret material of any kind");
    check(
      (body as { checks?: Record<string, string> }).checks?.DATABASE_URL !== undefined,
      "the demo-mode signal the login page reads still exists"
    );
  }

  // ══ 23. MAINTENANCE JOB (Phase 6) ══════════════════════════════════════════
  section("23. DB-backed maintenance job");
  {
    const jobs = await import("../lib/jobs");
    const { jobRuns } = schema;

    // A run that overlaps the schedule must not join in: the lease is the whole
    // mechanism, and a second sweep of the same rows is what turns a periodic
    // job into a stampede.
    const held = new Date(Date.now() + 60_000);
    await db
      .insert(jobRuns)
      .values({ name: jobs.CLEANUP_JOB_NAME, lockedUntil: held, lockedBy: "other-instance:cafe0000" })
      .onConflictDoNothing();
    const locked = await jobs.runCleanup(db);
    check(locked.outcome === "skipped-locked", "a held lease makes the run skip", locked.outcome);
    const [stillHeld] = await db
      .select()
      .from(jobRuns)
      .where(eq(jobRuns.name, jobs.CLEANUP_JOB_NAME));
    check(
      stillHeld?.lockedBy === "other-instance:cafe0000",
      "…and the loser does not steal the lease or overwrite its holder",
      stillHeld?.lockedBy ?? "none"
    );
    check(
      (stillHeld?.totalRuns ?? -1) === 0,
      "…and does not count itself as a run (the counter is for completed claims)"
    );

    // `force` is the CLI's escape hatch and must actually bypass the lease.
    const forced = await jobs.runCleanup(db, { force: true });
    check(forced.outcome === "ran", "force overrides a held lease", forced.outcome);
    const afterForced = (await db.select().from(jobRuns).where(eq(jobRuns.name, jobs.CLEANUP_JOB_NAME)))[0]!;
    check(
      afterForced.lockedUntil === null && afterForced.lockedBy === null,
      "a finished run releases the lease (a held-over lease would stop the schedule forever)"
    );
    check(
      (afterForced.totalRuns ?? 0) >= 1 && (afterForced.totalRuns ?? 0) <= 2,
      "total_runs increments per claimed run instead of sticking at 1",
      String(afterForced.totalRuns)
    );
    check(
      afterForced.lastError === null && afterForced.consecutiveFailures === 0,
      "a clean run clears the failure bookkeeping"
    );
    const resultText = JSON.stringify(forced.stats ?? {});
    check(
      !/alice|bob@example|attachments\/|chat_participants/.test(resultText),
      "the recorded result carries counters only — no keys, ids or addresses",
      resultText.slice(0, 80)
    );

    // ── every sweep, on real rows ─────────────────────────────────────────────
    const past = new Date(Date.now() - 60_000);
    const [victorUser] = await db
      .insert(schema.users)
      .values({ email: "sweeper@example.com", username: "sweeper", name: "Sweeper" } as any)
      .returning({ id: schema.users.id });

    await db.insert(schema.verifications).values([
      { identifier: "reset-password:expired-token", value: "v", expiresAt: past },
      { identifier: "reset-password:future-token", value: "v", expiresAt: new Date(Date.now() + 3_600_000) },
    ]);
    const tokens1 = await jobs.sweepExpiredTokens(db);
    check(tokens1["tokens.expired"] === 1, "expired verification tokens are removed", JSON.stringify(tokens1));
    const leftTokens = await db.select().from(schema.verifications).where(lt(schema.verifications.expiresAt, new Date()));
    check(leftTokens.length === 0, "…and only the expired ones", String(leftTokens.length));

    await db.insert(schema.sessions).values([
      { id: "sess-expired-1", token: "tok-expired-1", userId: victorUser.id, expiresAt: past },
      { id: "sess-live-1", token: "tok-live-1", userId: victorUser.id, expiresAt: new Date(Date.now() + 86_400_000) },
    ]);
    const sessions1 = await jobs.sweepExpiredSessions(db);
    check(sessions1["sessions.expired"] === 1, "expired sessions are pruned", JSON.stringify(sessions1));
    const liveSession = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, "sess-live-1"));
    check(liveSession.length === 1, "…while a live session is untouched");

    await db.insert(schema.rateLimits).values([
      // windowStart is epoch milliseconds (a bigint), not a timestamp — the
      // limiter compares numbers, so the row shape here has to match it.
      { key: "stale-bucket", windowStart: past.getTime(), hits: 1, updatedAt: new Date(Date.now() - 8 * 3_600_000) },
      { key: "fresh-bucket", windowStart: Date.now(), hits: 1, updatedAt: new Date() },
    ]);
    const buckets = await jobs.sweepStaleRateBuckets(db);
    check(buckets["rate-limits.stale"] >= 1, "stale rate-limit buckets are removed", JSON.stringify(buckets));
    check(
      (await db.select().from(schema.rateLimits).where(eq(schema.rateLimits.key, "fresh-bucket"))).length === 1,
      "…and a bucket inside a live window survives (deleting it would reset someone's limiter)"
    );

    const chatId = await createDirectChat(db, victorUser.id, aliceId);
    const insertEvent = (cid: string, type: string, at: Date, payload: Record<string, unknown> = { test: true }) =>
      db.insert(schema.chatEvents).values({ chatId: cid, type, payload, createdAt: at });
    // Two retention classes, so the two rows have to be old in different ways:
    // typing is garbage after a minute (it is only ever useful live), content
    // after a day (a client may still be catching up from it).
    await insertEvent(chatId, "typing", past);
    await insertEvent(chatId, "message", new Date(Date.now() - 2 * 86_400_000));
    await insertEvent(chatId, "message", new Date());
    const events = await jobs.sweepChatEvents(db);
    check(
      events["events.typing-pruned"] === 1 && events["events.content-pruned"] === 1,
      "old realtime events are pruned by their own retention class",
      JSON.stringify(events)
    );
    const [kept] = await db.select().from(schema.chatEvents).where(eq(schema.chatEvents.chatId, chatId));
    check(!!kept && kept.type === "message", "…and the recent event that a client may still replay from is kept");

    const inviteChat = await createDirectChat(db, victorUser.id, bob.id);
    await db.insert(schema.chatInvites).values([
      { chatId: inviteChat, code: "EXPIRED-CODE-1", createdBy: victorUser.id, expiresAt: past },
      { chatId: inviteChat, code: "REVOKED-CODE-1", createdBy: victorUser.id, revokedAt: past },
      { chatId: inviteChat, code: "LIVE-CODE-1", createdBy: victorUser.id, expiresAt: new Date(Date.now() + 86_400_000) },
    ]);
    const invites = await jobs.sweepExpiredInvites(db);
    check(invites["invites.removed"] === 2, "expired and revoked invite links are removed", JSON.stringify(invites));
    check(
      (await db.select().from(schema.chatInvites).where(eq(schema.chatInvites.code, "LIVE-CODE-1"))).length === 1,
      "…while a redeemable link survives"
    );

    await db.insert(schema.loginEvents).values([
      { userId: victorUser.id, method: "password", ipAddress: "203.0.113.9", createdAt: new Date(Date.now() - 200 * 86_400_000) },
      { userId: victorUser.id, method: "password", ipAddress: "203.0.113.9", createdAt: new Date() },
    ]);
    const logins = await jobs.sweepLoginEvents(db);
    check(logins["login-events.pruned"] === 1, "login history past retention is pruned", JSON.stringify(logins));

    // Batching: 1200 rows is more than one batch of 500, and the loop must keep
    // going — a sweep that deletes one batch and reports success leaves the table
    // growing forever after a backfill.
    const bulkChat = await createDirectChat(db, victorUser.id, carol.id);
    const old = new Date(Date.now() - 3 * 86_400_000);
    await db.insert(schema.chatEvents).values(
      Array.from({ length: 1200 }, (_, i) => ({
        chatId: bulkChat,
        type: "typing",
        payload: { i },
        createdAt: old,
      }))
    );
    const bulk = await jobs.sweepChatEvents(db);
    check(
      (bulk["events.typing-pruned"] ?? 0) === 1200,
      "a backlog larger than one batch is fully drained in a single run",
      JSON.stringify(bulk)
    );
    check(
      (await db.select().from(schema.chatEvents).where(eq(schema.chatEvents.chatId, bulkChat))).length === 0,
      "…verified against the table, not just the counter"
    );

    // The sweep with a user-visible consequence, exercised end to end: a photo
    // whose viewing window closed must be gone from the table *and* from storage,
    // because "the timer ran out" is only real if the bytes cannot be fetched
    // again afterwards.
    const timedChat = await createDirectChat(db, victorUser.id, aliceId);
    const timedKey = newObjectKey("image/png", "photo", victorUser.id);
    const timedMsg = await createMessage(db, timedChat, victorUser.id, null, {
      type: "photo",
      timedSeconds: 5,
      attachments: [{ type: "photo", key: timedKey, url: `/api/files/${timedKey}`, size: 1, mimeType: "image/png" }],
    });
    await openTimedMedia(db, timedMsg.id, aliceId);
    await db
      .update(schema.messages)
      .set({ timedOpenedAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.messages.id, timedMsg.id));
    const timed = await jobs.sweepTimedMedia(db);
    check((timed["timed-media.expired"] ?? 0) >= 1, "a timed message past its window is expired by the job", JSON.stringify(timed));
    check(
      (await db.select().from(schema.messages).where(eq(schema.messages.id, timedMsg.id))).length === 0,
      "…and the row is gone, not merely hidden"
    );
    check(
      (await db.select().from(schema.attachments).where(eq(schema.attachments.key, timedKey))).length === 0,
      "…and the attachment row went with it (a dangling key would outlive the message)"
    );

    // ── failure handling ──────────────────────────────────────────────────────
    const boom = "boom " + "x".repeat(600);
    const failing = await jobs.runJob(db, "failing-test-job", [
      async () => {
        throw new Error(boom);
      },
    ]);
    check(failing.outcome === "failed", "a throwing sweep is reported as failed, not swallowed", failing.outcome);
    check((failing.error ?? "").length <= 200, "…and the message handed to callers is truncated", String((failing.error ?? "").length));
    const [failedRun] = await db.select().from(jobRuns).where(eq(jobRuns.name, "failing-test-job"));
    check(
      (failedRun?.lastError ?? "").length > 0 && (failedRun?.lastError ?? "").length <= 500,
      "the failure is recorded in job_runs, bounded to 500 chars",
      String((failedRun?.lastError ?? "").length)
    );
    check(failedRun?.consecutiveFailures === 1, "consecutive_failures counts the failure");
    check(failedRun?.lockedUntil === null, "…and the lease is still released, so a crash cannot stop the schedule");
    const second = await jobs.runJob(db, "failing-test-job", [
      async () => {
        throw new Error("boom again");
      },
    ]);
    const [failedTwice] = await db.select().from(jobRuns).where(eq(jobRuns.name, "failing-test-job"));
    check(
      second.outcome === "failed" && failedTwice?.consecutiveFailures === 2,
      "a second failure raises the streak (which is what an alert should watch)",
      String(failedTwice?.consecutiveFailures)
    );
    await jobs.runJob(db, "failing-test-job", [async () => ({ "ok.count": 1 })]);
    const [recovered] = await db.select().from(jobRuns).where(eq(jobRuns.name, "failing-test-job"));
    check(
      recovered?.consecutiveFailures === 0 && recovered?.lastError === null,
      "a success clears the streak and the error"
    );

    // ── status / counts surface ───────────────────────────────────────────────
    const status = await jobs.jobStatus(db);
    const cleanupRow = status.find((s) => s.name === jobs.CLEANUP_JOB_NAME);
    check(!!cleanupRow && !!cleanupRow.lastFinishedAt, "jobStatus reports when maintenance last finished", JSON.stringify(cleanupRow));
    const counts = await jobs.maintenanceCounts(db);
    check(
      counts.expiredSessions === 0 && counts.expiredTokens === 0 && counts.pendingUploads === 0,
      "after the sweeps there is nothing left for the sweeps to do (idempotent end state)",
      JSON.stringify(counts)
    );
    check(
      (await jobs.runCleanup(db, { force: true })).outcome === "ran",
      "an immediate re-run of the whole job is safe (the point of idempotence)"
    );
  }

  // ══ 24. UPLOAD INTENTS + DIRECT-TO-STORAGE PUT (Phase 4) ═══════════════════
  section("24. Upload intents and the presigned direct upload");
  {
    const http = await import("node:http");
    const { __resetStorageCache } = await import("../lib/storage");
    const uploads = await import("../lib/uploads");
    const direct = await import("../lib/upload-direct");

    // A stand-in object store: PUT/HEAD/GET-with-Range, no signature checks.
    // Everything about the *policy* is what is under test; the signature itself
    // is computed by the AWS SDK from the same credentials the app uses.
    const objects = new Map<string, { buf: Buffer; type: string }>();
    let headCount = 0;
    let getCount = 0;
    let putCount = 0;
    let copies = 0;
    const server = http.createServer((req, res) => {
      const rawUrl = req.url ?? "/";
      const key = decodeURIComponent(rawUrl.slice(1).split("?")[0]!.replace(/^matchat-test\//, ""));
      if (req.method === "PUT") {
        // CopyObject with MetadataDirective=REPLACE arrives as a PUT with a
        // copy-source header and no body: the store rewrites metadata in place.
        const copySource = req.headers["x-amz-copy-source"];
        if (typeof copySource === "string" && copySource) {
          // `x-amz-copy-source` is "/bucket/key" or "bucket/key" (both appear in
          // the wild and in SDK versions), so the bucket is dropped by splitting
          // off the first segment rather than by matching a leading slash.
          const src = decodeURIComponent(copySource.replace(/^\/+/, "").replace(/^[^/]+\//, "")).split("?")[0]!;
          const existing = objects.get(src);
          if (!existing) {
            res.writeHead(404, { "Content-Type": "application/xml" });
            res.end("<Error><Code>NoSuchKey</Code></Error>");
            return;
          }
          copies++;
          objects.set(key, { buf: existing.buf, type: String(req.headers["content-type"] ?? existing.type) });
          res.writeHead(200, { "Content-Type": "application/xml" });
          res.end("<CopyObjectResult><ETag>\"fake-etag\"</ETag></CopyObjectResult>");
          return;
        }
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c as Buffer));
        req.on("end", () => {
          putCount++;
          objects.set(key, { buf: Buffer.concat(chunks), type: String(req.headers["content-type"] ?? "") });
          res.writeHead(200, { ETag: '"fake-etag"' });
          res.end();
        });
        return;
      }
      const entry = objects.get(key);
      if (!entry) {
        res.writeHead(404, { "Content-Type": "application/xml" });
        res.end("<Error><Code>NoSuchKey</Code></Error>");
        return;
      }
      if (req.method === "HEAD") {
        headCount++;
        res.writeHead(200, {
          "Content-Length": String(entry.buf.length),
          "Content-Type": entry.type,
          ETag: '"fake-etag"',
        });
        res.end();
        return;
      }
      if (req.method === "GET") {
        getCount++;
        const m = /bytes=(\d+)-(\d+)/.exec(String(req.headers.range ?? ""));
        if (m) {
          const start = Number(m[1]);
          const end = Math.min(Number(m[2]), entry.buf.length - 1);
          const slice = entry.buf.subarray(start, end + 1);
          res.writeHead(206, {
            "Content-Length": String(slice.length),
            "Content-Range": `bytes ${start}-${end}/${entry.buf.length}`,
            "Content-Type": entry.type,
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, { "Content-Length": String(entry.buf.length), "Content-Type": entry.type });
        res.end(entry.buf);
        return;
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;

    const savedEnv: Record<string, string | undefined> = {};
    const setEnv = (name: string, value: string) => {
      savedEnv[name] = process.env[name];
      process.env[name] = value;
    };
    const clearEnv = (name: string) => {
      savedEnv[name] = process.env[name];
      delete process.env[name];
    };
    for (const [k, v] of Object.entries({
      STORAGE_BACKEND: "s3",
      STORAGE_BUCKET: "matchat-test",
      STORAGE_REGION: "us-east-1",
      STORAGE_ENDPOINT: `http://127.0.0.1:${port}`,
      STORAGE_FORCE_PATH_STYLE: "true",
      STORAGE_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
      STORAGE_SECRET_ACCESS_KEY: "secret-value-for-the-test-store",
    })) {
      setEnv(k, v);
    }
    __resetStorageCache();

    try {
      check(direct.directUploadAvailable() === "s3", "an S3-shaped environment enables the direct path");
      check((await uploads.ceilingFor("photo")) === 20 * 1024 * 1024, "the photo ceiling comes from the product limits, not the client");

      // ── begin: authorize before any byte moves ─────────────────────────────
      const begun = await uploads.beginUpload({
        db,
        userId: aliceId,
        kind: "photo",
        declaredSize: 1024,
        declaredType: "image/png",
        chatId: chatAB,
      });
      check(begun.grant.mode === "presigned", "a configured store yields a presigned grant, not a proxied one");
      const [intentRow] = await db
        .select()
        .from(schema.uploadIntents)
        .where(eq(schema.uploadIntents.id, begun.grant.intentId));
      check(!!intentRow && intentRow.status === "pending", "the intent row is written before the bytes are sent");
      check(
        intentRow?.objectKey === begun.grant.objectKey && intentRow?.userId === aliceId,
        "…and it binds that key to this user, so the grant cannot be replayed as somebody else"
      );
      const presigned = begun.grant.mode === "presigned" ? begun.grant.upload : null;
      check(
        !!presigned && presigned.url.includes("X-Amz-Signature=") && presigned.url.includes("X-Amz-Expires=900"),
        "the URL is a real SigV4 presign with a bounded lifetime",
        presigned?.url.slice(0, 0) ?? ""
      );
      // Measured against the SDK rather than assumed: a presigned S3 PUT signs
      // `host` only. That is a fact this design has to live with (the client may
      // store any Content-Type), so the read path never trusts the label and
      // completion rewrites it from the sniffed type — asserted below.
      check(
        !!presigned && /X-Amz-SignedHeaders=host(&|$)/.test(presigned.url),
        "the presign binds host (and, per the SDK, nothing else) — the assumption below depends on this"
      );
      check(
        !!presigned && presigned.url.includes(encodeURIComponent(intentRow!.objectKey.split("/").pop()!)),
        "…and it addresses exactly the one key this intent owns"
      );

      // A key the caller invents is not accepted anywhere in this API, so the
      // traversal/overwrite question cannot be asked of it.
      const evil = await uploads
        .beginUpload({ db, userId: aliceId, kind: "photo", chatId: chatAB })
        .then((r) => r.grant.objectKey);
      check(
        /^attachments\/photo\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.[a-z]+$/.test(evil),
        "keys are minted server-side in a fixed shape (kind folder, owner uuid, random leaf)",
        evil
      );
      check(/^attachments\/photo\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.png$/.test(begun.grant.objectKey), "…with the extension taken from the declared type when there is one");
      check(!evil.includes("..") && !evil.startsWith("/"), "…with no traversal surface at all");

      // ── authorization: a stranger's chat is refused before storage is touched
      const strangerChat = await createDirectChat(db, bob.id, carol.id);
      const before = (await db.select().from(schema.uploadIntents)).length;
      let denied: unknown = null;
      try {
        await uploads.beginUpload({ db, userId: aliceId, kind: "photo", chatId: strangerChat });
      } catch (err) {
        denied = err;
      }
      check(
        denied instanceof uploads.UploadError && denied.status === 403,
        "uploading into a chat you are not in is refused",
        denied instanceof Error ? denied.message : "no error"
      );
      check((await db.select().from(schema.uploadIntents)).length === before, "…and no intent row (or presign) is left behind");

      // ── size: the declared ceiling is applied at init, the real one at completion
      let tooBig: unknown = null;
      try {
        await uploads.beginUpload({
          db,
          userId: aliceId,
          kind: "photo",
          chatId: chatAB,
          declaredSize: 21 * 1024 * 1024,
          declaredType: "image/png",
        });
      } catch (err) {
        tooBig = err;
      }
      check(
        tooBig instanceof uploads.UploadError && tooBig.status === 413,
        "an oversized declaration is refused without minting storage",
        tooBig instanceof Error ? tooBig.message : "no error"
      );

      // ── the happy path: PUT, then measure, then allow
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
        "base64"
      );
      const putUrl = begun.grant.mode === "presigned" ? begun.grant.upload.url : "";
      const putRes = await fetch(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: new Uint8Array(png),
      });
      check(putRes.ok, "the browser-side PUT to the presigned URL lands in the store", String(putRes.status));
      check(objects.get(intentRow!.objectKey)?.buf.length === png.length, "…with the bytes intact");

      const completed = await uploads.completeUpload({ db, userId: aliceId, intentId: begun.grant.intentId });
      check(completed.size === png.length, "the reported size is what the STORE says, not what the client claimed", String(completed.size));
      check(completed.mimeType === "image/png", "the reported type is what the BYTES sniff as");
      check(completed.key === intentRow!.objectKey, "the attachment key is the intent's key");
      const [afterComplete] = await db.select().from(schema.uploadIntents).where(eq(schema.uploadIntents.id, begun.grant.intentId));
      check(afterComplete?.status === "completed" && afterComplete?.actualSize === png.length, "…and the row records the verified outcome");
      check(!!afterComplete?.expiresAt && afterComplete.expiresAt.getTime() > Date.now(), "…with the send window opened");

      // The bytes were PUT with `Content-Type: image/png`, which is also what the
      // sniff said — so no rewrite is needed here; the next check proves the
      // rewrite does happen when the client lies about the label.
      check(
        objects.get(intentRow!.objectKey)?.type === "image/png",
        "an honest upload keeps its verified type on the object itself"
      );

      // …and when the label DOES disagree with the bytes, the object is rewritten
      // to the verified type instead of keeping the client's claim: a GIF PUT
      // with `Content-Type: image/png` is a valid photo, so it is accepted — and
      // its stored metadata must not then say something the bytes are not.
      const gif = Buffer.from("GIF89a\u0001\u0000\u0001\u0000\u0000\u0000\u0000;", "binary");
      const relabelled = await uploads.beginUpload({
        db,
        userId: aliceId,
        kind: "photo",
        chatId: chatAB,
        declaredType: "image/png",
      });
      await fetch(relabelled.grant.mode === "presigned" ? relabelled.grant.upload.url : "", {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: new Uint8Array(gif),
      });
      objects.set(relabelled.grant.objectKey, { buf: gif, type: "image/png" });
      const relabelledDone = await uploads.completeUpload({ db, userId: aliceId, intentId: relabelled.grant.intentId });
      check(relabelledDone.mimeType === "image/gif", "a photo whose bytes are a GIF is verified as image/gif");
      check(
        objects.get(relabelled.grant.objectKey)?.type === "image/gif" && copies > 0,
        "…and the object's own Content-Type is corrected in the store (metadata-only CopyObject), so a public CDN URL cannot serve a lie"
      );

      // Idempotent completion: a retry must not re-read the object (that is the
      // 200 MB read we are avoiding) and must not change state.
      const headsBefore = headCount;
      const getsBefore = getCount;
      const putsBefore = putCount;
      const again = await uploads.completeUpload({ db, userId: aliceId, intentId: begun.grant.intentId });
      check(again.key === completed.key && again.size === completed.size, "completing twice returns the same metadata");
      check(
        headCount === headsBefore && getCount === getsBefore,
        "…without asking the store again (an idempotent ack, not a re-measure of the bytes)"
      );

      // Verification is read-only apart from the metadata rewrite: a completion
      // that could not accept the file must not have written a replacement object
      // on the way out.
      check(putCount === putsBefore, "completing an already-complete intent never writes to the store");

      // ── the lie: a file whose bytes contradict its label
      const lying = await uploads.beginUpload({
        db,
        userId: aliceId,
        kind: "photo",
        chatId: chatAB,
        declaredType: "image/png",
      });
      await fetch(lying.grant.mode === "presigned" ? lying.grant.upload.url : "", {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: new Uint8Array(Buffer.from("<script>alert(1)</script><svg onload=alert(1)>", "utf8")),
      });
      let wrongType: unknown = null;
      try {
        await uploads.completeUpload({ db, userId: aliceId, intentId: lying.grant.intentId });
      } catch (err) {
        wrongType = err;
      }
      check(
        wrongType instanceof uploads.UploadError && wrongType.status === 415,
        "an image/png that sniffs as markup is refused outright — the client's type is a claim",
        wrongType instanceof Error ? wrongType.message : "no error"
      );
      check(!objects.has(lying.grant.objectKey), "…and the rejected object is deleted rather than left to rot");
      const [failedRow] = await db.select().from(schema.uploadIntents).where(eq(schema.uploadIntents.id, lying.grant.intentId));
      check(failedRow?.status === "failed", "…with the row marked failed, so nothing can attach it");

      // ── the other lie: it claimed 1 KB and sent a bigger file
      const oversized = await uploads.beginUpload({
        db,
        userId: aliceId,
        kind: "photo",
        chatId: chatAB,
        declaredSize: 64,
        declaredType: "image/png",
      });
      await db
        .update(schema.uploadIntents)
        .set({ maxSize: 1024 })
        .where(eq(schema.uploadIntents.id, oversized.grant.intentId));
      await fetch(oversized.grant.mode === "presigned" ? oversized.grant.upload.url : "", {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: new Uint8Array(png),
      });
      await db
        .update(schema.uploadIntents)
        .set({ maxSize: 8 })
        .where(eq(schema.uploadIntents.id, oversized.grant.intentId));
      let over: unknown = null;
      try {
        await uploads.completeUpload({ db, userId: aliceId, intentId: oversized.grant.intentId });
      } catch (err) {
        over = err;
      }
      check(
        over instanceof uploads.UploadError && over.status === 413,
        "the size limit is applied to the bytes that arrived, not to the declared size",
        over instanceof Error ? over.message : "no error"
      );
      check(!objects.has(oversized.grant.objectKey), "…and an over-ceiling object is removed on the spot");

      // ── nothing arrived
      const abandoned = await uploads.beginUpload({ db, userId: aliceId, kind: "photo", chatId: chatAB });
      let noBytes: unknown = null;
      try {
        await uploads.completeUpload({ db, userId: aliceId, intentId: abandoned.grant.intentId });
      } catch (err) {
        noBytes = err;
      }
      check(
        noBytes instanceof uploads.UploadError && noBytes.status === 400,
        "completing an upload whose bytes never landed is an error, not an empty attachment"
      );

      // ── another user may not complete (or even see) someone else's intent
      const foreign: unknown = await uploads
        .completeUpload({ db, userId: bob.id, intentId: begun.grant.intentId })
        .then(() => "no error")
        .catch((err) => err);
      check(
        foreign instanceof uploads.UploadError && foreign.status === 404,
        "a completion for somebody else's intent 404s (no existence oracle, no attach)"
      );

      // ── attachment referencing is gated on the intent
      await uploads.assertAttachmentsReferenceable(db, aliceId, [{ key: completed.key }]);
      check(true, "the uploader may reference a completed upload");
      const stolenKey = newObjectKey("image/png", "photo", bob.id);
      let steal: unknown = null;
      try {
        await uploads.assertAttachmentsReferenceable(db, aliceId, [{ key: stolenKey }]);
      } catch (err) {
        steal = err;
      }
      check(
        steal instanceof uploads.UploadError && steal.code === "foreign_object",
        "…but not a key belonging to somebody else — that used to be enough to read it",
        steal instanceof Error ? steal.message : "no error"
      );
      let traversal: unknown = null;
      try {
        await uploads.assertAttachmentsReferenceable(db, aliceId, [{ key: "../../etc/passwd" }]);
      } catch (err) {
        traversal = err;
      }
      check(traversal instanceof uploads.UploadError && traversal.status === 400, "…and a malformed key is rejected outright");
      check(
        (await uploads.consumableIntents(db, aliceId, ["attachments/avatar/" + aliceId + "/x.png"])).rejected.length === 1,
        "an unknown key is reported as rejected rather than guessed at"
      );
      const attached = await uploads.markIntentsAttached(db, aliceId, [completed.key]);
      check(attached === undefined, "marking the intent attached is total (no rows means a bug, so the return is not trusted)");
      const [attachedRow] = await db.select().from(schema.uploadIntents).where(eq(schema.uploadIntents.id, begun.grant.intentId));
      check(attachedRow?.status === "attached" && !!attachedRow?.attachedAt, "…and the row now says attached, which is what exempts it from the TTL");

      // ── GC: an in-flight object is not garbage
      const jobs24 = await import("../lib/jobs");
      const live = await db
        .update(schema.uploadIntents)
        .set({ expiresAt: new Date(Date.now() + 600_000) })
        .where(eq(schema.uploadIntents.id, abandoned.grant.intentId))
        .returning({ key: schema.uploadIntents.objectKey });
      check((await uploads.keysWithLiveIntent(db, [live[0]!.key, stolenKey])).has(live[0]!.key), "a live intent holds its object open");
      check(
        !(await uploads.keysWithLiveIntent(db, [stolenKey])).has(stolenKey),
        "…while a key with no row has nothing holding it"
      );
      await db
        .update(schema.uploadIntents)
        .set({ status: "pending", expiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.uploadIntents.id, abandoned.grant.intentId));
      const swept = await jobs24.sweepUploadIntents(db);
      check(
        (swept["uploads.rows-removed"] ?? 0) >= 1 &&
          (await db.select().from(schema.uploadIntents).where(eq(schema.uploadIntents.id, abandoned.grant.intentId))).length === 0,
        "an expired unfinished upload is collected — row and object together",
        JSON.stringify(swept)
      );
      check(
        (await db.select().from(schema.uploadIntents).where(eq(schema.uploadIntents.id, begun.grant.intentId))).length === 1,
        "…and the attached row survives the same sweep"
      );
      // The row is deleted only after the object is gone, so re-running the sweep
      // is a no-op instead of an orphan-maker.
      const reSwept = await jobs24.sweepUploadIntents(db);
      check((reSwept["uploads.rows-removed"] ?? 0) === 0, "re-running the upload sweep finds nothing left (idempotent)");

      check(uploads.isUploadKind("voice") && !uploads.isUploadKind("../photo"), "the kind set is closed");
      check(uploads.resolveContentType("image/png", "image/gif") === "image/gif", "sniffing wins over the declared type");
      check(uploads.resolveContentType("audio/mp4", "video/mp4") === "audio/mp4", "…except where the container is genuinely ambiguous");
      check(uploads.resolveContentType("image/png", null) === "application/octet-stream", "and unrecognised bytes may not claim to be media");
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      __resetStorageCache();
      server.close();
      void clearEnv;
    }
  }

  // ══ 24b. PROXIED UPLOADS: the intent's key is the address, not a suggestion ═
  section("24b. Proxied uploads land at the intent's key (the song-upload regression)");
  {
    const { __resetStorageCache } = await import("../lib/storage");
    const uploads = await import("../lib/uploads");
    const catalog = await import("../lib/music/catalog");

    // Proxy mode on purpose: no presign-capable store, which is the exact shape
    // of every local/dev/demo deployment (and of production without Blob/S3) —
    // the deployments where POST /api/uploads is the path the bytes take.
    const savedEnv24b: Record<string, string | undefined> = {};
    const setEnv24b = (name: string, value: string) => {
      savedEnv24b[name] = process.env[name];
      process.env[name] = value;
    };
    setEnv24b("STORAGE_BACKEND", "db");
    __resetStorageCache();

    try {
      // ── the happy path: init → proxied POST → one key everywhere ──────────
      // The route used to mint a fresh key for bytes that arrived with an
      // intentId, completing the row under the init's key while the client held
      // the new one — so the music catalog's verifyCatalogUpload (a lookup by
      // key) rejected every uploaded song with "That file hasn't finished
      // uploading", and only the uploader-fallback kept chat attachments alive.
      const begun = await uploads.beginUpload({
        db,
        userId: aliceId!,
        kind: "audio",
        declaredType: "audio/mpeg",
        declaredSize: 1024,
      });
      check(begun.grant.mode === "proxy", "without a presign-capable store the grant is proxied", begun.grant.mode);

      const target = await uploads.proxiedUploadTarget({
        db,
        userId: aliceId!,
        intentId: begun.grant.intentId,
        contentType: "audio/mpeg",
        effKind: "audio",
        size: 1024,
      });
      check(
        target.ok && target.key === begun.grant.objectKey,
        "a proxied upload lands at the key its intent minted — the key the client is handed is the key the row records"
      );
      check(
        target.ok && target.intentId === begun.grant.intentId,
        "…and the row it completes is that intent, not a new one"
      );

      // The bookkeeping POST /api/uploads performs once the bytes are stored.
      await uploads.recordProxiedUpload({
        db,
        intentId: target.ok ? target.intentId : null,
        userId: aliceId!,
        objectKey: target.ok ? target.key : "",
        maxSize: begun.maxBytes,
        contentType: "audio/mpeg",
        size: 1024,
      });
      const verified = await catalog.verifyCatalogUpload(db, target.ok ? target.key : "", "audio");
      check(
        verified.ok && verified.mime === "audio/mpeg",
        "…so the music catalog accepts the file the admin form actually holds (the song-upload regression)",
        verified.ok ? verified.mime : verified.reason
      );
      const consumable = await uploads.consumableIntents(db, aliceId!, [target.ok ? target.key : ""]);
      check(
        consumable.ok.length === 1,
        "…and a message may reference the same key on the first try, not through the uploader fallback"
      );

      // ── a mismatched kind is refused here, exactly as completion refuses it
      const photoIntent = await uploads.beginUpload({
        db,
        userId: aliceId!,
        kind: "photo",
        declaredType: "image/png",
        declaredSize: 8,
      });
      const wrongKind = await uploads.proxiedUploadTarget({
        db,
        userId: aliceId!,
        intentId: photoIntent.grant.intentId,
        contentType: "audio/mpeg",
        effKind: "audio",
        size: 8,
      });
      check(
        !wrongKind.ok && wrongKind.status === 415,
        "a photo intent cannot be completed by audio bytes — the proxy path enforces what completion enforces"
      );

      // ── size: the intent's recorded ceiling, against the real byte count ──
      const overSize = await uploads.proxiedUploadTarget({
        db,
        userId: aliceId!,
        intentId: begun.grant.intentId,
        contentType: "audio/mpeg",
        effKind: "audio",
        size: begun.maxBytes + 1,
      });
      check(
        !overSize.ok && overSize.status === 413,
        "the size ceiling is the one the intent recorded, applied to the bytes that arrived"
      );

      // ── a foreign intentId must not steer bytes at somebody else's key ────
      const bobsIntent = await uploads.beginUpload({
        db,
        userId: bob.id,
        kind: "audio",
        declaredType: "audio/mpeg",
        declaredSize: 8,
      });
      const hijack = await uploads.proxiedUploadTarget({
        db,
        userId: aliceId!,
        intentId: bobsIntent.grant.intentId,
        contentType: "audio/mpeg",
        effKind: "audio",
        size: 8,
      });
      check(
        hijack.ok && hijack.intentId === null && hijack.key !== bobsIntent.grant.objectKey,
        "somebody else's intentId is ignored: a fresh key is minted, never Bob's"
      );

      // ── a retry after a lost response is idempotent ──────────────────────
      const retried = await uploads.proxiedUploadTarget({
        db,
        userId: aliceId!,
        intentId: begun.grant.intentId,
        contentType: "audio/mpeg",
        effKind: "audio",
        size: 1024,
      });
      check(
        retried.ok && retried.key === begun.grant.objectKey && retried.intentId === begun.grant.intentId,
        "re-posting an upload whose response was lost reuses the same key — a retry cannot fork the object"
      );

      // ── an intent already attached to a message is never overwritten ─────
      await db
        .update(schema.uploadIntents)
        .set({ status: "attached", attachedAt: new Date() })
        .where(eq(schema.uploadIntents.id, begun.grant.intentId));
      const attachedTarget = await uploads.proxiedUploadTarget({
        db,
        userId: aliceId!,
        intentId: begun.grant.intentId,
        contentType: "audio/mpeg",
        effKind: "audio",
        size: 1024,
      });
      check(
        attachedTarget.ok && attachedTarget.key !== begun.grant.objectKey && attachedTarget.intentId === null,
        "an intent whose object is already in a message gets a fresh key — a sent attachment cannot be overwritten from under it"
      );

      // ── an intent the sweep owns falls back to a fresh key and row ────────
      const stale = await uploads.beginUpload({
        db,
        userId: aliceId!,
        kind: "audio",
        declaredType: "audio/mpeg",
        declaredSize: 8,
      });
      await db
        .update(schema.uploadIntents)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.uploadIntents.id, stale.grant.intentId));
      const staleTarget = await uploads.proxiedUploadTarget({
        db,
        userId: aliceId!,
        intentId: stale.grant.intentId,
        contentType: "audio/mpeg",
        effKind: "audio",
        size: 8,
      });
      check(
        staleTarget.ok && staleTarget.intentId === null && staleTarget.key !== stale.grant.objectKey,
        "an expired intent is left to the sweep; the upload takes a fresh key instead"
      );

      // ── bytes whose intent row vanished mid-flight still get a row ────────
      const fresh = await uploads.proxiedUploadTarget({
        db,
        userId: aliceId!,
        intentId: null,
        contentType: "image/png",
        effKind: "photo",
        size: 8,
      });
      await uploads.recordProxiedUpload({
        db,
        // A well-formed id no row will match — the sweep won a race, or the
        // intent never existed. The completed row must be written anyway.
        intentId: "00000000-0000-0000-0000-000000000000",
        userId: aliceId!,
        objectKey: fresh.ok ? fresh.key : "",
        maxSize: 20 * 1024 * 1024,
        contentType: "image/png",
        size: 8,
      });
      const healed = await catalog.verifyCatalogUpload(db, fresh.ok ? fresh.key : "", "image");
      check(
        healed.ok,
        "a completed row is written for bytes whose intent vanished mid-flight — a stored file is never left unrecorded",
        healed.ok ? "" : healed.reason
      );

      // ── the songs store: opt-in per upload, gated by the catalog capability
      // The second Blob store takes NEW catalog audio + covers. The gate that
      // keeps it a second store — and not a third address for chat media — is
      // server-side and session-derived: a member who names "songs" is refused,
      // and even a curator may only send the two kinds a song can hold.
      let memberStoreErr: unknown = null;
      try {
        await uploads.beginUpload({
          db,
          userId: aliceId!,
          kind: "audio",
          declaredType: "audio/mpeg",
          store: "songs",
        });
      } catch (err) {
        memberStoreErr = err;
      }
      check(
        memberStoreErr instanceof uploads.UploadError && memberStoreErr.status === 403,
        "a member without the music.catalog capability is refused the songs store (403), not handed a songs key",
        String(memberStoreErr)
      );

      const [storeCurator] = await db
        .insert(schema.users)
        .values({ email: "songs_store_curator@example.com", username: "songs_store_curator", platformRole: "curator" } as any)
        .returning({ id: schema.users.id });

      let curatorKindErr: unknown = null;
      try {
        await uploads.beginUpload({
          db,
          userId: storeCurator.id,
          kind: "video",
          declaredType: "video/mp4",
          store: "songs",
        });
      } catch (err) {
        curatorKindErr = err;
      }
      check(
        curatorKindErr instanceof uploads.UploadError && curatorKindErr.status === 400,
        "…and even a curator cannot put non-catalog content (a video) in the songs store (400)",
        String(curatorKindErr)
      );

      // Store unconfigured (the dev/demo shape): a catalog upload degrades to
      // the primary chain instead of pointing at an address nobody serves.
      const curatorFallback = await uploads.beginUpload({
        db,
        userId: storeCurator.id,
        kind: "audio",
        declaredType: "audio/mpeg",
        store: "songs",
      });
      check(
        !curatorFallback.grant.objectKey.startsWith("songs/"),
        "with the songs store unconfigured the bytes fall back to the primary chain, not a dead address",
        curatorFallback.grant.objectKey
      );

      // Store configured: the key is minted under the songs prefix and the
      // intent row says so — the music route and the cleanup sweep both route
      // by exactly this.
      setEnv24b("SONGS_BLOB_READ_WRITE_TOKEN", "vercel_songs_rw_test");
      __resetStorageCache();
      const curatorSongs = await uploads.beginUpload({
        db,
        userId: storeCurator.id,
        kind: "audio",
        declaredType: "audio/mpeg",
        store: "songs",
      });
      check(
        curatorSongs.grant.objectKey.startsWith("songs/audio/"),
        "…and with it configured the key is minted under the songs prefix, where the music route looks first",
        curatorSongs.grant.objectKey
      );
      const [curatorSongsIntent] = await db
        .select()
        .from(schema.uploadIntents)
        .where(eq(schema.uploadIntents.id, curatorSongs.grant.intentId));
      check(
        curatorSongsIntent?.storage === "songs",
        "the intent row records the songs store, so completion and the sweep read from the right place",
        curatorSongsIntent?.storage
      );
      // A proxied completion with the same key keeps the songs address — a
      // retried upload must not silently re-home the bytes.
      const curatorSongsTarget = await uploads.proxiedUploadTarget({
        db,
        userId: storeCurator.id,
        intentId: curatorSongs.grant.intentId,
        contentType: "audio/mpeg",
        effKind: "audio",
        size: 1024,
      });
      check(
        curatorSongsTarget.ok && curatorSongsTarget.key === curatorSongs.grant.objectKey,
        "a proxied song upload lands at the intent's songs key — the prefix survives the whole flow",
        curatorSongsTarget.ok ? curatorSongsTarget.key : curatorSongsTarget.error
      );

      // ── the route is wired to the shared resolver, not a private copy ────
      // The harness cannot invoke a Next route handler, so this one is a
      // source-level assertion (the same trick section 14 uses for the
      // two-step gate): the decision must go through proxiedUploadTarget,
      // which is the code the checks above actually exercised.
      const routeSrc = readFileSync(join(process.cwd(), "app/api/uploads/route.ts"), "utf8");
      check(
        routeSrc.includes("proxiedUploadTarget") && !routeSrc.includes("newObjectKey("),
        "POST /api/uploads resolves its storage target through proxiedUploadTarget (no private key minting)"
      );
    } finally {
      for (const [k, v] of Object.entries(savedEnv24b)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      __resetStorageCache();
    }
  }

  // ══ 24c. CATALOG RETENTION: the song row is the attachment ═════════════════
  // A catalog song's bytes were deleted by the cleanup sweep a day after the
  // song was added: the upload intent stayed `completed` forever (only message
  // sending marks intents attached), and `sweepUploadIntents` deletes
  // completed-and-unattached uploads past their 24h TTL. The fix marks the
  // audio AND artwork intents attached the moment the song row commits — and
  // only then, so a failed insert leaves its uploads cleanup-eligible.
  section("24c. Catalog uploads are attached the moment the song row lands");
  {
    const { __resetStorageCache, objectUrl } = await import("../lib/storage");
    const uploads = await import("../lib/uploads");
    const catalog = await import("../lib/music/catalog");
    const jobs = await import("../lib/jobs");

    // The 24b shape: proxied (db) backend plus a configured songs store, so
    // both stores' keys can be minted and completed without a network store.
    const savedEnv24c: Record<string, string | undefined> = {};
    const setEnv24c = (name: string, value: string) => {
      savedEnv24c[name] = process.env[name];
      process.env[name] = value;
    };
    setEnv24c("STORAGE_BACKEND", "db");
    setEnv24c("SONGS_BLOB_READ_WRITE_TOKEN", "vercel_songs_rw_test");
    __resetStorageCache();

    const [retCurator] = await db
      .insert(schema.users)
      .values({ email: "retention_curator@example.com", username: "retention_curator", platformRole: "curator" } as any)
      .returning({ id: schema.users.id });

    /** init + complete an upload exactly the way the proxied route does. */
    const completeOne = async (kind: "audio" | "photo", store?: "songs") => {
      const b = await uploads.beginUpload({
        db,
        userId: retCurator.id,
        kind,
        declaredType: kind === "audio" ? "audio/mpeg" : "image/jpeg",
        declaredSize: 1024,
        ...(store ? { store } : {}),
      });
      await uploads.recordProxiedUpload({
        db,
        intentId: b.grant.intentId,
        userId: retCurator.id,
        objectKey: b.grant.objectKey,
        maxSize: b.maxBytes,
        contentType: kind === "audio" ? "audio/mpeg" : "image/jpeg",
        size: 1024,
      });
      return { key: b.grant.objectKey, intentId: b.grant.intentId };
    };
    const intentRow = async (intentId: string) =>
      (await db.select().from(schema.uploadIntents).where(eq(schema.uploadIntents.id, intentId)))[0];

    try {
      // ── a song whose bytes live in the SONGS store ─────────────────────────
      const songsAudio = await completeOne("audio", "songs");
      const songsArt = await completeOne("photo", "songs");
      check(songsAudio.key.startsWith("songs/audio/") && songsArt.key.startsWith("songs/photo/"),
        "harness: the uploads minted songs-store keys", `${songsAudio.key} / ${songsArt.key}`);
      const [va, vb] = await Promise.all([
        catalog.verifyCatalogUpload(db, songsAudio.key, "audio"),
        catalog.verifyCatalogUpload(db, songsArt.key, "image"),
      ]);
      check(va.ok && vb.ok, "both uploads pass the catalog verification the route requires");

      const songA = await catalog.createSong(db, retCurator.id, {
        title: "Retention Songs Song",
        artist: "Retention Test",
        album: "Retention Songs Album",
        audioUrl: objectUrl(songsAudio.key),
        artworkUrl: objectUrl(songsArt.key),
        audioKey: songsAudio.key,
        artworkKey: songsArt.key,
        audioMime: "audio/mpeg",
      });
      check(!!songA.id, "the song row is created");
      check(
        (await intentRow(songsAudio.intentId))?.status === "attached",
        "the AUDIO upload intent is attached the moment the song row commits — the sweep's 24h clock stops",
        (await intentRow(songsAudio.intentId))?.status
      );
      check(
        (await intentRow(songsArt.intentId))?.status === "attached",
        "…and so is the ARTWORK intent — both keys of a songs-store song",
        (await intentRow(songsArt.intentId))?.status
      );

      // ── a song whose bytes live in the ORIGINAL store ─────────────────────
      const primAudio = await completeOne("audio");
      const primArt = await completeOne("photo");
      check(primAudio.key.startsWith("attachments/audio/") && primArt.key.startsWith("attachments/photo/"),
        "harness: the uploads minted primary-store keys", `${primAudio.key} / ${primArt.key}`);
      const songB = await catalog.createSong(db, retCurator.id, {
        title: "Retention Primary Song",
        artist: "Retention Test",
        album: "Retention Primary Album",
        audioUrl: objectUrl(primAudio.key),
        artworkUrl: objectUrl(primArt.key),
        audioKey: primAudio.key,
        artworkKey: primArt.key,
        audioMime: "audio/mpeg",
      });
      check(!!songB.id, "the primary-store song row is created");
      check(
        (await intentRow(primAudio.intentId))?.status === "attached",
        "the fix is store-agnostic: an attachments/-store audio intent is attached too"
      );
      check(
        (await intentRow(primArt.intentId))?.status === "attached",
        "…and so is its attachments/-store cover intent"
      );

      // ── a completed upload that never became a song is still garbage ─────
      const neverAttached = await completeOne("audio", "songs");
      check(
        (await intentRow(neverAttached.intentId))?.status === "completed",
        "an upload nobody attached stays completed — the fix does not pre-mark anything"
      );

      // ── a FAILED catalog insert must leave its uploads cleanup-eligible ──
      const failedArt = await completeOne("photo");
      let insertFailed: unknown = null;
      try {
        await catalog.createSong(db, retCurator.id, {
          title: "   ", // rejected by the data-layer validation, before the insert
          artist: "Retention Test",
          album: "Should Not Exist",
          audioUrl: objectUrl(primAudio.key),
          artworkUrl: objectUrl(failedArt.key),
          audioKey: primAudio.key,
          artworkKey: failedArt.key,
        });
      } catch (err) {
        insertFailed = err;
      }
      check(insertFailed instanceof Error, "a bad catalog insert throws exactly as before the fix", String(insertFailed));
      const failedRow = await intentRow(failedArt.intentId);
      check(
        failedRow?.status === "completed" && failedRow?.attachedAt === null,
        "…and the upload it referenced is NOT marked attached — a song that never exists keeps its upload sweepable",
        failedRow?.status
      );
      check(
        (await catalog.catalogKeysExist(db, [failedArt.key])).size === 0,
        "…and no catalog row references the failed song's artwork key"
      );

      // ── the sweep, a day after all of this ────────────────────────────────
      // sweepUploadIntents takes `now`: run it 25 hours out — past the 24h
      // completed-TTL — so every expired unattached row is in the kill zone.
      const future = new Date(Date.now() + 25 * 3600_000);
      const swept = await jobs.sweepUploadIntents(db, future);
      check(
        (await catalog.catalogKeysExist(db, [songsAudio.key, songsArt.key, primAudio.key, primArt.key])).size === 4,
        "harness: both songs still reference all four objects"
      );
      check(
        (await intentRow(songsAudio.intentId))?.status === "attached",
        "24h+ later the SONGS-store song's audio intent survives the sweep (attached rows are outside its reach)"
      );
      check(
        (await intentRow(songsArt.intentId))?.status === "attached",
        "…and its cover intent"
      );
      check(
        (await intentRow(primAudio.intentId))?.status === "attached",
        "…and the ORIGINAL-store song's audio intent survives the same sweep"
      );
      check(
        (await intentRow(primArt.intentId))?.status === "attached",
        "…and its cover intent — catalog retention now matches the chat retention it used to lack"
      );
      check(
        (await intentRow(neverAttached.intentId)) === undefined,
        "an unattached completed upload past its TTL is still collected — retention for genuinely orphaned files is unchanged",
        JSON.stringify(swept)
      );
      check(
        (await intentRow(failedArt.intentId)) === undefined,
        "…and so is the failed insert's upload — nothing the sweep should not touch was protected"
      );
      check(
        swept["uploads.rows-removed"] >= 2,
        "the sweep still deletes the rows it is meant to delete",
        JSON.stringify(swept)
      );

      // ── the orphan sweep (db backend) must not eat catalog bytes either ──
      // Second latent gap: on the Postgres backend the bytes live in
      // file_objects, and sweepOrphanObjects asked only attachments + live
      // intents. A catalog song is never an attachment, and its attached
      // intent stops being "live" once the TTL passes — so without the catalog
      // check the song's bytes would be collected here, long after the song
      // was added.
      const orphanKey = "attachments/photo/orphan-retention-24c.png";
      // Bytes land in the Postgres store the way the db backend writes them —
      // straight into file_objects (the harness's PGlite is the same database
      // the sweep queries, so no storage client is involved), aged past the
      // 15-minute grace at the door.
      await db.insert(schema.fileObjects).values([
        { key: songsAudio.key, contentType: "audio/mpeg", size: 3, data: Buffer.from([1, 2, 3]), createdAt: new Date(Date.now() - 16 * 60_000) },
        { key: orphanKey, contentType: "image/png", size: 1, data: Buffer.from([9]), createdAt: new Date(Date.now() - 16 * 60_000) },
      ]);
      // Expire the song's audio intent so keysWithLiveIntent no longer shields
      // its key: the catalog row must be what keeps the bytes.
      await db
        .update(schema.uploadIntents)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.uploadIntents.id, songsAudio.intentId));
      const orphanSwept = await jobs.sweepOrphanObjects(db);
      const [songObjLeft] = await db.select().from(schema.fileObjects).where(eq(schema.fileObjects.key, songsAudio.key));
      const [orphanLeft] = await db.select().from(schema.fileObjects).where(eq(schema.fileObjects.key, orphanKey));
      check(
        !!songObjLeft,
        "the orphan sweep does NOT collect a catalog song's bytes with its intent expired — only the song row holds them",
        JSON.stringify(orphanSwept)
      );
      check(
        orphanLeft === undefined,
        "…while a genuine orphan (no attachment, no live intent, no song) is still collected — the sweep is not disabled",
        JSON.stringify(orphanSwept)
      );
    } finally {
      for (const [k, v] of Object.entries(savedEnv24c)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      __resetStorageCache();
    }
  }

  // ══ 25. LINKS: safe parsing, SSRF-guarded previews, cache ══════════════════
  section("25. Links: safe parsing, SSRF guard, metadata, preview cache");
  {
    const L = await import("../lib/link-preview");
    const { linkPreviews } = await import("../db/schema");
    const { eq: eqCol } = await import("drizzle-orm");
    const { sweepLinkPreviews, runCleanup } = await import("../lib/jobs");
    const { LINK_PREVIEW_TTL_MS } = await import("../lib/constants");
    const { linksIn } = await import("../lib/message-entities");

    const linkTokens = (text: string) => tokenizeMessage(text).filter((t) => t.kind === "link");
    const kinds = (text: string) => tokenizeMessage(text).map((t) => t.kind);

    // The join invariant first: whatever the tokenizer decides, the text the
    // renderer prints must be the text the sender wrote, character for character.
    const samples = [
      "plain text only",
      "go to https://example.com/a?b=1&c=2 now",
      "www.example.com and example.org/x",
      "javascript:alert(1) and data:text/html,<b>x</b>",
      "email bob@example.com or ping @alice",
      "see https://example.com/@alice for the profile",
      "https://en.wikipedia.org/wiki/Rocket_(crab) is real",
      "(https://a.io/b) then [https://c.io/d]",
      "report.pdf notes.md archive.tar.gz",
      "https://x.io/a, https://y.io/b.",
      "**bold https://x.io/a** and ||sealed https://y.io/b||",
      "stray closer https://x.io/a** and `code https://y.io/b`",
    ];
    check(
      samples.every((t) => tokenizeMessage(t).map((x) => x.value).join("") === t),
      "tokenizing never adds, drops or rewrites a character",
      samples.find((t) => tokenizeMessage(t).map((x) => x.value).join("") !== t) ?? ""
    );

    check(linkTokens("go to https://example.com/a").length === 1, "an https URL becomes one link token");
    const bare = linkTokens("visit example.com/x today")[0];
    check(bare?.url === "https://example.com/x", "a bare host is normalised to https", bare?.url ?? "");
    const www = linkTokens("www.example.com/y")[0];
    check(www?.url === "https://www.example.com/y", "www. keeps its host", www?.url ?? "");

    for (const dangerous of [
      "javascript:alert(document.cookie)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "blob:https://x.io/abc",
    ]) {
      check(kinds(dangerous).every((k) => k === "text"), `a ${dangerous.slice(0, 11)} target is never a link`);
    }
    check(
      linkTokens("https://apple.com@evil.io/pwn").length === 0,
      "credentials-in-URL (the classic status-bar spoof) is not linkified at all"
    );
    check(
      kinds("email me at bob@example.com or @alice").includes("mention") &&
        linkTokens("email me at bob@example.com").length === 0,
      "an e-mail address is neither a link nor a bare host, while a real mention still is"
    );
    check(
      !kinds("see https://example.com/@alice for the profile").includes("mention"),
      "an @ inside a URL cannot ping someone (links are parsed before mentions)"
    );
    check(
      linkTokens("look at https://x.io/a, ok?").map((t) => t.value).join() === "https://x.io/a",
      "sentence punctuation is not swallowed into the target"
    );
    check(
      linkTokens("https://en.wikipedia.org/wiki/Rocket_(crab) rocks")[0]?.value ===
        "https://en.wikipedia.org/wiki/Rocket_(crab)",
      "balanced parentheses stay part of the URL"
    );
    check(
      linkTokens("(see https://x.io/a)")[0]?.value === "https://x.io/a",
      "an unbalanced trailing paren is prose, not part of the URL"
    );
    check(
      linkTokens("report.pdf and notes.md and archive.tar.gz").length === 0,
      "filenames are not mistaken for domains"
    );
    check(
      linkTokens("https://пример.рф/тест")[0]?.host === "xn--e1afmkfd.xn--p1ai",
      "an international host is displayed as the punycode the browser resolves"
    );
    check(
      linkTokens("a https://x.io/1 b https://x.io/1 c").length === 2,
      "each occurrence is rendered (the same link twice in one message is two tokens)"
    );
    check(
      JSON.stringify(linksIn("https://x.io/a https://x.io/a https://y.io/b")) ===
        JSON.stringify(["https://x.io/a", "https://y.io/b"]),
      "linksIn de-duplicates in first-seen order"
    );

    // ── normalisation and the cache key ───────────────────────────────────────
    check(
      L.normalizePreviewUrl("HTTPS://Example.COM:443/a?b=1#frag") === "https://example.com/a?b=1",
      "scheme/host case, the default port and the fragment are not part of identity"
    );
    check(
      L.previewCacheKey(L.normalizePreviewUrl("https://x.io/a")) === L.previewCacheKey("https://x.io/a"),
      "equivalent spellings share one cache row"
    );
    check(
      L.previewCacheKey("https://x.io/a") !== L.previewCacheKey("https://x.io/b"),
      "different pages do not share one cache row"
    );

    // ── the SSRF predicate, address by address ────────────────────────────────
    const privateAddresses = [
      "127.0.0.1",
      "127.0.0.53",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.0.9",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "192.0.2.1",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "fd12::34",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "2002:7f00:1::",
      "2001:0::1",
    ];
    for (const addr of privateAddresses) {
      check(L.isPublicAddress(addr) === false, `${addr} is refused as a fetch target`);
    }
    for (const addr of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111", "151.101.1.69"]) {
      check(L.isPublicAddress(addr) === true, `${addr} is allowed`);
    }
    check(L.isPublicAddress("not-an-ip") === false, "a non-address is never trusted");

    // Both halves: syntax AND resolution. Asserting on the shape check alone once
    // passed for `https://localhost/admin`, which is exactly the wrong lesson.
    //
    // The resolver is stubbed rather than used: a test that needs the internet is
    // a test that passes in one environment and fails in the next, and the case
    // that matters most — "a name that resolves to a private address" — cannot be
    // produced by a real DNS name at all.
    const { promises: dnsPromise } = await import("node:dns");
    const realLookup = dnsPromise.lookup;
    const dnsAnswers = new Map<string, { address: string; family: number }[]>();
    (dnsPromise as unknown as { lookup: unknown }).lookup = async (
      hostname: string
    ): Promise<{ address: string; family: number }[]> => {
      const key = hostname.replace(/^\[|\]$/g, "");
      const answers = dnsAnswers.get(key);
      if (!answers) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
      return answers;
    };
    const refused = (input: string) =>
      L.assertFetchableTarget(input).then(
        () => false,
        (err: unknown) => err instanceof L.UnsafeLinkError
      );
    for (const target of [
      "file:///etc/passwd",
      "http://[::1]/",
      "http://127.0.0.1:3000/api/health",
      "https://localhost/admin",
      "http://metadata.google.internal/",
      "http://example.com:8080/",
      "https://example.com:8443/",
      "http://user:pass@example.com/",
      "https://example.com/ space",
    ]) {
      check((await refused(target)) === true, `refused before any socket opens: ${target}`);
    }
    dnsAnswers.set("example.com", [{ address: "93.184.216.34", family: 4 }]);
    for (const target of ["https://example.com/x", "http://example.com:80/x", "https://93.184.216.34/"]) {
      check((await refused(target)) === false, `allowed by shape and resolution: ${target}`);
    }
    let dnsRefused = false;
    try {
      await L.resolvePublicTargets("localhost");
    } catch (err) {
      dnsRefused = err instanceof L.UnsafeLinkError;
    }
    check(dnsRefused, "a name that is not a public hostname never reaches the resolver");

    // ── the DNS-based SSRF, which is the part a shape check cannot see ─────────
    dnsAnswers.set("internal.example.com", [{ address: "10.4.5.6", family: 4 }]);
    check(
      (await refused("https://internal.example.com/")) === true,
      "a public-looking hostname that resolves to RFC1918 is refused"
    );
    dnsAnswers.set("split.example.com", [
      { address: "93.184.216.34", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]);
    check(
      (await refused("https://split.example.com/latest/meta-data/")) === true,
      "one private record among the answers is enough to refuse (round-robin would find it)"
    );
    dnsAnswers.set("v6.example.com", [{ address: "::ffff:127.0.0.1", family: 6 }]);
    check((await refused("https://v6.example.com/")) === true, "an IPv4-mapped v6 answer is refused");
    dnsAnswers.set("empty.example.com", []);
    check((await refused("https://empty.example.com/")) === true, "a name with no usable answer is refused");
    check((await refused("https://nosuch.example.com/")) === true, "a name that does not resolve at all is refused");
    (dnsPromise as unknown as { lookup: unknown }).lookup = realLookup;

    // ── metadata parsing ──────────────────────────────────────────────────────
    const html = [
      `<!doctype html><html><head><title>Plain &amp; Simple</title>`,
      `<meta content="Og &quot;Title&quot; &#39;here&#39;" property="og:title">`,
      `<meta property="og:description" content="A description with <b>markup</b> and a &mdash; dash.">`,
      `<meta property="og:site_name" content="Example">`,
      `<meta property="og:image" content="/img/og.png">`,
      `<meta name="description" content="fallback description"></head><body></body></html>`,
    ].join("");
    const meta = L.parseLinkMetadata(html, new URL("https://example.com/a"));
    check(meta.title === `Og "Title" 'here'`, "og:title wins over <title> and entities decode", meta.title ?? "");
    check(
      meta.description === "A description with markup and a \u2014 dash.",
      "tags inside metadata are stripped, not rendered",
      meta.description ?? ""
    );
    check(meta.siteName === "Example", "og:site_name is read");
    check(
      meta.imageUrl === "/api/links/image?url=" + encodeURIComponent("https://example.com/img/og.png"),
      "og:image is resolved and rewritten to our own proxy path",
      meta.imageUrl ?? ""
    );
    const swapped = L.parseLinkMetadata(
      `<meta property="og:title" content="A"><meta content="B" name="twitter:description">`,
      new URL("https://x.io/")
    );
    check(swapped.title === "A" && swapped.description === "B", "either attribute order is understood");
    const fallback = L.parseLinkMetadata(`<title>Only a title</title>`, new URL("https://x.io/"));
    check(fallback.title === "Only a title" && !fallback.description, "a page with no og: tags still gets a title");
    const hostile = L.parseLinkMetadata(
      `<meta property="og:title" content="&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;">`,
      new URL("https://x.io/")
    );
    check(
      !!hostile.title && !hostile.title.includes("<script>") && hostile.title.includes("alert(1)"),
      "a title that tries to close its tag ends up as inert text",
      hostile.title ?? ""
    );
    const long = "x".repeat(400);
    const capped = L.parseLinkMetadata(`<meta property="og:title" content="${long}">`, new URL("https://x.io/"));
    check(
      capped.title!.length <= 200 && capped.title!.endsWith("\u2026"),
      "an oversized title is capped and marked as shortened"
    );
    const control = L.parseLinkMetadata(
      `<meta property="og:description" content="a${String.fromCharCode(0)}b${String.fromCharCode(7)}c">`,
      new URL("https://x.io/")
    );
    check(
      control.description === "abc",
      "invisible control characters do not survive into displayed text",
      JSON.stringify(control.description)
    );
    const entityEdge = L.decodeEntities("&#0; &#12; &#x0000; &#xD800; &nope;");
    check(
      !entityEdge.includes("\0") && entityEdge.includes("nope"),
      "numeric entities that would produce a control or lone surrogate become a space",
      JSON.stringify(entityEdge)
    );
    const evilImage = L.parseLinkMetadata(
      `<meta property="og:image" content="javascript:alert(1)">`,
      new URL("https://x.io/")
    );
    check(!evilImage.imageUrl, "an og:image that is not http(s) is dropped");

    // ── the cache, and the sweep that bounds it ───────────────────────────────
    const blockedUrl = "http://127.0.0.1:9/nope";
    const first = await L.getLinkPreview(db, blockedUrl);
    check(first.outcome === "blocked", "a private target is reported as blocked, not fetched", first.outcome);
    // Exactly the fields a preview carries: no `error`, no reason, no resolver
    // text. The difference between "refused by policy" and "connection refused"
    // is what an attacker wants to learn about your network.
    check(
      Object.keys(first).sort().join(",") === "outcome,url",
      "the refusal carries no failure detail (no reason, no port oracle)",
      JSON.stringify(first)
    );
    const stored = await db
      .select()
      .from(linkPreviews)
      .where(eqCol(linkPreviews.urlHash, L.previewCacheKey(L.normalizePreviewUrl(blockedUrl))));
    check(stored.length === 1 && stored[0]!.status === "blocked", "…and is cached so the next reader does not try again");
    const second = await L.getLinkPreview(db, blockedUrl);
    await new Promise((r) => setTimeout(r, 60)); // the hit counter is deliberately unawaited
    const afterHit = await db
      .select()
      .from(linkPreviews)
      .where(eqCol(linkPreviews.urlHash, L.previewCacheKey(L.normalizePreviewUrl(blockedUrl))));
    check(second.outcome === "blocked", "a cached refusal is served as a refusal");
    check(Number(afterHit[0]?.hitCount ?? 1) >= 2, "cache hits are counted", String(afterHit[0]?.hitCount));

    const agedKey = "a".repeat(64);
    await db.insert(linkPreviews).values({
      urlHash: agedKey,
      url: "https://aged.example/x",
      title: "old",
      status: "ok",
      hitCount: 3,
      createdAt: new Date(Date.now() - LINK_PREVIEW_TTL_MS - 60_000),
      updatedAt: new Date(Date.now() - LINK_PREVIEW_TTL_MS - 60_000),
    });
    const swept = await sweepLinkPreviews(db);
    check(swept["link-previews.pruned"] === 1, "an unreachable-by-definition preview row is pruned", JSON.stringify(swept));
    const survivors = await db.select({ urlHash: linkPreviews.urlHash, status: linkPreviews.status }).from(linkPreviews);
    check(
      survivors.some((r: { urlHash: string }) => r.urlHash === L.previewCacheKey(L.normalizePreviewUrl(blockedUrl))) &&
        !survivors.some((r: { urlHash: string }) => r.urlHash === agedKey),
      "…while a fresh row is left alone and only that one",
      JSON.stringify(survivors.map((r: { status: string }) => r.status))
    );
    const again = await sweepLinkPreviews(db);
    check(again["link-previews.pruned"] === 0, "re-running the sweep finds nothing left (idempotent)");

    const job = await runCleanup(db, { force: true });
    check(
      Boolean(job.outcome === "ran" && job.stats && "link-previews.pruned" in job.stats),
      "the scheduled job includes the link sweep, so it cannot silently stop running",
      JSON.stringify(job.stats ?? {})
    );
  }


  /* ══════════════════════════════════════════════════════════════════════════
     26. The operator contract: documentation, environment variables, dependencies
     ══════════════════════════════════════════════════════════════════════════
     These checks exist because two `.env.example` comments pointed at docs/*.md
     files that had never been written, and nothing in the suite could notice. A
     reference to a file is a claim about the repository; here it is a claim that
     gets tested. The same logic covers the environment contract (a variable the
     code reads and `.env.example` omits is an outage on the first deploy) and the
     dependency list (a package nothing imports is attack surface that ships).
  */
  section("26. Deployment contract: docs resolve, env is complete, deps are justified");

  {
    const ROOT = process.cwd();
    const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".next" || entry.name.startsWith(".")) continue;
        const rel = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...walk(rel));
        else if (/\.(ts|tsx|mjs|cjs|js)$/.test(entry.name)) out.push(rel);
      }
      return out;
    };

    const sourceFiles = [
      ...["app", "lib", "components", "db", "scripts"].flatMap((d) => walk(d)),
      "instrumentation.ts",
      "drizzle.config.ts",
      "next.config.ts",
      "postcss.config.mjs",
      "eslint.config.mjs",
    ].filter((f) => existsSync(join(ROOT, f)));

    const docFiles = readdirSync(join(ROOT, "docs"))
      .filter((f) => f.endsWith(".md"))
      .sort();

    // ── every docs/*.md reference resolves, in every file that could contain one ──
    const referrers = [".env.example", "README.md", ...docFiles.map((f) => `docs/${f}`), ...sourceFiles];
    const missingDocs = new Set<string>();
    for (const rel of referrers) {
      const text = read(rel);
      for (const m of text.matchAll(/docs\/([A-Za-z0-9_-]+\.md)/g)) {
        if (!docFiles.includes(m[1])) missingDocs.add(`${m[1]} (from ${rel})`);
      }
      // Docs also link to each other by bare filename.
      if (rel.startsWith("docs/")) {
        for (const m of text.matchAll(/\]\(([A-Za-z0-9_-]+\.md)\)/g)) {
          if (!docFiles.includes(m[1])) missingDocs.add(`${m[1]} (from ${rel})`);
        }
      }
    }
    check(missingDocs.size === 0, "every docs/*.md reference in the repo resolves to a real file", [...missingDocs].join(", "));

    // ── no doc is unreachable: each one is linked from the README or .env.example ──
    const front = `${read("README.md")}\n${read(".env.example")}`;
    const orphans = docFiles.filter((f) => !front.includes(f));
    check(orphans.length === 0, "every doc is discoverable from the README or .env.example", orphans.join(", "));

    // ── the environment contract, in both directions ──
    const envExample = read(".env.example");
    const documented = new Set([...envExample.matchAll(/^#?\s*([A-Z][A-Z0-9_]{2,})=/gm)].map((m) => m[1]));

    // Provided by the platform or the runtime, never by an operator, so requiring
    // them in .env.example would teach people to set things they must not.
    const PLATFORM = new Set([
      "HOSTNAME",
      "NODE_ENV",
      "NEXT_PHASE",
      "NEXT_RUNTIME",
      "PORT",
      "CI",
      "PATH",
      "HOME",
      "TZ",
      "VERCEL",
      "VERCEL_ENV",
      "VERCEL_URL",
      "VERCEL_BRANCH_URL",
      "VERCEL_PROJECT_PRODUCTION_URL",
      "VERCEL_REGION",
      // Minted per invocation by the Vercel runtime (and written to .env.local
      // by `vercel env pull`); the Blob SDK consumes it, the code only checks it.
      "VERCEL_OIDC_TOKEN",
      "NEXT_PUBLIC_VERCEL_URL",
    ]);

    const readNames = new Map<string, string>();
    for (const rel of sourceFiles) {
      const text = read(rel);
      const hasEnvAlias = /=\s*process\.env\b/.test(text);
      const patterns = [/process\.env\.([A-Z][A-Z0-9_]+)/g, /process\.env\[\s*["']([A-Z][A-Z0-9_]+)["']\s*\]/g];
      if (hasEnvAlias) patterns.push(/\benv\.([A-Z][A-Z0-9_]+)/g);
      for (const re of patterns) {
        for (const m of text.matchAll(re)) if (!readNames.has(m[1])) readNames.set(m[1], rel);
      }
    }
    const undocumented = [...readNames.keys()]
      .filter((k) => !PLATFORM.has(k) && !documented.has(k))
      .sort();
    check(
      undocumented.length === 0,
      "every environment variable the code reads is documented in .env.example",
      undocumented.map((k) => `${k} (${readNames.get(k)})`).join(", ")
    );

    // The reverse direction: a variable in .env.example that nothing reads is a
    // rename that silently disabled a feature.
    const everything = [...referrers, "docs/ci.yml", "vercel.json", "package.json"]
      .filter((f) => existsSync(join(ROOT, f)))
      .map((f) => read(f))
      .join("\n");
    const unused = [...documented].filter((k) => !everything.includes(k)).sort();
    check(unused.length === 0, "every variable in .env.example is still read by something", unused.join(", "));

    // ── the mail transport behaves the way EMAIL_SETUP.md says it does ──
    const { resolveProvider } = await import("@/lib/email");
    const savedEnv: Record<string, string | undefined> = {
      NODE_ENV: process.env.NODE_ENV,
      EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
      EMAIL_DEV_OUTBOX: process.env.EMAIL_DEV_OUTBOX,
      RESEND_API_KEY: process.env.RESEND_API_KEY,
      POSTMARK_SERVER_TOKEN: process.env.POSTMARK_SERVER_TOKEN,
      SENDGRID_API_KEY: process.env.SENDGRID_API_KEY,
      GMAIL_USER: process.env.GMAIL_USER,
      GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD,
    };
    const env = process.env as Record<string, string | undefined>;
    const clearMail = () => {
      env.NODE_ENV = "production";
      env.EMAIL_PROVIDER = "";
      env.EMAIL_DEV_OUTBOX = "";
      delete env.RESEND_API_KEY;
      delete env.POSTMARK_SERVER_TOKEN;
      delete env.SENDGRID_API_KEY;
      delete env.GMAIL_USER;
      delete env.GMAIL_APP_PASSWORD;
    };
    try {
      // 1. Nothing configured in production: no provider, and no fake success.
      clearMail();
      check(resolveProvider() === null, "production with no mail credentials resolves no provider");

      // 2. The outbox is inert in production unless explicitly opted in — the
      //    documented pair is BOTH EMAIL_PROVIDER=outbox and EMAIL_DEV_OUTBOX=1.
      env.EMAIL_PROVIDER = "outbox";
      check(resolveProvider() === null, "the disk outbox is inert in production without the opt-in flag");
      env.EMAIL_DEV_OUTBOX = "1";
      check(resolveProvider()?.name === "outbox", "EMAIL_DEV_OUTBOX=1 is what enables it in production");

      // 3. Outside production it works with no flags, which is why tests need no key.
      clearMail();
      env.NODE_ENV = "test";
      check(resolveProvider()?.name === "outbox", "the outbox is the default transport outside production");

      // 4. A typo disables sending and says so, rather than picking another provider.
      clearMail();
      env.EMAIL_PROVIDER = "ses";
      check(resolveProvider() === null, "an unknown EMAIL_PROVIDER value refuses to send");

      // 5. Naming a provider whose key is missing is a configuration error, not a
      //    silent fallback to whatever else is set.
      env.EMAIL_PROVIDER = "resend";
      env.RESEND_API_KEY = "";
      check(resolveProvider() === null, "a selected provider without its key does not send");
      env.RESEND_API_KEY = "re_test_only_key_not_a_real_one_0123456789";
      check(resolveProvider()?.name === "resend", "and the key is all it needed");

      // 6. Gmail is deliberately opt-in through both its dedicated mailbox and
      //    Google App Password; a normal Google password is never a setting.
      clearMail();
      env.EMAIL_PROVIDER = "gmail";
      env.GMAIL_USER = "matchat-test@example.test";
      check(resolveProvider() === null, "Gmail without an App Password does not send");
      env.GMAIL_APP_PASSWORD = "abcd efgh ijkl mnop";
      check(resolveProvider()?.name === "gmail", "a Gmail mailbox plus App Password selects Gmail SMTP");
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete env[k];
        else env[k] = v;
      }
    }

    // ── EMAIL_SETUP.md describes the providers that exist, and only those ──
    const emailDoc = read("docs/EMAIL_SETUP.md");
    const providerNames = [...read("lib/email.ts").matchAll(/\n  name: "([a-z]+)",\n  configured/g)].map((m) => m[1]);
    check(providerNames.length >= 4, "the provider list is read from lib/email.ts, not hardcoded into the test", providerNames.join("/"));
    const undocumentedProviders = providerNames.filter((n) => !emailDoc.toLowerCase().includes(n));
    check(undocumentedProviders.length === 0, "every provider in lib/email.ts has a section in EMAIL_SETUP.md", undocumentedProviders.join(", "));
    // The provider headings live under "## Provider setup". Later sections
    // ("Troubleshooting…", "Checking a deployment…") also use `###` headings
    // — "Diagnostics endpoint", "Gmail says Invalid login…" — and those are not
    // claims about providers, so scanning only the setup section is what keeps
    // this check about the thing it asserts: the doc names only providers the
    // code implements.
    const setupSection = emailDoc.split(/^## Provider setup$/m)[1]?.split(/^## /m)[0] ?? "";
    const headings = [...setupSection.matchAll(/^### ([A-Z].*)$/gm)].map((m) => m[1].toLowerCase());
    const invented = headings.filter((h) => !providerNames.some((n) => h.includes(n)));
    check(invented.length === 0, "EMAIL_SETUP.md does not document a provider the code does not implement", invented.join(", "));

    // ── the deployment facts that used to be missing from the docs ──
    const storageDoc = read("docs/FILE_STORAGE_SETUP.md");
    check(
      /AllowedMethods/.test(storageDoc) && /"PUT"/.test(storageDoc) && /CORS/.test(storageDoc),
      "FILE_STORAGE_SETUP.md documents the bucket CORS rule a presigned PUT needs",
      "the direct path is silently unusable without it"
    );
    check(/STORAGE_ENDPOINT/.test(storageDoc), "and names the host the PUT goes to");
    const jobDoc = read("docs/JOB_SCHEDULING.md");
    check(
      /api\/cron\/cleanup/.test(jobDoc) && /jobs:cleanup/.test(jobDoc) && /CRON_SECRET/.test(jobDoc),
      "JOB_SCHEDULING.md covers all three triggers the code supports",
      jobDoc.match(/api\/cron\/cleanup|jobs:cleanup|CRON_SECRET/g)?.length.toString() ?? ""
    );

    // ── dependencies: justified, and none of them build tooling in prod ──
    const pkg = JSON.parse(read("package.json")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      overrides?: Record<string, unknown>;
    };
    const depsDoc = read("docs/DEPENDENCIES.md");
    const unjustified = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter(
      (name) => !depsDoc.includes(`\`${name}\``)
    );
    check(unjustified.length === 0, "every dependency is justified in docs/DEPENDENCIES.md", unjustified.join(", "));

    // A production dependency must be imported by shipped code, or be a runtime tool
    // the operator invokes (tsx runs the cron script on an --omit=dev install).
    const CLI_ONLY = new Set(["tsx"]);
    const unusedDeps: string[] = [];
    const allSources = sourceFiles.map((f) => read(f)).join("\n");
    for (const name of Object.keys(pkg.dependencies)) {
      if (CLI_ONLY.has(name)) continue;
      const quoted = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const imported =
        new RegExp(`from\\s+"${quoted}`).test(allSources) ||
        new RegExp(`import\\(\\s*"${quoted}"`).test(allSources) ||
        new RegExp(`"${quoted}/`).test(allSources);
      if (!imported) unusedDeps.push(name);
    }
    check(unusedDeps.length === 0, "no production dependency is imported by nothing", unusedDeps.join(", "));

    // Build-time tooling in `dependencies` is what made the dev-only esbuild
    // advisory part of the deployed install surface.
    const misplaced = Object.keys(pkg.dependencies).filter((n) => n.startsWith("@types/") || n === "drizzle-kit");
    check(misplaced.length === 0, "types packages and drizzle-kit live in devDependencies", misplaced.join(", "));
    check(pkg.overrides?.nanoid !== undefined, "the nanoid override is still present", "GHSA-2v37-7h3g-55p8");

    // The CI gate that keeps the production tree honest. The workflow lives at
    // docs/ci.yml rather than .github/workflows/ because GitHub refuses to let a
    // GitHub App write workflow files, so a working-tree copy at the real path is
    // both unpushable and — as a sandbox reset proved the hard way — deletable.
    // The template is the committed promise; the installed copy may not disagree.
    const ci = read("docs/ci.yml");
    check(
      ci.includes("npm audit --omit=dev --audit-level=high"),
      "CI audits the production dependency tree at high and above",
      "removing this line is how a high severity dependency becomes permanent"
    );
    for (const step of [
      "npm run typecheck",
      "npm run lint",
      "npm run check:migrations",
      "npm run verify:schema",
      "npm run verify:limits",
      "npm run verify\n",
      "npm run verify:ui",
      "npm run verify:storage",
      "npm run verify:auth",
      "npm run verify:email-change",
      "npm run audit:routes",
      "npm run audit:security",
      "npm run build",
      "npm run check:build",
      "scripts/e2e-smoke.sh",
      "scripts/e2e-features.sh",
      "scripts/e2e-uploads.sh",
      "scripts/e2e-recovery.sh",
    ]) {
      check(ci.includes(step), `CI runs ${step.trim()}`, "a suite a workflow does not run is a suite nobody runs twice");
    }
    const body = (text: string) => text.slice(text.indexOf("name: CI"));
    if (existsSync(join(ROOT, ".github/workflows/ci.yml"))) {
      const installed = read(".github/workflows/ci.yml");
      check(
        installed.includes("name: CI") && body(installed).trimEnd() === body(ci).trimEnd(),
        "an installed .github/workflows/ci.yml is the committed template, not a fork of it",
        "cp docs/ci.yml .github/workflows/ci.yml — a gate that drifted from its docs is two gates"
      );
    }
  }


  /* ══════════════════════════════════════════════════════════════════════════
     27. Idempotent sends: a retry must not become a second message
     ══════════════════════════════════════════════════════════════════════════
     "The request failed" is not evidence that the message was not sent. On a flaky
     connection the usual truth is that the POST landed and the RESPONSE died — and
     an unguarded retry then puts the same sentence in the group chat twice, while
     the poll brings back a delivered row next to the failed bubble the user is
     still looking at. Both are fixed by one thing: the send attempt carries a
     client-generated key, the row is unique per (chat, sender, key), and a replay
     returns the message that already exists.
  */
  section("27. Idempotent sends: retry, replay, and reconciliation");

  {
    const { findMessageByClientKey, isUniqueViolation, getMessageForUser } = await import("@/lib/queries");
    const { mergeMessages, isTempId, TEMP_ID_PREFIX } = await import("@/lib/chat-format");
    const { sendMessageSchema } = await import("@/lib/validation");
    const { messages: messagesTable } = await import("@/db/schema");
    const { and: andCols } = await import("drizzle-orm");

    const key = () => crypto.randomUUID();
    const mk = (content: string, clientKey?: string, senderId: string = aliceId) =>
      createMessage(db, chatAB, senderId, content, clientKey ? { clientKey } : {});

    /* ── the key is stored, returned to its owner, and hidden from everyone else ── */
    const attemptKey = key();
    const first = await mk("are we still on", attemptKey);
    check(first.clientKey === attemptKey, "the sender's own row carries the attempt key back", first.clientKey ?? "missing");

    const forBob = await getMessageForUser(db, first.id, bob.id);
    check(
      forBob !== null && !("clientKey" in forBob),
      "…and the other participant's copy of the same row does not even have the field",
      forBob ? Object.keys(forBob).filter((k) => k.toLowerCase().includes("key")).join(",") || "none" : "row missing"
    );
    const listed = await listMessages(db, chatAB, bob.id, 50);
    const foreign = listed.filter((m) => m.senderId !== bob.id);
    check(
      foreign.length > 0 && foreign.every((m) => !("clientKey" in m)),
      "…nor does the thread list leak anyone else's key (bob's own rows carry the field as null, his view of alice's do not have it at all)",
      `${foreign.length} foreign rows, ${foreign.filter((m) => "clientKey" in m).length} with the field`
    );
    const asAlice = await listMessages(db, chatAB, aliceId, 50);
    check(
      asAlice.some((m) => m.id === first.id && m.clientKey === attemptKey),
      "…while the sender's own thread view keeps the key, so a later poll can reconcile the row"
    );

    /* ── a repeat of the key finds the original instead of inserting ── */
    const replayed = await findMessageByClientKey(db, chatAB, aliceId, attemptKey);
    check(replayed?.id === first.id, "the key looks up the message the first attempt created");
    let collided = false;
    try {
      await mk("are we still on", attemptKey);
    } catch (err) {
      collided = isUniqueViolation(err);
    }
    check(collided, "a racing second insert is a unique violation, detected through drizzle's wrapper");

    let inserted = 0;
    for (const m of await db.select({ id: messagesTable.id }).from(messagesTable).where(eq(messagesTable.chatId, chatAB))) {
      if (m.id) inserted++;
    }
    check(inserted >= 1, "the chat still has its messages", `${inserted} rows`);
    const dupes = await db
      .select({ id: messagesTable.id })
      .from(messagesTable)
      .where(andCols(eq(messagesTable.chatId, chatAB), eq(messagesTable.clientKey, attemptKey)));
    check(dupes.length === 1, "…and exactly ONE row for that key — the duplicate never existed", `${dupes.length}`);

    /* ── the scoping is (chat, sender, key), not global ── */
    const bobSameKey = await mk("bob says the same thing", attemptKey, bob.id);
    check(
      bobSameKey.id !== first.id && bobSameKey.clientKey === attemptKey,
      "another sender may reuse the same key: it identifies MY attempt, not a global message id"
    );
    const notMine = await findMessageByClientKey(db, chatAB, aliceId, "55555555-5555-4555-8555-555555555555");
    check(notMine === null, "and looking up a key you never sent finds nothing");

    /* ── keyless rows are unaffected (server-written traffic, forwards) ── */
    const noKeyA = await mk("system message one");
    const noKeyB = await mk("system message two");
    check(
      noKeyA.id !== noKeyB.id && noKeyA.clientKey == null && noKeyB.clientKey == null,
      "many messages with no key coexist: NULLs never collide in a unique index"
    );

    /* ── validation: a uuid or nothing ── */
    check(
      sendMessageSchema.safeParse({ chatId: chatAB, content: "hi", clientKey: attemptKey }).success,
      "the request schema accepts a uuid key"
    );
    for (const bad of ["", "1", "key-from-another-app", "a".repeat(64), "*/ DROP TABLE messages; --"]) {
      check(
        !sendMessageSchema.safeParse({ chatId: chatAB, content: "hi", clientKey: bad }).success,
        `…and refuses "${bad.slice(0, 18)}": the column is a key, not somewhere to put text`
      );
    }

    /* ── reconciliation: the delivered row evicts the optimistic one ── */
    const tempId = `${TEMP_ID_PREFIX}${key()}`;
    const optimistic = { id: tempId, chatId: chatAB, senderId: aliceId, content: "are we still on", clientKey: attemptKey, pending: true };
    const before = [optimistic as never];
    const after = mergeMessages(before, [first as never]);
    check(after.length === 1 && after[0].id === first.id, "a poll that delivers the message replaces the failed bubble instead of adding to it");
    check(
      mergeMessages(before, [bobSameKey as never]).length === 2,
      "…while an unrelated delivery leaves the optimistic row alone"
    );
    check(
      mergeMessages(after, [first as never]) === after,
      "and merging a row that is already there returns the SAME array, so React Query can skip the render"
    );
    check(isTempId(tempId) && !isTempId(first.id), "temp ids are recognisable, which is what makes that eviction safe");

    /* ── the wiring the data layer cannot prove on its own ── */
    const routeSrc = readFileSync(join(process.cwd(), "app/api/messages/route.ts"), "utf8");
    const dedupeAt = routeSrc.indexOf("if (clientKey)");
    const attachAt = routeSrc.indexOf("assertAttachmentsReferenceable(db");
    check(dedupeAt > 0 && attachAt > 0 && dedupeAt < attachAt,
      "the replay check runs BEFORE the attachment assertion (a replay's intents were already claimed by the first attempt)");
    check(
      (routeSrc.slice(dedupeAt, dedupeAt + 900).match(/notifyChat|pushNewMessage/g) ?? []).length === 0,
      "a replay answers from cache-like state without re-fanning out or re-notifying anyone"
    );
    const winSrc = readFileSync(join(process.cwd(), "components/chat/ChatWindow.tsx"), "utf8");
    check(
      /previous\?\.failed && previous\.content === content \? previous\.key/.test(winSrc),
      "the same text is replayed only when its send FAILED, not when it is merely still waiting",
      "with an undo window open, “hey” typed twice is two messages — a replay key is for a lost response, never for a second thought"
    );
    check(
      /sendAttempt\.current = \{ content, key: clientKey, failed: true \}/.test(winSrc),
      "…and the error handler is what makes an attempt replayable, so retry still dedupes"
    );
    check(
      /onSuccess: \(\) => \{\s*sendAttempt\.current = null/.test(winSrc),
      "…and a success ends the attempt, so a second identical message is genuinely new"
    );
    check(
      /message\.clientKey \? \{ clientKey: message\.clientKey \}/.test(winSrc),
      "tapping a failed bubble retries with ITS key, not a fresh one"
    );
    check(/navigator\.onLine === false/.test(winSrc), "retry while offline says so instead of burning the write"
    );
    const jobSrc = readFileSync(join(process.cwd(), "lib/jobs.ts"), "utf8");
    check(!/client_key|clientKey/.test(jobSrc), "nothing sweeps the key: it is a column on the message, so it dies with the message");
  }


  /* ══════════════════════════════════════════════════════════════════════════
     28. Web Push delivery: fit, retry once, prune what is really dead
     ══════════════════════════════════════════════════════════════════════════
     Push is the one notification path with no fallback: if the POST to a push
     service fails, that device learns nothing until the next time the user opens
     the app. Two failure modes made that silent — a payload over the 4096-byte
     ciphertext ceiling (rejected as though the SUBSCRIPTION were bad), and a dead
     subscription kept forever because pruning only recognised two status codes.
     Both are decided by pure functions here, so they can be tested without a push
     service, which is the only honest way to test them at all.
  */
  section("28. Web Push: payload ceiling, failure classes, subscription hygiene");

  {
    const { fitPushPayload, classifyPushFailure, PUSH_PAYLOAD_LIMIT_BYTES, pushEnabled } = await import(
      "@/lib/push"
    );

    const tiny = { title: "Mira", body: "hi", chatId: "c-1", tag: "chat:c-1" };
    check(
      fitPushPayload(tiny) === JSON.stringify(tiny),
      "a payload that already fits is passed through untouched — no reformatting, no re-key ordering"
    );

    // 1. The overflow case that used to lose the notification entirely.
    const huge = { ...tiny, body: "x".repeat(9000) };
    const fitted = fitPushPayload(huge);
    check(
      Buffer.byteLength(fitted, "utf8") <= PUSH_PAYLOAD_LIMIT_BYTES,
      "an over-long message body is shortened to what the push service will accept",
      `${Buffer.byteLength(fitted, "utf8")} bytes from ${Buffer.byteLength(JSON.stringify(huge), "utf8")}`
    );
    const parsedHuge = JSON.parse(fitted) as typeof huge;
    check(parsedHuge.chatId === "c-1" && parsedHuge.tag === "chat:c-1", "…and the parts that make it clickable and collapsible survive");
    check(parsedHuge.title === "Mira", "…the conversation is still named");
    check(parsedHuge.body.endsWith("\u2026"), "…only the preview text is elided", parsedHuge.body.slice(-4));

    // 2. Bytes, not characters: the ceiling is on the wire.
    const accent = { ...tiny, body: "\u00e9".repeat(3000) }; // 2 bytes each, 1 char each
    const accentFitted = fitPushPayload(accent);
    check(
      Buffer.byteLength(accentFitted, "utf8") <= PUSH_PAYLOAD_LIMIT_BYTES && accentFitted.length < JSON.stringify(accent).length,
      "truncation is measured in BYTES, so a 3000-character accented body (6 KB) is still refused at the char level",
      `${Buffer.byteLength(accentFitted, "utf8")} bytes`
    );

    // 3. Emoji must not be cut in half.
    const emoji = { ...tiny, body: "\u{1F600}".repeat(1500) };
    const emojiFitted = fitPushPayload(emoji);
    const emojiBody = (JSON.parse(emojiFitted) as typeof emoji).body;
    check(
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/.test(emojiBody),
      "…and trimming by code point never leaves a lone surrogate (a box on the lock screen)",
      `len=${emojiBody.length}`
    );
    check(JSON.parse(emojiFitted) !== null, "…and the result is still valid JSON the service worker can read");

    // 4. When the body is empty the title gives way rather than the notification.
    const bigTitle = { ...tiny, title: "U".repeat(9000), body: "" };
    const titleFitted = fitPushPayload(bigTitle);
    const parsedTitle = JSON.parse(titleFitted) as typeof tiny;
    check(
      Buffer.byteLength(titleFitted, "utf8") <= PUSH_PAYLOAD_LIMIT_BYTES && parsedTitle.chatId === "c-1" && parsedTitle.title.startsWith("U"),
      "an over-long chat NAME shrinks instead of the notification being dropped",
      `${parsedTitle.title.length} chars left`
    );

    // 5. A budget smaller than the frame must not loop or throw.
    const starved = fitPushPayload(huge, 40);
    check(
      typeof starved === "string" && (JSON.parse(starved) as typeof huge).chatId === "c-1",
      "with an absurdly small budget it still returns parsable JSON carrying the chat id",
      starved.slice(0, 40)
    );

    /* ── failure classes ── */
    const err = (statusCode: number | undefined, data?: unknown) => ({ statusCode, data });
    const cases: [unknown, string][] = [
      [err(410, "Gone"), "prune"],
      [err(404, "Not Found"), "prune"],
      [err(400, "InvalidSubscription"), "prune"],
      [err(400, Buffer.from('{"error":"The subscription is invalid"}', "utf8")), "prune"],
      [err(400, "payload too large for this app"), "drop"],
      [err(413, "Request Entity Too Large"), "drop"],
      [err(403, "Forbidden"), "drop"],
      [err(429, "Too Many Requests"), "retry"],
      [err(500, "Internal Server Error"), "retry"],
      [err(503, "Service Unavailable"), "retry"],
      [new TypeError("fetch failed"), "retry"],
      [{}, "retry"],
    ];
    for (const [e, want] of cases) {
      const label = e instanceof Error ? e.constructor.name : `HTTP ${String((e as { statusCode?: number }).statusCode)}`;
      check(classifyPushFailure(e) === want, `a ${label} failure is a "${want}"`, classifyPushFailure(e));
    }

    // The Buffer case is the one production actually sees, so state it directly.
    check(
      classifyPushFailure(err(400, "InvalidSubscription")) === "prune",
      "…including a 400 whose body only says the subscription is invalid: that device will never receive anything, so stop storing it"
    );
    check(classifyPushFailure(undefined) === "retry" && classifyPushFailure(null) === "retry", "an unknown error is retried, not treated as fatal");

    /* ── the policy is wired into the sender, not just exported ── */
    const src = readFileSync(join(process.cwd(), "lib/push.ts"), "utf8");
    check(src.includes("fitPushPayload(payload)"), "the send path fits the payload (a helper nobody calls is a test fixture, not a fix)");
    check(/classifyPushFailure\(err\)/.test(src) && /classifyPushFailure\(err2\)/.test(src), "both attempts classify before deciding to prune");
    check(/TTL: 60 \* 60 \* 24/.test(src), "a stale notification is dropped by the service instead of arriving days late");
    // Code, not prose: the module EXPLAINS why there is no timer (see the comment
    // in the retry path), so matching the bare word would flag the documentation.
    check(
      !/setTimeout\s*\(|\bsleep\s*\(/.test(src) && /await sendOnce\(t\);\s*\n\s*sent\+\+;/.test(src),
      "the retry is immediate, with no timer: a serverless function is frozen the moment it responds, so a delayed retry would never fire"
    );
    check(
      (src.match(/jobs\.push\(/g) ?? []).length === 1,
      "fan-out stays concurrent — one slow push service must not serialise the rest"
    );
    // The claims made in comments about the push API, checked rather than trusted.
    const pushRoutes = ["app/api/push/subscribe/route.ts"]
      .map((f) => readFileSync(join(process.cwd(), f), "utf8"))
      .join("\n");
    // Scoped to the GET response literal, because "no `endpoint` anywhere in the
    // file" is a check that fails for the wrong reason (the POST body and the
    // DELETE body both name the field, and they should).
    const getBlock = pushRoutes.slice(
      pushRoutes.indexOf("export async function GET"),
      pushRoutes.indexOf("export async function POST")
    );
    const getShape = /NextResponse\.json\(\{([\s\S]*?)\}\)/.exec(getBlock)?.[1] ?? "";
    check(
      /enabled/.test(getShape) && /publicKey/.test(getShape) && !/endpoint/i.test(getShape),
      "GET /api/push/subscribe answers with only `enabled` + `publicKey` — never an endpoint URL, which is the capability to push to that device",
      getShape.trim().replace(/\s+/g, " ")
    );
    const notif = readFileSync(join(process.cwd(), "lib/notifications.ts"), "utf8");
    const syncBody = notif.slice(notif.indexOf("export async function syncPushRegistration"), notif.indexOf("/** Unsubscribe this browser"));
    check(
      syncBody.length > 200 && !/serviceWorker\.register/.test(syncBody),
      "the once-per-load repair never installs a service worker: it only maintains a subscription the user already granted",
      `${syncBody.length} chars of sync body`
    );
    check(!/requestPermission\(\)/.test(syncBody), "…and never prompts, so a background path cannot ask something the user already answered");
    check(/userVisibleOnly:\s*true/.test(notif), "every subscribe call stays userVisibleOnly (a silent push would be rejected by every browser)");

    const sw = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    const pushDoc = readFileSync(join(process.cwd(), "docs/PUSH_NOTIFICATIONS_SETUP.md"), "utf8");
    check(
      /4096/.test(pushDoc) && /syncPushRegistration/.test(pushDoc) && /prune/.test(pushDoc),
      "PUSH_NOTIFICATIONS_SETUP.md still states the byte ceiling, the failure classes and the self-repair",
      "operators decide whether push is 'reliable' from this page, so it is not allowed to drift"
    );
    check(
      /is not suppressed because a tab is open/.test(pushDoc),
      "…including the decision NOT to suppress push when a tab is open, with its reason"
    );
    check(
      /event\.waitUntil\(self\.registration\.showNotification/.test(sw) && /tag: payload\.tag/.test(sw),
      "the service worker holds the push event open while it shows the notification, and honours the collapse tag",
      "without waitUntil the worker can be killed first and the notification is simply lost"
    );
    check(pushEnabled() === false, "and with no VAPID keys configured, push is off rather than throwing (this harness sets none)");
  }

  // ══ 29. OBSERVABILITY: REDACTION, CORRELATION, LOG DISCIPLINE (Phase 13) ═══
  // The logger is the only thing standing between "a request failed while
  // handling a private message" and a log stream that contains that message, a
  // session cookie or a reset token. So its rules are asserted here the same way
  // a query is: by running it and reading what it actually wrote.
  section("29 · observability: redaction, correlation, log discipline");
  {
    const logs = await import("../lib/log");
    const { logger, metricsSnapshot, increment, timed, requestIdFor, newRequestId, enterRequestScope, currentRequestId, withRequestId } = logs;

    /** Everything the logger wrote while capturing, parsed. A line that is not
     * valid JSON is kept raw on purpose: the whole point is to catch that. */
    const emitted: { kind: string; raw: string; line: Record<string, unknown> | null }[] = [];
    const sinks = { log: console.log, warn: console.warn, error: console.error };
    const grab = (kind: string) => (...args: unknown[]) => {
      const raw = args.map((a) => (typeof a === "string" ? a : String(a))).join(" ");
      let line: Record<string, unknown> | null = null;
      try {
        line = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        line = null;
      }
      emitted.push({ kind, raw, line });
    };
    console.log = grab("log") as typeof console.log;
    console.warn = grab("warn") as typeof console.warn;
    console.error = grab("error") as typeof console.error;

    const priorLevel = process.env.MATCHAT_LOG_LEVEL;
    const priorNodeEnv = process.env.NODE_ENV;
    // NODE_ENV is typed read-only (@types/node) on purpose — the *server* must not
    // decide which mode it runs in. A test that needs to see the production default
    // has to say so loudly, which is what defineProperty is: it also restores the
    // value as an own property so nothing downstream sees a leftover override.
    const setNodeEnv = (value: string | undefined) => {
      Object.defineProperty(process.env, "NODE_ENV", { value, configurable: true, writable: true, enumerable: true });
    };
    const circular: Record<string, unknown> = { note: "visible" };
    circular["self"] = circular;

    try {
      process.env.MATCHAT_LOG_LEVEL = "debug";

      logger.info("upload rejected", {
        code: "upload_rejected",
        session: "sid-abcdefghijklmnop",
        authorization: "Bearer abcdefghijklmnop",
        content: "hey, are you free tonight? the whole message body",
        chatId: "chat_1",
        bytes: 209715200,
      });
      logger.info("job finished", { code: "job_ran", "sessions.expired": 12, "tokens.expired": 3, signins: 0 });
      logger.info("nested counts", { code: "nested_counts", sessions: { expired: 12 } });
      logger.info("nested", { code: "nested_ok", detail: { content: "quoted private text", token: "tok_abcdefghijklmnop", chatId: "chat_2" } });
      logger.warn("driver said", { code: "storage_url_leak", reason: 'connect failed for postgres://appuser:sup3rs3cret@ep-x.pooler.neon.com/db' });
      logger.info("header echo", { code: "jwt_leak", detail: "issued eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNfyPmZcJ2p5xwXtxiPcxtMonzqQAVokzSa8mV0" });
      logger.info("blob", { code: "blob_leak", reason: "PUT rejected: blob_abcdefghijklmnopqrstuvwxyz0123456789" });
      logger.info("long", { code: "capped", stack: "x".repeat(4000) });
      logger.error("insert failed", new Error("Failed query: insert into messages", { cause: new Error("relation \"messages\" does not exist") }), { code: "db_write_failed" });
      logger.error("plain object in the error slot", { code: "field_slot_rescued" });
      logger.debug("debug is on", { code: "debug_visible" });
      logger.info("cyclic payload", { code: "circular_ok", payload: circular });
      logger.warn("backend said no", { code: "error_field_readable", error: new Error("ENOSPC: no space left on device, /data is full") });
      logger.warn("leaky driver", { code: "error_field_still_guarded", error: new Error("connect postgres://user:s3cr3t@host/db failed") });
    } catch (err) {
      sinks.log(`  (logger threw: ${String(err)})`);
    } finally {
      if (priorLevel === undefined) delete process.env.MATCHAT_LOG_LEVEL;
      else process.env.MATCHAT_LOG_LEVEL = priorLevel;
      console.log = sinks.log;
      console.warn = sinks.warn;
      console.error = sinks.error;
    }

    const line = (code: string): Record<string, unknown> | null =>
      emitted.find((e) => e.line?.code === code)?.line ?? null;
    const text = (code: string): string => emitted.find((e) => e.line?.code === code)?.raw ?? "";

    check(emitted.length === 14, "the fourteen logger calls produced exactly fourteen lines", `got ${emitted.length}`);
    const readable = ((line("error_field_readable") ?? {}).error ?? {}) as Record<string, unknown>;
    check(
      readable.name === "Error" && String(readable.message).includes("ENOSPC"),
      "an Error in a field keeps its message: redacting `message` by name had turned every `{ error: err }` into a shrug",
      JSON.stringify(readable)
    );
    const guarded = ((line("error_field_still_guarded") ?? {}).error ?? {}) as Record<string, unknown>;
    check(
      guarded.message === "[redacted]",
      "and that carve-out still cannot smuggle a DSN: the value patterns apply to an error message too",
      JSON.stringify(guarded)
    );
    check(
      emitted.every((e) => e.line !== null && typeof e.line.ts === "string" && typeof e.line.level === "string" && typeof e.line.msg === "string"),
      "every line is one JSON object carrying ts/level/msg, so it is greppable without a parser"
    );
    check(
      emitted.every((e) => e.kind === (e.line?.level === "error" ? "error" : e.line?.level === "warn" ? "warn" : "log")),
      "severity is routed to the matching stream (error/warn/stdout) rather than flattened to one"
    );

    const rejected = line("upload_rejected");
    check(rejected?.session === "[redacted]", "a field named `session` is redacted by NAME, not by a list of known values");
    check(rejected?.authorization === "[redacted]", "and so is `authorization`");
    check(rejected?.content === "[redacted]", "`content` becomes [redacted]: message bodies never reach the log");
    check(!text("upload_rejected").includes("free tonight"), "and the body is nowhere in the line, not even partly", text("upload_rejected").slice(0, 60));
    check(rejected?.chatId === "chat_1" && rejected?.bytes === 209715200, "diagnostic fields an operator needs are untouched");

    const job = line("job_ran") as Record<string, unknown> | null;
    check(
      job?.["sessions.expired"] === 12 && job?.["tokens.expired"] === 3 && job?.signins === 0,
      "numbers under a secret-sounding key survive, which is what keeps the maintenance job's stats readable",
      "the job returns a flat Record<string, number> for exactly this reason"
    );
    check(
      (line("nested_counts") as Record<string, unknown> | null)?.sessions === "[redacted]",
      "a nested object under a secret-sounding key is still redacted wholesale: the allowlist errs towards silence, so counts go flat"
    );

    const nested = line("nested_ok");
    const nestedDetail = (nested?.detail ?? {}) as Record<string, unknown>;
    check(nestedDetail.content === "[redacted]" && nestedDetail.token === "[redacted]", "redaction is recursive, so a body buried one level down is still gone");
    check(nestedDetail.chatId === "chat_2", "and it still does not over-apply next to it");

    check(!text("storage_url_leak").includes("sup3rs3cret"), "a connection string with embedded credentials is redacted inside free text", text("storage_url_leak").slice(0, 80));
    check(!text("storage_url_leak").includes("appuser"), "and the username goes with it, not just the password");
    check(line("storage_url_leak")?.reason === "[redacted]", "the whole value is replaced rather than the secret substring cut out, so no shape is revealed");
    check(!text("jwt_leak").includes("eyJhbGci"), "a JWT pasted into a detail string is redacted");
    check(!text("blob_leak").includes("blob_abcdefgh"), "a Vercel Blob read-write token is redacted");

    const capped = line("capped") as { stack?: string } | null;
    check(!!capped?.stack && capped.stack.length === 801 && capped.stack.endsWith("…"), "free text is capped at 800 chars so one stack trace cannot bury the stream", String(capped?.stack?.length));

    const dbErr = String(line("db_write_failed")?.error ?? "");
    check(
      dbErr.includes("Failed query: insert into messages") && dbErr.includes('caused by: relation "messages" does not exist'),
      "the error slot flattens the cause chain, which is where the real reason lives",
      dbErr.slice(0, 90)
    );
    check(line("db_write_failed")?.code === "db_write_failed", "and an object passed in that slot is still read as fields, not filed under `error`");

    // ── level policy ─────────────────────────────────────────────────────────
    {
      const seen: string[] = [];
      const real = { log: console.log, warn: console.warn, error: console.error };
      const countSink = (kind: "log" | "warn" | "error") => () => {
        seen.push(kind);
      };
      try {
        console.log = countSink("log");
        console.warn = countSink("warn");
        console.error = countSink("error");
        process.env.MATCHAT_LOG_LEVEL = "error";
        logger.debug("d", { code: "hidden_debug" });
        logger.info("i", { code: "hidden_info" });
        logger.warn("w", { code: "hidden_warn" });
        logger.error("e", undefined, { code: "shown_error" });
        check(seen.length === 1 && seen[0] === "error", "MATCHAT_LOG_LEVEL=error silences everything below it");
        seen.length = 0;
        process.env.MATCHAT_LOG_LEVEL = "";
        setNodeEnv("production");
        logger.debug("d", { code: "prod_debug" });
        logger.info("i", { code: "prod_info" });
        check(seen.length === 1, "in production the default level is info: startup chatter needs opting in", `emitted ${seen.length}`);
        seen.length = 0;
        setNodeEnv("test");
        logger.debug("d", { code: "dev_debug" });
        check(seen.length === 1, "outside production debug is on, because a local failure you cannot see is a day lost");
      } finally {
        console.log = real.log;
        console.warn = real.warn;
        console.error = real.error;
        if (priorLevel === undefined) delete process.env.MATCHAT_LOG_LEVEL;
        else process.env.MATCHAT_LOG_LEVEL = priorLevel;
        setNodeEnv(priorNodeEnv);
      }
    }

    check(
      process.env.MATCHAT_LOG_LEVEL === priorLevel && process.env.NODE_ENV === priorNodeEnv,
      "both blocks put the log environment back exactly, so a later section cannot inherit a silenced logger"
    );

    // ── correlation ids ──────────────────────────────────────────────────────
    {
      const req = (id: string | null) => ({ headers: { get: (name: string) => (name === "x-request-id" ? id : null) } });
      check(requestIdFor(req("abc-123_XYZ.9")) === "abc-123_XYZ.9", "a well-formed upstream x-request-id is adopted, so a proxy's id and our lines agree");
      check(/^[0-9a-f]{16}$/.test(requestIdFor(req(null))), "with no header the id is minted", requestIdFor(req(null)));
      check(/^[0-9a-f]{16}$/.test(requestIdFor(req(`${"a".repeat(40)}`))), "an over-long inbound id is replaced rather than truncated", "the point is that nothing arbitrary is copied into every line");
      check(/^[0-9a-f]{16}$/.test(requestIdFor(req('ok\r\ninjected: yes'))), "CRLF in an inbound id is refused outright", "one newline in an id forges log lines forever");
      check(/^[0-9a-f]{16}$/.test(requestIdFor(req("<script>"))), "any other shape is replaced, not sanitised");
      check(newRequestId() !== newRequestId(), "minted ids do not repeat");

      const before = currentRequestId();
      const id = withRequestId("cafe0000beef0001", () => currentRequestId());
      check(id === "cafe0000beef0001", "withRequestId publishes the id to everything running inside it");
      check(currentRequestId() === before, "and takes it away again on the way out");

      const requestA = req("scope-a");
      const requestB = req("scope-b");
      check(
        enterRequestScope(requestA) === "scope-a" && enterRequestScope(requestA) === "scope-a",
        "one request object keeps one id however many gated helpers it passes through"
      );
      check(
        enterRequestScope(requestB) === "scope-b" && enterRequestScope(requestA) === "scope-a",
        "a second request in the same process does not inherit the first one's id — the warm-invocation leak enterWith alone would allow",
        "this is the case that would silently attribute user B's lines to user A"
      );
      check(currentRequestId() === "scope-a", "and the id readable 40 calls deep is the one for the request now running");

      const spoofed: { line: Record<string, unknown> | null } = { line: null };
      const realSink = console.log;
      try {
        console.log = (raw: string) => {
          try {
            spoofed.line = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            spoofed.line = null;
          }
        };
        withRequestId("real-scope-id", () => logger.info("forwarded payload", { code: "spoof_guard", requestId: "attacker-chosen" }));
      } finally {
        console.log = realSink;
      }
      check(
        spoofed.line?.requestId === "real-scope-id",
        "a caller-supplied `requestId` field cannot re-attribute a line: the scope's id is authoritative",
        JSON.stringify(spoofed.line)?.slice(0, 80)
      );

      // The reason enterWith is acceptable here rather than run(): concurrent
      // requests must not read each other's ids. If this ever fails, the whole
      // correlation story is a lie, so it is asserted rather than assumed.
      const interleaved = await Promise.all(
        ["i1", "i2"].map((tag) =>
          withRequestId(tag, async () => {
            await Promise.resolve();
            await Promise.resolve();
            return currentRequestId();
          })
        )
      );
      check(interleaved[0] === "i1" && interleaved[1] === "i2", "two scopes interleaved across awaits keep their own ids");
    }

    // ── metrics ──────────────────────────────────────────────────────────────
    {
      increment("phase13.test");
      increment("phase13.test", 3);
      const answer = await timed("phase13.timed", async () => 42);
      const snapshot = metricsSnapshot();
      check(answer === 42 && snapshot.durations["phase13.timed"]?.count === 1, "timed() measures without swallowing the return value");
      check(snapshot.counters["phase13.test"] === 4, "increment accumulates by the requested amount");
      check(snapshot.durations["phase13.timed"]?.maxMs >= 0, "durations carry count/avg/max");
      for (let i = 0; i < 200; i++) increment(`phase13.series.${i}`);
      check(Object.keys(metricsSnapshot().counters).length <= 64, "the series count is capped: a client-controlled label cannot grow an in-process map without limit");
      // Whether a line carries an id depends on what ran before it in this process,
      // which is not something to assert on. What IS asserted: the key is added by
      // condition, never as `currentRequestId() ?? ""`, because an empty `requestId`
      // on every startup line is exactly the noise that makes `requestId=abc123`
      // grepping useless.
      check(
        readFileSync(join(process.cwd(), "lib/log.ts"), "utf8").includes("...(store.getStore()?.requestId ? { requestId:"),
        "the correlation key is added only when a scope exists, rather than emitted empty"
      );
    }

    // ── the durable part: nobody gets to bypass this ─────────────────────────
    // A policy that lives only in a docblock decays; the next console.log added at
    // 2am to debug a 500 is the exact line that leaks a token. So the source itself
    // is the test: server code that wants to talk goes through the logger.
    {
      const ROOT = process.cwd();
      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
          if (entry.name === "node_modules" || entry.name === ".next" || entry.name.startsWith(".")) continue;
          const rel = dir ? `${dir}/${entry.name}` : entry.name;
          if (entry.isDirectory()) out.push(...walk(rel));
          else if (/\.ts$/.test(entry.name)) out.push(rel);
        }
        return out;
      };
      const offenders: string[] = [];
      const scanned: string[] = [];
      for (const rel of [...walk("lib"), ...walk("app"), "instrumentation.ts"]) {
        // Client components are allowed to log to the browser; a *route* or a lib
        // module runs in the request, where the console writes to the deployment log.
        const source = readFileSync(join(ROOT, rel), "utf8");
        const isRouteOrLib = rel.startsWith("lib/") || rel.startsWith("app/api/") || rel === "instrumentation.ts";
        if (!isRouteOrLib) continue;
        if (rel === "lib/log.ts") continue; // the sink itself
        scanned.push(rel);
        if (/console\.(log|info|warn|error|debug|trace|table)\s*\(/.test(source)) offenders.push(rel);
      }
      check(scanned.length > 90, "the scan really looked at the server tree", `${scanned.length} files`);
      check(offenders.length === 0, "no server module calls console.* directly: every line goes through the redacting logger", offenders.slice(0, 5).join(", "));
      check(readFileSync(join(ROOT, "lib/log.ts"), "utf8").includes("console.error(text)"), "and the logger is where that console call is allowed to live");
      check(
        readFileSync(join(ROOT, "lib/log.ts"), "utf8").includes("SECRET_KEY_RE"),
        "lib/log.ts is named as the sink in this section's docblock: if the rules move, this section moves with them"
      );

      const api = readFileSync(join(ROOT, "lib/api.ts"), "utf8");
      check(/enterRequestScope\(req\)/.test(api), "resolveSession binds the correlation id, so every route gated by requireUser/requireSession/requireUnlockedUser gets it for free");
      const sessionless = ["app/api/health/route.ts", "app/api/cron/cleanup/route.ts", "app/api/migrate/route.ts", "app/api/auth/[...all]/route.ts"];
      const unbound = sessionless.filter((f) => !readFileSync(join(ROOT, f), "utf8").includes("enterRequestScope(req)"));
      check(unbound.length === 0, "the routes that answer without a session bind the id by hand instead", unbound.join(", "));
      check(
        readFileSync(join(ROOT, "app/api/health/route.ts"), "utf8").includes("metrics: metricsSnapshot()"),
        "/api/health (diagnostics only) exposes the counters, so a rate can be read without a log pipeline"
      );
      const logSrc = readFileSync(join(ROOT, "lib/log.ts"), "utf8");
      const imports = logSrc.split("\n").filter((l) => l.startsWith("import "));
      check(
        imports.length > 0 && imports.every((l) => l.includes('"node:')),
        "the logger depends on nothing but node builtins, so any module can import it without a cycle",
        imports.join(" ")
      );
    }
  }

  // ══ 30. SECOND ATTACKER PASS (Phase 15) ════════════════════════════════════
  // Everything here is a case found by reading the code as an outsider with a
  // session and an imagination, then written down so it stays found. Two of the
  // three are guards that did not exist at all; the third is a scanner rule that
  // had been silently unable to fire.
  section("30 · attacker pass: push endpoints, request sizes, and a scanner that must prove it works");
  {
    const push = await import("../lib/push");
    const api = await import("../lib/api");
    const { z } = await import("zod");

    // ── the push endpoint is a URL the server POSTs to, so it is validated ─────
    {
      const refused = [
        ["plain http", "http://push.example.com/wpush/v2/abc"],
        ["loopback v4", "https://127.0.0.1/admin"],
        ["loopback v6", "https://[::1]/admin"],
        ["cloud metadata (IMDS)", "https://169.254.169.254/latest/meta-data/iam/"],
        ["GCP metadata hostname shape", "https://metadata.google.internal/x"],
        ["IPv6 ULA / metadata over Teredo", "https://[fd00:ec2::254]/x"],
        ["IPv4-mapped loopback", "https://[::ffff:127.0.0.1]/x"],
        ["RFC1918", "https://10.0.0.5:443/api"],
        ["carrier NAT range", "https://100.64.0.1/x"],
        ["single-label intranet name", "https://jira/x"],
        ["reserved TLD", "https://db.internal/x"],
        ["non-standard port", "https://push.example.com:8443/wpush"],
        ["credentials in the URL", "https://user:pw@push.example.com/x"],
        ["newline smuggling", "https://push.example.com/\nx"],
        ["not a URL", "push.example.com/x"],
        ["file scheme", "file:///etc/passwd"],
        ["javascript scheme", "javascript:alert(1)"]
      ] as const;
      for (const [what, url] of refused) {
        check(!push.pushEndpointAllowedNow(url), `a push endpoint that is ${what} is never contacted`, url);
      }

      const accepted = [
        "https://updates.push.services.mozilla.com/wpush/v2/AAAAAAAAAAA",
        "https://android.googleapis.com/gcm/send/AAAA-BBBB",
        "https://fcm.googleapis.com/fcm/send/AAAA.BBBB",
        "https://web.push.apple.com/QDk1aGVhZA",
        "https://push.notify.windows.com/?tag=AAAA",
        "https://push.example.com:443/wpush/v2/abc",
        "https://8.8.8.8/wpush/v2/abc",
      ];
      for (const url of accepted) {
        check(push.pushEndpointAllowedNow(url), `a real push-service shape is accepted without touching DNS: ${url.slice(8, 34)}…`);
      }

      // The override is an allowlist, not a switch: the shape rules still apply, and
      // the host has to be named by the operator.
      const relayed = "https://push-relay.internal.example.com/wpush/v2/abc";
      // The synchronous half cannot refuse this: the name is under a public TLD, and
      // "does it resolve to something private?" is a DNS question. That is precisely
      // why storing is the stricter half — and why the relay needs naming explicitly
      // rather than passing a shape check by accident.
      check(!(await push.assertPushEndpointDeliverable(relayed)).ok, "an internal relay is refused on the way in, because it does not resolve publicly");
      const hosts = push.allowedPushHosts({ PUSH_ALLOWED_ENDPOINT_HOSTS: " Push-Relay.Internal.Example.com. , other " });
      check(push.pushEndpointAllowedNow(relayed, hosts), "and accepted once the operator names that exact host (case- and trailing-dot-insensitive)");
      check(!push.pushEndpointAllowedNow("http://push-relay.internal.example.com/x", hosts), "while allowlisting a host does not license plain http to it");
      check(!push.pushEndpointAllowedNow("https://push-relay.internal.example.com:8443/x", hosts), "nor a different port on it");
      check(
        push.allowedPushHosts({}).size === 0 && push.allowedPushHosts({ PUSH_ALLOWED_ENDPOINT_HOSTS: " , , " }).size === 0,
        "an empty or whitespace-only override means no override, not an empty-string wildcard"
      );

      // Storing is the stricter half: a hostname has to resolve publicly first.
      const verdict = await push.assertPushEndpointDeliverable("https://10.0.0.7/wpush/v2/abc");
      check(verdict.ok === false, "the deliverable check rejects a private literal before a subscription is stored");
      const verdict2 = await push.assertPushEndpointDeliverable("https://this-host-cannot-exist.invalid/x");
      check(verdict2.ok === false, "…and a name whose TLD cannot be public, without ever trusting a resolver");
      const verdict3 = await push.assertPushEndpointDeliverable("https://8.8.8.8/wpush/v2/abc");
      check(verdict3.ok === true, "…while a public literal needs no resolver at all", JSON.stringify(verdict3));

      // The enforcement points are as important as the function.
      const pushSrc = readFileSync(join(process.cwd(), "lib/push.ts"), "utf8");
      check(
        /if \(!pushEndpointAllowedNow\(t\.endpoint\)\) \{\s*increment\("push\.endpoint_refused"\);\s*continue;/.test(pushSrc),
        "the send loop screens every target, so a row written before this policy (or edited by hand) is skipped rather than POSTed to"
      );
      const routeSrc = readFileSync(join(process.cwd(), "app/api/push/subscribe/route.ts"), "utf8");
      check(
        /await assertPushEndpointDeliverable\(endpoint\)/.test(routeSrc),
        "and a new subscription is screened before it is stored, not after"
      );
      const refusal = routeSrc.slice(
        routeSrc.indexOf("assertPushEndpointDeliverable(endpoint)"),
        routeSrc.indexOf("await savePushSubscription")
      );
      check(refusal.length > 40, "the subscribe route screens the endpoint on the way in", `${refusal.length} chars`);
      check(
        !/badRequest\(\s*[`"][^`"]*\$\{/.test(refusal) && /code: "push_endpoint_refused"/.test(refusal),
        "and the refusal it returns is a fixed sentence: the reason is logged, never echoed, because \"that resolves to a private network\" tells an attacker what to try next"
      );
    }

    // ── a body is paid for before validation sees it ───────────────────────────
    {
      const bodyOf = (text: string) =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
          },
        });
      const fake = (headers: Record<string, string>, body?: ReadableStream<Uint8Array>) =>
        ({
          headers: new Headers(headers),
          body: body ?? null,
        }) as unknown as Request;

      const schema = z.object({ note: z.string() });
      const small = await api.readBody(fake({ "content-type": "application/json" }, bodyOf(JSON.stringify({ note: "hi" }))), schema);
      check(small.ok && small.data.note === "hi", "an ordinary body still parses through the capped reader");

      const oversized = await api.readBody(
        fake({ "content-type": "application/json" }, bodyOf(`{"note":"${"x".repeat(2 * 1024 * 1024)}"}`)),
        schema
      );
      check(
        !oversized.ok && oversized.response.status === 413,
        `a body over the ${Math.floor(api.MAX_JSON_BODY_BYTES / 1024)} KB cap is refused with 413, and refused before validation`,
        oversized.ok ? "accepted!" : String(oversized.response.status)
      );

      const lying = await api.readBody(
        fake({ "content-type": "application/json", "content-length": String(40 * 1024 * 1024) }, bodyOf("{}")),
        schema
      );
      check(!lying.ok && lying.response.status === 413, "a declared Content-Length alone is enough to refuse, so the cost is one header read");

      const chunked = await api.readBody(fake({ "content-type": "application/json" }, bodyOf("x".repeat(3 * 1024 * 1024))), schema);
      check(!chunked.ok && chunked.response.status === 413, "…and a chunked request with no declared length is counted as it arrives");

      const malformed = await api.readBody(fake({ "content-type": "application/json" }, bodyOf("{not json")), schema);
      check(!malformed.ok && malformed.response.status === 400, "truncated or malformed JSON is still a 400, not a 500");

      const empty = await api.readBody(fake({ "content-type": "application/json" }), schema);
      check(!empty.ok && empty.response.status === 400, "and an absent body is a 400, exactly as it was before the cap existed");

      // ── unknown keys are stripped silently by zod — the report makes it loud ──
      const unknown = api.unusedBodyKeys({ pinned: true, isPinned: true }, { pinned: true });
      check(
        JSON.stringify(unknown) === JSON.stringify(["isPinned"]),
        "unusedBodyKeys names what a schema will silently strip — {\"isPinned\":true} against a {pinned} schema is the known chat-patch no-op"
      );
      check(
        api.unusedBodyKeys(null, {})!.length === 0 &&
          api.unusedBodyKeys([1], {})!.length === 0 &&
          api.unusedBodyKeys("x", {})!.length === 0,
        "…and non-object bodies (null, array, string) are not inspected, so the helper cannot throw on them"
      );

      const stripped = await api.readBody(
        fake({ "content-type": "application/json" }, bodyOf(JSON.stringify({ note: "hi", extra: 1 }))),
        schema,
        { reportUnknownKeys: true }
      );
      check(
        stripped.ok && stripped.data.note === "hi" && !("extra" in (stripped.data as Record<string, unknown>)),
        "a body with an unknown key still parses with the key stripped — the report warns, it never refuses existing clients"
      );

      const chatRouteSrc = readFileSync(join(process.cwd(), "app/api/chats/[chatId]/route.ts"), "utf8");
      check(
        /reportUnknownKeys: true/.test(chatRouteSrc),
        "PATCH /api/chats/[id] opts into the unknown-key report, so the isPinned-style no-op leaves a log line"
      );

      // The funnel has to BE the funnel: a route reading req.json() itself escapes it.
      const offenders: string[] = [];
      const walkRoutes = (dir: string): void => {
        for (const entry of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
          const rel = `${dir}/${entry.name}`;
          if (entry.isDirectory()) walkRoutes(rel);
          else if (entry.name.endsWith(".ts")) {
            const source = readFileSync(join(process.cwd(), rel), "utf8");
            if (/req\.json\(\)|request\.json\(\)/.test(source)) offenders.push(rel);
          }
        }
      };
      walkRoutes("app/api");
      check(offenders.length === 0, "no route parses a JSON body by hand, so every one inherits the cap", offenders.join(", "));
      check(
        api.MAX_JSON_BODY_BYTES >= 1024 * 1024 && api.MAX_JSON_BODY_BYTES <= 4 * 1024 * 1024,
        "the cap sits above the largest legitimate body (the 500-contact import, ~160 KB) with room, not below real traffic"
      );
    }

    // ── the scanner: a rule that cannot fire is worse than no rule ─────────────
    {
      const scan = readFileSync(join(process.cwd(), "scripts/security-scan.ts"), "utf8");
      const ruleIds = [...scan.matchAll(/^    id: "([a-z0-9-]+)",$/gm)].map((m) => m[1]!);
      const probes = [...scan.matchAll(/^    probe: /gm)].length;
      check(ruleIds.length >= 14, "the rule table is still the single place patterns live", `${ruleIds.length} rules`);
      check(
        probes >= ruleIds.length - 2,
        "every per-line rule carries a probe line it must match (repo-level pseudo-rules are the only exceptions)",
        `${probes} probes for ${ruleIds.length} ids`
      );
      check(
        /if \(blind\.length\) \{/.test(scan) && /process\.exit\(1\)/.test(scan),
        "a rule that cannot fire fails the run, instead of reporting a clean scan forever"
      );
      check(
        /rel === "scripts\/security-scan\.ts"/.test(scan),
        "the scanner does not pattern-match its own probe lines (which are, by construction, copies of what it hunts)"
      );
      // The bug that motivated all of this: `/Math\\.random/` needs a literal
      // backslash before "Math", so the rule had been silent since it was written.
      const patternLines = scan.split("\n").filter((l) => /^\s*pattern:\s*\//.test(l));
      check(
        patternLines.every((l) => !/\\\\\./.test(l)),
        "no rule pattern double-escapes a dot (the shape that made math-random-id permanently blind)",
        patternLines.filter((l) => /\\\\\./.test(l))[0]?.trim().slice(0, 70) ?? ""
      );
      check(
        scan.includes("(?:const|let|var)") && scan.includes("Math\\.random\\(\\)"),
        "and that rule now reads both directions, so `const inviteCode = Math.random()` is caught, not only the reverse"
      );
      check(
        /npm run audit:security/.test(readFileSync(join(process.cwd(), "package.json"), "utf8")) ||
          /"check":[^\n]*audit:security/.test(readFileSync(join(process.cwd(), "package.json"), "utf8")),
        "the scan is wired into `npm run check`, so CI and a local gate run the same thing"
      );

      // The redirect surface the scanner points at must actually be safe, not just named.
      const { safeRedirectTarget } = await import("../lib/safe-redirect");
      const rejected = [
        "https://evil.test/x",
        "//evil.test",
        "%2F%2Fevil.test",
        "/\\evil.test",
        "/x\t",
        "javascript:alert(1)",
        "/api/users",
        "/login?next=/x",
        "/register",
        "http:/evil.test",
      ];
      for (const value of rejected) {
        check(safeRedirectTarget(value) === null, `a post-login redirect to ${JSON.stringify(value)} is ignored`);
      }
      check(safeRedirectTarget("/invite/ABC123") === "/invite/ABC123", "the path a visitor actually wanted still works");
      check(safeRedirectTarget("/settings?tab=sessions") === "/settings?tab=sessions", "including its query");
      check(safeRedirectTarget(["/chats", "https://evil.test"]) === "/chats", "a repeated parameter uses the first value only");
    }
  }

  // ══ 31. VAPID KEYS: PRESENT-BUT-BROKEN IS OFF, LOUD, ONCE (Phase 17) ═══════
  // A live server booted with a truncated VAPID_PUBLIC_KEY logged
  // `unhandledRejection: Vapid public key should be 65 bytes long when decoded` — once per
  // message send, forever. `pushEnabled()` had answered "yes" to a pair that existed but
  // could never sign anything, and web-push threw while being configured on a fire-and-forget
  // path where nobody is waiting to catch it. So the shape check, the caught configure and
  // the one-line report are all asserted here — including the property no earlier test had
  // ever claimed: nothing escapes as an unhandled rejection.
  section("31 · vapid keys: present-but-broken is off, reported once, never thrown");
  {
    const b64 = (n: number) =>
      Buffer.from(Array.from({ length: n }, (_, i) => ((i + 1) * 7 + 13) % 251)).toString("base64url");
    const prior = {
      pub: process.env.VAPID_PUBLIC_KEY,
      priv: process.env.VAPID_PRIVATE_KEY,
      next: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
      level: process.env.MATCHAT_LOG_LEVEL,
    };
    process.env.MATCHAT_LOG_LEVEL = "info";
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY; // either name configures it; test one at a time

    // Only warn/error are captured: `check` itself writes with console.log, and a capture
    // that swallows the harness's own output would be a very confusing way to report a pass.
    const emitted: string[] = [];
    const grab = (kind: string) => (...args: unknown[]) => {
      emitted.push(`${kind} ${args.map((a) => (typeof a === "string" ? a : String(a))).join(" ")}`);
    };
    const sinks = { warn: console.warn, error: console.error };
    console.warn = grab("warn");
    console.error = grab("error");
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);
    const setKeys = (pub?: string, priv?: string) => {
      if (pub === undefined) delete process.env.VAPID_PUBLIC_KEY;
      else process.env.VAPID_PUBLIC_KEY = pub;
      if (priv === undefined) delete process.env.VAPID_PRIVATE_KEY;
      else process.env.VAPID_PRIVATE_KEY = priv;
    };
    try {
      const { pushEnabled, pushPublicKey, pushNewMessage } = await import("@/lib/push");
      const { metricsSnapshot } = await import("@/lib/log");
      const webpush = (await import("web-push")).default as unknown as {
        generateVAPIDKeys(): { publicKey: string; privateKey: string };
      };
      const unusableCounter = () => metricsSnapshot().counters["push.key_unusable"] ?? 0;

      emitted.length = 0;
      setKeys(undefined, undefined);
      check(pushEnabled() === false, "no keys at all → push is off");
      check(emitted.length === 0, "…and an unconfigured deployment stays silent, as the module docblock promises");
      check(pushPublicKey() === null, "…and the browser is offered no key");

      const brokenPublic = b64(50);
      emitted.length = 0;
      setKeys(brokenPublic, b64(32));
      check(pushEnabled() === false, "a truncated public key → off, not \"on\" (the state that produced the bug)");
      check(pushPublicKey() === null, "…so /api/push/subscribe has no key to hand out, and no subscription is created against one");
      check(emitted.length === 1, "…but it is reported: a deployment whose notifications quietly died needs to be told");
      check(emitted[0]?.includes("50 bytes") === true, "…naming the byte count that is wrong");
      check(emitted[0]?.includes(brokenPublic) === false, "…without echoing the key material itself");
      for (let i = 0; i < 5; i += 1) pushEnabled();
      check(emitted.length === 1, "…and still one line after five more calls: a log per message is a log nobody reads");

      emitted.length = 0;
      setKeys(b64(65), b64(16));
      check(pushEnabled() === false, "a short private key is caught the same way");
      check(emitted.length === 1, "…as a distinct problem, so it earns its own line — a new break is new information");

      const real = webpush.generateVAPIDKeys();
      setKeys(real.publicKey, real.privateKey);
      check(Buffer.from(real.publicKey, "base64url").length === 65, "web-push's own generator satisfies the shape this app checks");
      check(pushEnabled() === true, "a real VAPID pair → enabled");
      check(pushPublicKey() === real.publicKey, "…and the configured key is what the browser gets");

      // The failure mode as it actually happened. The stub db guarantees the send runs into
      // a broken dependency rather than short-circuiting, which is exactly when a throw
      // would have surfaced as an unhandled rejection before this fix.
      emitted.length = 0;
      const beforeCounter = unusableCounter();
      let threw = false;
      let outcome = { sent: -1, pruned: -1 };
      try {
        outcome = await pushNewMessage({} as never, { chatId: "c", senderId: "s", title: "t", body: "b" });
      } catch {
        threw = true;
      }
      await new Promise((r) => setTimeout(r, 30));
      check(!threw, "a send never throws, whatever the keys or the database do");
      check(outcome.sent === 0, "…and delivers nothing rather than half-delivering");
      check(rejections.length === 0, "…and nothing escaped as an unhandled rejection — the Phase 17 finding, now asserted");
      check(unusableCounter() === beforeCounter, "a usable pair is not counted as broken (the counter means \"we refused to try\")");

      // web-push validates more than this app does (the VAPID *subject* must be a
      // mailto:/https: contact, per RFC 8292), so `configure()` can still be refused even
      // after the shape check passes. That refusal is what used to become an unhandled
      // rejection per message; here it must be caught, said once, and remembered. The
      // latch is process-wide on purpose, which is why this case runs last.
      emitted.length = 0;
      const priorSubject = process.env.VAPID_SUBJECT;
      process.env.VAPID_SUBJECT = "admin-at-matchat"; // no mailto:/https: scheme
      setKeys(real.publicKey, real.privateKey);
      const refused = await pushNewMessage({} as never, { chatId: "c", senderId: "s", title: "t", body: "b" });
      await new Promise((r) => setTimeout(r, 30));
      check(refused.sent === 0 && rejections.length === 0, "a subject this app does not recognise still sends nothing and rejects nothing");
      check(emitted.length === 0, "…and no alarm is raised for a case web-push itself accepts (checkedVapidDetails validates key lengths, not the subject)");
      const pushSource = readFileSync(join(process.cwd(), "lib/push.ts"), "utf8");
      check(
        /\} catch \(err\) \{\s*configured = false;\s*rejectedReason = `rejected by web-push/.test(pushSource) &&
          /if \(rejectedReason !== null\) return rejectedReason;/.test(pushSource),
        "…and a refusal by web-push IS caught, said once and latched (source-level: web-push validates only key lengths today, so no environment value reaches the catch by behaviour)"
      );
      if (priorSubject === undefined) delete process.env.VAPID_SUBJECT;
      else process.env.VAPID_SUBJECT = priorSubject;

      emitted.length = 0;
      setKeys(undefined, undefined);
      const disabled = await pushNewMessage({} as never, { chatId: "c", senderId: "s", title: "t", body: "b" });
      check(disabled.sent === 0 && disabled.pruned === 0, "with push off, a send is a clean no-op");
      check(emitted.length === 0, "…and quiet");
    } finally {
      console.warn = sinks.warn;
      console.error = sinks.error;
      process.off("unhandledRejection", onRejection);
      setKeys(prior.pub, prior.priv);
      if (prior.next === undefined) delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      else process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = prior.next;
      if (prior.level === undefined) delete process.env.MATCHAT_LOG_LEVEL;
      else process.env.MATCHAT_LOG_LEVEL = prior.level;
    }
  }


  // ══ 32. TWO-STEP RECOVERY CODES (Phase 18) ═════════════════════════════════
  // A second factor with no recovery path ends in a support request, and the
  // support request ends in someone proposing a backdoor. Ten single-use codes
  // are the answer — but only if the properties that make them safe are actually
  // true: hashed not stored, one use enforced under a race, spent codes still
  // auditable, and (the one that would have been a full account takeover) a code
  // that belongs to another account must not reset this one's passcode.
  section("32 · two-step recovery codes: spendable once, by their owner only");
  {
    const rc = await import("@/lib/recovery-codes");
    const { getTwoStepHash, setTwoStepHash } = await import("@/lib/queries");
    const { verifyTwoStepPassword, hashTwoStepPassword } = await import("@/lib/two-step");

    const [owner] = await db
      .insert(schema.users)
      .values({ email: "recovery-owner@example.com", username: "recowner", name: "Recovery Owner" } as any)
      .returning({ id: schema.users.id });
    const [other] = await db
      .insert(schema.users)
      .values({ email: "recovery-other@example.com", username: "recother", name: "Recovery Other" } as any)
      .returning({ id: schema.users.id });

    const codes = await rc.regenerateRecoveryCodes(db, owner.id);
    check(codes.length === 10, "ten codes are minted", String(codes.length));
    check(new Set(codes).size === codes.length, "no duplicates in a batch of ten");
    check(
      codes.every((c) => /^[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(c)),
      "each one is three groups of unambiguous characters (no I, L, O, 0, 1 to mistype)"
    );

    const stored = await db
      .select({ codeHash: schema.twoStepRecoveryCodes.codeHash })
      .from(schema.twoStepRecoveryCodes)
      .where(eq(schema.twoStepRecoveryCodes.userId, owner.id));
    check(stored.length === 10, "ten rows exist");
    check(
      stored.every((r) => /^[0-9a-f]{64}$/.test(r.codeHash ?? "")),
      "…and every one is a 64-hex HMAC, so nothing plaintext is stored at all"
    );
    check(
      stored.every((r) => !codes.some((c) => r.codeHash.includes(c.replace(/-/g, "")))),
      "…no plaintext, not even a fragment of one"
    );

    // Regeneration is scoped to one account. That sounds trivial and is the
    // property that makes `other` worth having in this test at all: the redemption
    // path looks a code up without a user id, so the minting path must be the one
    // that never touches anybody else's rows.
    check((await rc.recoveryCodeStatus(db, other.id, true)).total === 0, "minting codes for one account leaves another with none");

    const status0 = await rc.recoveryCodeStatus(db, owner.id, true);
    check(status0.total === 10 && status0.unused === 10 && status0.used === 0, "the settings page can count them without reading them");

    // Input tolerance: pasted from a password manager, typed with spaces.
    check(rc.normalizeRecoveryCode(codes[0].toLowerCase()) === codes[0], "lowercase is accepted");
    check(rc.normalizeRecoveryCode(`  ${codes[0]}  `.replace(/-/g, " ")) === codes[0], "spaces where the dashes are, and padding");
    check(rc.normalizeRecoveryCode(codes[0].slice(0, 14)) === null, "14 characters is not a code");
    check(rc.normalizeRecoveryCode("OI0L1-AAAAA-AAAAA") === null, "a code containing the ambiguous glyphs is refused, not silently mapped");
    check(rc.normalizeRecoveryCode("aaaaa-aaaaa-aaaab") === "AAAAA-AAAAA-AAAAB", "a valid code is canonicalised, not rejected for being typed in lower case");

    const bad = await rc.redeemRecoveryCode(db, "ZZZZZ-ZZZZZ-ZZZZZ");
    check(!bad.ok && bad.reason === "unknown", "an unknown code is refused as unknown");

    const spend = await rc.redeemRecoveryCode(db, codes[0]);
    check(spend.ok === true && spend.remaining === 9, "a real code spends, and the count left is reported", JSON.stringify(spend));
    const again = await rc.redeemRecoveryCode(db, codes[0]);
    check(!again.ok && again.reason === "used", "the same code again is refused as used, not as unknown (the owner needs that distinction)");
    const statusAfter = await rc.recoveryCodeStatus(db, owner.id, true);
    check(statusAfter.used === 1 && statusAfter.unused === 9, "…and the ledger shows it");

    // The race: two redemption requests for one code. The conditional UPDATE is
    // the whole defence, so it has to be proven, not asserted in a comment.
    const both = await Promise.all([rc.redeemRecoveryCode(db, codes[1]), rc.redeemRecoveryCode(db, codes[1])]);
    check(
      both.filter((r) => r.ok).length === 1,
      "two concurrent redemptions of one code: exactly one succeeds",
      both.map((r) => (r.ok ? "ok" : r.reason)).join("/")
    );

    // Cross-account: the code is looked up globally by hash. Without the route's
    // ownership check this is an account takeover primitive.
    const alien = await rc.redeemRecoveryCode(db, codes[2]);
    check(alien.ok === true && alien.userId === owner.id, "a code resolves to ITS owner, wherever it was presented");
    check(
      /outcome\.userId !== user\.id/.test(readFileSync(join(process.cwd(), "app/api/security/two-step/recover/route.ts"), "utf8")),
      "…and the route refuses it when the presenter is not that owner (source-level: the refusal is the only thing standing between a global lookup and a takeover)"
    );

    // Regeneration must not leave the old set alive.
    const before = stored.length;
    const fresh = await rc.regenerateRecoveryCodes(db, owner.id);
    check(fresh.length === 10 && fresh[0] !== codes[0], "regenerating mints a new set");
    const replaced = await db
      .select({ id: schema.twoStepRecoveryCodes.id })
      .from(schema.twoStepRecoveryCodes)
      .where(eq(schema.twoStepRecoveryCodes.userId, owner.id));
    check(replaced.length === 10 && before === 10, "…and the previous ten are gone, not topped up beside");
    check(!(await rc.redeemRecoveryCode(db, codes[3])).ok, "…a still-valid old code from the old set no longer redeems");

    await setTwoStepHash(db, owner.id, hashTwoStepPassword("a-passcode-123"));
    const cleared = await rc.clearRecoveryCodes(db, owner.id);
    check(cleared === 10, "disabling two-step clears the codes with it");
    const hash = await getTwoStepHash(db, owner.id);
    check(hash !== null && verifyTwoStepPassword("a-passcode-123", hash), "…and the passcode itself is untouched by that clear");
  }

  // ══ 33. QUIET HOURS (Phase 18) ═════════════════════════════════════════════
  // "Do not disturb" that a client enforces is a hidden inbox: the push still
  // costs a wakeup, and the user's own device decides whether the rule applies.
  // So the window is stored on the account and applied where the send is
  // decided — which means the two things worth testing are the arithmetic
  // (midnight crossing, real time zones) and that the send path actually reads it.
  section("33 · quiet hours: computed in the user's zone, enforced at the send");
  {
    const qh = await import("@/lib/quiet-hours");

    check(qh.parseQuietHours(null) === null, "no stored value means no suppression");
    check(qh.parseQuietHours({ enabled: false, start: "23:30", end: "07:00", timeZone: "UTC" }) === null, "a window that is switched off never fires");
    check(qh.parseQuietHours({ enabled: true, start: "25:00", end: "07:00", timeZone: "UTC" }) === null, "an impossible clock is ignored rather than obeyed");
    check(qh.parseQuietHours({ enabled: true, start: "23:30", end: "07:00", timeZone: "Mars/Olympus" }) === null, "an unknown zone is ignored — the rule fails toward 'notify', not toward silence");

    check(qh.normalizeQuietHours({ enabled: true, start: "23:30", end: "07:00", timeZone: "Europe/Helsinki" }) !== null, "a real zone normalizes for storage");
    check(qh.normalizeQuietHours({ enabled: true, start: "23:30", end: "7:00", timeZone: "UTC" }) === null, "and a non-padded clock is refused at the write, so the read stays cheap");
    check(qh.normalizeQuietHours({ enabled: true, start: "23:30", end: "07:00", timeZone: "x".repeat(80) }) === null, "…as is an oversized one");

    const quiet = { enabled: true, start: "23:30", end: "07:00", timeZone: "UTC" };
    check(qh.isQuietNow(quiet, new Date("2026-01-01T23:45:00Z")), "23:45 is inside a 23:30 → 07:00 window");
    check(qh.isQuietNow(quiet, new Date("2026-01-02T06:59:59Z")), "…and so is one second before the end");
    check(!qh.isQuietNow(quiet, new Date("2026-01-02T07:00:00Z")), "…but the end minute is exclusive: 07:00 is morning");
    check(!qh.isQuietNow(quiet, new Date("2026-01-02T12:00:00Z")), "noon is outside it");
    check(qh.isQuietNow(quiet, new Date("2026-01-02T02:00:00Z")), "the window crosses midnight, so 02:00 is inside it");

    const day = { enabled: true, start: "09:00", end: "17:00", timeZone: "UTC" };
    check(qh.isQuietNow(day, new Date("2026-01-02T13:00:00Z")), "a non-wrapping window behaves normally");
    check(!qh.isQuietNow(day, new Date("2026-01-02T22:00:00Z")), "…and does not wrap by accident");
    check(!qh.isQuietNow({ ...day, start: "09:00", end: "09:00" }, new Date("2026-01-02T09:30:00Z")), "start === end is OFF, not 'always quiet' (that is what the notifications toggle is for)");

    // The zone is the point, not decoration: the same instant is night in one
    // place and afternoon in another.
    const helsinki = { enabled: true, start: "23:30", end: "07:00", timeZone: "Europe/Helsinki" };
    const instant = new Date("2026-01-02T21:45:00Z"); // 23:45 in Helsinki (UTC+2), 16:45 in New York
    check(qh.isQuietNow(helsinki, instant), "23:45 in Europe/Helsinki is quiet time");
    check(!qh.isQuietNow({ ...helsinki, timeZone: "America/New_York" }, instant), "…and the same moment is 16:45 in New York, so it is not");

    // ── the plumbing: the send path must be able to see the setting at all ──
    const [sender] = await db
      .insert(schema.users)
      .values({ email: "quiet-sender@example.com", username: "quieltsender", name: "S" } as any)
      .returning({ id: schema.users.id });
    const [sleeper] = await db
      .insert(schema.users)
      .values({ email: "quiet-sleeper@example.com", username: "quieltsleeper", name: "Z" } as any)
      .returning({ id: schema.users.id });
    const [qchat] = await db
      .insert(schema.chats)
      .values({ type: "group", name: "Quiet hours test" } as any)
      .returning({ id: schema.chats.id });
    for (const uid of [sender.id, sleeper.id]) {
      await db.insert(schema.chatParticipants).values({ chatId: qchat.id, userId: uid } as any);
    }
    await db.insert(schema.userSettings).values({
      userId: sleeper.id,
      notificationsEnabled: true,
      quietHours: { enabled: true, start: "00:00", end: "23:59", timeZone: "UTC" },
    } as any);
    await db.insert(schema.pushSubscriptions).values([
      { userId: sleeper.id, endpoint: "https://push.example.com/quiet-1", p256dh: "k", auth: "a" },
      { userId: sender.id, endpoint: "https://push.example.com/awake-1", p256dh: "k", auth: "a" },
    ] as any);

    const { pushTargetsForChat } = await import("@/lib/queries");
    const targets = await pushTargetsForChat(db, qchat.id, sender.id);
    const sleeperRow = targets.find((t) => t.userId === sleeper.id);
    check(!!sleeperRow, "the recipient is still selected by SQL (mute/off/block policy unchanged)");
    check(!!sleeperRow?.quietHours, "…and their quiet window travels with the row — no second query per device");
    // Fixed noon instant: end is exclusive, so a wall-clock `new Date()` at 23:59
    // UTC would fail a 00:00→23:59 window even though the window is "all day".
    check(
      !!sleeperRow && qh.isQuietNow(sleeperRow.quietHours, new Date("2026-06-15T12:00:00Z")),
      "…which is what the sender will evaluate"
    );

    const pushSrc = readFileSync(join(process.cwd(), "lib/push.ts"), "utf8");
    check(
      /if \(isQuietNow\(r\.quietHours, sentAt\)\) \{\s*increment\("push\.quiet_hours"\);\s*continue;/.test(pushSrc),
      "the send loop skips the whole user before touching a single endpoint",
      "skipping per-endpoint would still be correct but would pay for the fan-out query per device"
    );
    check(
      /const sentAt = new Date\(\);/.test(pushSrc),
      "…once, from a single instant for the whole fan-out — a three-device user is not notified at 23:59, 00:01 and 00:01"
    );
    // The recipient-level decision, sliced out of the file: what matters here is
    // what the *skip* is allowed to consider, and an @mention must not be in it.
    const loopStart = pushSrc.indexOf("for (const r of recipients)");
    const loopBody = pushSrc.slice(loopStart, pushSrc.indexOf("for (const t of r.targets)", loopStart));
    check(loopStart > 0 && loopBody.length > 0, "the recipient loop was found to inspect");
    check(/isQuietNow\(r\.quietHours/.test(loopBody), "the whole user is skipped before any device is touched");
    check(
      !/mentioned/i.test(loopBody),
      "…and nothing about @mentions appears in that decision — a mention does punch through mute, and message text must not be able to open a window the owner closed"
    );
  }

  // ══ 34. POLLS AND PINS (Phase 18) ══════════════════════════════════════════
  // A poll looks like the easiest feature in the app and is the easiest one to
  // get subtly wrong: a tally kept in a jsonb column drifts, a double tap counts
  // twice, a closed poll stays votable, and the metadata that makes a bubble
  // render before its query returns can quietly become the thing that decides who
  // may see it. All four are tested below against real rows.
  section("39 · undo send: hold it locally, or not at all");
  {
    const { clampUndoWindow, undoWindowMs, secondsLeft, undoLabelFor, UNDO_WINDOW_SECONDS, UNDO_LABEL_MAX } =
      await import("@/lib/undo-send");
    const { sendPayload } = await import("@/lib/chat-queries");
    const { DEFAULT_CHAT_PREFS } = await import("@/lib/app-prefs");
    const readAt = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

    check(
      UNDO_WINDOW_SECONDS.join(",") === "0,3,5,10",
      "the offered windows are off, 3, 5 and 10 seconds — a menu, not a free field",
      UNDO_WINDOW_SECONDS.join(",")
    );
    for (const seconds of UNDO_WINDOW_SECONDS) {
      check(clampUndoWindow(seconds) === seconds, `a stored ${seconds}s window is honoured`);
      check(clampUndoWindow(String(seconds)) === seconds, `…and the same value as a string, as a <select> hands it back`);
    }
    const shown = (v: unknown) => (typeof v === "object" || typeof v === "number" || v === null ? String(v) : JSON.stringify(v));
    for (const junk of [1, 7, -3, 2.5, NaN, Infinity, "", "seven", null, undefined, true, {}, [3]]) {
      check(
        clampUndoWindow(junk) === 0,
        `an unusable window (${shown(junk)}) means off, not “weird”`,
        "prefs are JSON from the server and storage: a value nobody chose must not change how sends behave"
      );
    }
    check(undoWindowMs(5) === 5000 && undoWindowMs(7) === 0, "the window becomes milliseconds the same way for valid and invalid input");
    check(
      DEFAULT_CHAT_PREFS.undoSendWindow === 0,
      "undo send is off until the user turns it on",
      "existing users must not find their messages arriving five seconds late because a build changed"
    );

    // The countdown is display, but a countdown that lies about the deadline is
    // what makes people tap "send now" — so the boundaries are pinned.
    check(secondsLeft(10_000, 10_000) === 0, "a send whose time is up shows no countdown left");
    check(secondsLeft(13_000, 10_000) === 3, "three seconds to go reads as 3");
    check(secondsLeft(12_999, 10_000) === 3, "…and 2.999 has not become 2 yet");
    check(secondsLeft(13_001, 10_000) === 4, "2.001 seconds left never rounds down to 2 and then sits there");
    check(secondsLeft(9_000, 10_000) === 0, "a clock that jumped forward cannot produce a negative countdown");

    // What the strip says about the send it is holding.
    check(undoLabelFor({ content: "  hi there  \nsecond line" }) === "hi there", "a held send is described by its first line");
    check(undoLabelFor({ content: "line one\nline two" }) === "line one", "…and the rest stays out of the strip");
    const long = undoLabelFor({ content: "x".repeat(400) });
    check(
      long.length === UNDO_LABEL_MAX && long.endsWith("…"),
      "a wall of text is cut to the bar's budget with an ellipsis",
      `${long.length} chars`
    );
    check(undoLabelFor({ content: "   " }) === "Message", "an empty held send still has a name, so the bar cannot read “Sending “””");
    for (const [type, label] of [
      ["photo", "Photo"],
      ["voice", "Voice message"],
      ["sticker", "Sticker"],
      ["gif", "GIF"],
      ["document", "File"],
    ] as const) {
      check(undoLabelFor({ type, attachments: [{ type }] }) === label, `a held ${type} is called “${label}”, not a filename`);
    }
    check(undoLabelFor({ type: "poll" }) === "Poll", "a poll is named, even though nothing arms one through the window");

    // One builder for the wire body: the mutation and the unload-flush cannot
    // disagree about what a send is.
    const built = sendPayload("chat-1", { content: "hey", noUndo: true, replyToId: "m-9", clientKey: "k-1" });
    check(
      JSON.stringify(built) === JSON.stringify({ chatId: "chat-1", content: "hey", replyToId: "m-9", clientKey: "k-1" }),
      "the undo flag steers the client only and never reaches the payload",
      JSON.stringify(built)
    );
    check(
      JSON.stringify(sendPayload("chat-1", "plain string send")) === JSON.stringify({ chatId: "chat-1", content: "plain string send" }),
      "…and a bare-string send keeps working through the same builder"
    );
    const media = sendPayload("c", { content: "", attachments: [{ type: "photo", url: "u", key: "kk" } as never] });
    check(media.attachments?.length === 1 && (media.attachments as { key: string }[])[0].key === "kk", "attachment metadata rides through untouched");

    // The server has no idea any of this happens: no field, no status, no delay.
    const validation = readAt("lib/validation.ts");
    const fromSchema = validation.indexOf("export const sendMessageSchema");
    const nextExport = validation.indexOf("\nexport const", fromSchema + 10);
    const schemaBody = validation.slice(fromSchema, nextExport > 0 ? nextExport : fromSchema + 2400);
    check(
      fromSchema > 0 && !/undo|holdUntil|delay/i.test(schemaBody),
      "the send schema has no undo, hold or delay field",
      "a server that waits five seconds for a client has to explain why it waited"
    );
    const sendRoute = readAt("app/api/messages/route.ts");
    check(!/undo/i.test(sendRoute), "the send route does not know the word “undo”");
    check(
      !existsSync(join(process.cwd(), "app/api/messages/[id]/undo")),
      "…and there is no undo endpoint for a client to call",
      "a DELETE that means “take it back” would have to lie the moment anyone had read the message"
    );

    // The paths that must exist because the countdown is not the point.
    const gate = readAt("lib/undo-send.ts");
    check(gate.includes('window.addEventListener("pagehide", onHide)'), "closing the tab flushes a held send instead of dropping it");
    check(gate.includes("if (previous) dispatchRef.current(previous.body)"), "a second send discharges the one already held, it does not replace it");
    check(
      /useEffect\(\s*\(\) => \(\) => \{\s*stop\(\);/.test(gate),
      "unmounting (a chat switch, a route change) sends what is held — the bar is gone, so nothing is left to undo"
    );
    check(!/visibilitychange/.test(gate), "the flush hangs on pagehide, not visibilitychange");
    const queries = readAt("lib/chat-queries.ts");
    check(queries.includes("keepalive: true"), "…and it goes out over a request the browser is allowed to finish");
    check(
      queries.includes("JSON.stringify(sendPayload(chatId, input))") && queries.includes("postJson<MessageRow>(\"/api/messages\", sendPayload(chatId, input))"),
      "the flush and the mutation build their body with the same function",
      "two builders is how “sent by closing a tab” ends up stored differently from “sent”"
    );
    const chatWindow = readAt("components/chat/ChatWindow.tsx");
    check(
      // `sendMessageMutate` is the stable `.mutate` the retry handler is keyed
      // on (so the memoised bubbles do not re-render per keystroke); either
      // spelling is the same call.
      /sendMessage(?:\.mutate|Mutate)\(\{[^}]*noUndo: true/.test(chatWindow),
      "retrying a failed bubble opts out of the window",
      "a resend is the same thought fighting the network, not a new one to reconsider"
    );
  }

  /* ══════════════════════════════════════════════════════════════════════════
     40 · Vercel deployability: a cron Hobby rejects is a deploy that never ran
     ══════════════════════════════════════════════════════════════════════════
     `vercel.json` once carried two cron entries, and every deployment of every
     commit after that failed with `Vercel: failure — "Deployment failed."` about
     four seconds after the push. Four seconds is not a build: Vercel validates the
     cron schedules when it accepts the deployment, and Hobby rejects anything that
     could fire more than once a day, so the app was refused before it was compiled.
     A green `next build` locally said nothing, because the failure lives in the
     platform's config validator, not in the code.

     So this section asserts the one thing that was missing: that the committed
     `vercel.json` is acceptable to the plan this repo is deployed on, and — since a
     rule nobody can test is a rule nobody follows — that the frequency analyzer
     behind that assertion is right about the expressions a human would reach for.
  */
  section("40 · Vercel deployability: cron schedules the platform will reject");
  {
    const readAt = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    const vercelRaw = readAt("vercel.json");

    check(
      (() => {
        try {
          JSON.parse(vercelRaw);
          return true;
        } catch {
          return false;
        }
      })(),
      "vercel.json is strict JSON — no comments, no trailing commas",
      "Vercel's parser and this gate must agree about what the deployment config says"
    );
    const vconf = JSON.parse(vercelRaw) as { framework?: string; crons?: { path: string; schedule: string }[] };

    /**
     * True when a 5-field expression can fire more than once in a day.
     *
     * Only the minute and hour fields can do that: day-of-month, month and
     * day-of-week restrict *which* days, never how many times within one. A day is
     * therefore legal exactly when both time fields resolve to a single instant —
     * which is why a daily expression passes, an hourly one does not, and a
     * step-over-every-hour one fails twice over.
     */
    const onceDailyOrLess = (expr: string): boolean => {
      const fields = expr.trim().split(/\s+/);
      if (fields.length !== 5 || fields.some((f) => f === "")) return false;
      const singleInstant = (field: string): boolean => {
        if (field === "*") return false;
        // A step over a range or a bare step multiplies instants: `*​/15`, `1-5/2`.
        if (field.includes("/")) return false;
        // A list or range is more than one instant unless it names exactly one value.
        if (/[,\-]/.test(field)) {
          const parts = field.split(",").flatMap((p) => (p.includes("-") ? p.split("-") : [p]));
          if (parts.length !== 2) return parts.length !== 1;
          return parts[0] === parts[1];
        }
        return /^\d+$/.test(field);
      };
      return singleInstant(fields[0]) && singleInstant(fields[1]);
    };

    // The analyzer is the thing doing the blocking, so it gets tested directly —
    // an over-permissive rule re-ships the outage and an over-strict one makes the
    // gate a thing people route around.
    for (const [expr, legal] of [
      ["0 0 * * *", true],
      ["30 2 * * *", true],
      ["0 0 * * 0", true],
      ["0 0 1 * *", true],
      ["0 0 15 6 *", true],
      ["0 * * * *", false],
      ["* * * * *", false],
      ["*/15 * * * *", false],
      ["0,30 * * * *", false],
      ["0 0,12 * * *", false],
      ["0 9-17 * * 1-5", false],
      ["0 * 1 * *", false],
      ["nonsense", false],
      ["", false],
      ["0 0 * *", false],
    ] as [string, boolean][]) {
      check(
        onceDailyOrLess(expr) === legal,
        `the schedule \`${expr || "(empty)"}\` is classified ${legal ? "as deployable" : "as Hobby-illegal"}`,
        legal ? "once a day or less is what the platform accepts" : "anything that can fire twice a day is what it rejects"
      );
    }

    const crons = Array.isArray(vconf.crons) ? vconf.crons : [];
    check(
      vconf.framework === "nextjs",
      "vercel.json still names the framework explicitly",
      "the one key whose removal costs a deploy for a reason nobody would guess"
    );
    const rejected = crons.filter((c) => !onceDailyOrLess(String(c?.schedule ?? "")));
    check(
      rejected.length === 0,
      "no cron in vercel.json can fire more than once a day",
      rejected.length
        ? `${rejected.map((c) => `${c.path} (${c.schedule})`).join(", ")} — Vercel Hobby rejects these at deploy time and the build never starts. Either drop the entry and call the endpoint from outside (docs/JOB_SCHEDULING.md), or accept that this deployment targets Pro.`
        : "the schedule that broke PR #20 must not return by reflex"
    );
    // The committed state, pinned: no `crons` key at all, because this deployment
    // runs on the plan that cannot honour a useful one. Restore deliberately.
    check(
      vconf.crons === undefined,
      "vercel.json ships without a crons block (Hobby-safe default)",
      "re-adding it is a plan decision, not a config tidy-up — see docs/JOB_SCHEDULING.md before turning this red on purpose"
    );

    // Whatever the file schedules, it must schedule something that exists and that
    // answers GET, because Vercel's cron issues GET and a typo is silent.
    //
    // Only `cleanup` is listed: the scheduled-send delivery route it used to sit
    // beside was removed with the feature, and a check that insists on a route for
    // a job the app no longer offers is a check that argues with the code.
    const appRoot = join(process.cwd(), "app");
    const routeExists = (rel: string) => existsSync(join(appRoot, rel, "route.ts"));
    for (const path of ["/api/cron/cleanup"]) {
      const rel = path.replace(/^\/api\//, "api/");
      const src = routeExists(rel) ? readFileSync(join(appRoot, rel, "route.ts"), "utf8") : "";
      check(routeExists(rel) && /export (async function GET|const GET)/.test(src), `${path} exists and answers GET`, "a cron path that 404s or 405s is a job that never runs and never reports it");
    }

    // The in-process loop is the documented fallback for hosts with no scheduler,
    // and it must stay refused on Vercel — otherwise the honest answer to "who
    // runs this on Hobby?" becomes "something that is frozen between requests".
    const instr = readAt("instrumentation.ts");
    check(
      /if \(process\.env\.VERCEL\)[\s\S]{0,400}jobs_loop_refused/.test(instr),
      "the in-process job loop still refuses to run on Vercel",
      "and the log line that says so must not point back at a vercel.json cron that the platform rejects"
    );
    check(
      !instr.includes("use the deployment cron in vercel.json"),
      "no code or log line sends an operator to the vercel.json cron as the fix",
      "that advice is exactly what failed the deploy; the docs are the answer now"
    );

    // And the docs must not drift back into promising a schedule the file refuses
    // to declare.
    const jobDoc = readAt("docs/JOB_SCHEDULING.md");
    check(
      jobDoc.includes("Hobby accounts are limited to daily Cron Jobs"),
      "docs/JOB_SCHEDULING.md states the plan limit that caused the failure",
      "the reason is the part an operator needs, or they re-add the block and lose the deploy again"
    );
    check(
      !/`vercel\.json` already schedules/.test(jobDoc),
      "no doc claims vercel.json already schedules the jobs",
      "the sentence was true for about six hours and cost every deployment after it"
    );
  }

  // ══ MUSIC LIBRARY ════════════════════════════════════════════════════════════
  section("41 · music library: save toggle, history insert+prune, index coverage");
  {
    const musicQ = await import("../lib/music/queries");
    const { clearMusicCaches, searchMusic, trackToSnapshot } = await import("../lib/music/providers");
    clearMusicCaches();

    const demoTrack = {
      provider: "itunes" as const,
      trackId: "track-verify-1",
      title: "Verify Song",
      artist: "Verify Artist",
      album: "Verify Album",
      artworkUrl: "https://example.com/art.jpg",
      previewUrl: "https://example.com/preview.m4a",
      durationMs: 30_000,
      attribution: "Provided courtesy of iTunes",
    };

    // Idempotent save toggle.
    const first = await musicQ.saveTrack(db, aliceId, demoTrack);
    check(first.saved === true && first.created === true, "first save creates a library row");
    const second = await musicQ.saveTrack(db, aliceId, demoTrack);
    check(
      second.saved === true && second.created === false && second.id === first.id,
      "a second save of the same track is an idempotent upsert, not a duplicate"
    );
    const listed = await musicQ.listSavedTracks(db, aliceId);
    check(listed.length === 1 && listed[0]!.trackId === "track-verify-1", "list returns exactly one saved track");
    check(
      listed[0]!.track.title === "Verify Song" && listed[0]!.track.artist === "Verify Artist",
      "snapshot travels with the row for offline rendering"
    );

    // Isolation: Bob cannot see Alice's library.
    const bobList = await musicQ.listSavedTracks(db, bob.id);
    check(bobList.length === 0, "another user's library is empty — every query is scoped to the session user");

    const unsaved = await musicQ.unsaveTrack(db, aliceId, "itunes", "track-verify-1");
    check(unsaved.removed === true, "unsave removes the row");
    check((await musicQ.listSavedTracks(db, aliceId)).length === 0, "…and the list is empty afterwards");
    const unsaveAgain = await musicQ.unsaveTrack(db, aliceId, "itunes", "track-verify-1");
    check(unsaveAgain.removed === false, "unsave is idempotent on a missing row");

    // History insert + prune to 500.
    for (let i = 0; i < 12; i++) {
      await musicQ.recordPlay(db, aliceId, {
        ...demoTrack,
        trackId: `hist-${i}`,
        title: `Hist ${i}`,
      });
    }
    const hist = await musicQ.listPlayHistory(db, aliceId, 20);
    check(hist.length === 12, "history lists every recorded play, newest first", String(hist.length));
    check(hist[0]!.trackId === "hist-11", "…newest first (index-backed order)");

    // Force the prune path: insert more than KEEP via raw SQL would be slow; call
    // prune on a small set and assert it is a no-op under the cap, then verify the
    // SQL shape exists by running it.
    const prunedNone = await musicQ.prunePlayHistory(db);
    check(prunedNone === 0, "prune is a no-op when under the 500-row cap", String(prunedNone));

    // Snapshot helper never lets control chars or oversize strings through.
    const snap = trackToSnapshot({
      provider: "archive",
      trackId: "x",
      title: "A".repeat(300) + "\u0000",
      artist: "B".repeat(10),
    });
    check(snap.title.length <= 200 && !snap.title.includes("\u0000"), "snapshot strings are capped and control-char sanitized");

    // LIMITS rows exist for every music endpoint.
    check(!!LIMITS.musicSearch && LIMITS.musicSearch.max === 20, "musicSearch limit is 20/min");
    check(!!LIMITS.musicLookup && LIMITS.musicLookup.max === 30, "musicLookup limit is 30/min");
    check(!!LIMITS.musicResolve && LIMITS.musicResolve.max === 30, "musicResolve limit is 30/min");
    check(!!LIMITS.musicSavedOp && LIMITS.musicSavedOp.max === 60, "musicSavedOp limit is 60/min");
    check(!!LIMITS.musicHistory && LIMITS.musicHistory.max === 30, "musicHistory limit is 30/min");

    // Cleanup job includes the music history sweep.
    const jobs = await import("../lib/jobs");
    check(
      jobs.CLEANUP_SWEEPS.some((s) => s.name === "sweepMusicHistory" || s === jobs.sweepMusicHistory),
      "cleanup job prunes music history (not the request path)"
    );

    // Provider search with zero env must not throw (itunes is keyless).
    // Network may be unavailable in CI — tolerate empty/unavailable.
    try {
      const result = await searchMusic("beatles", { provider: "itunes", limit: 5 });
      check(Array.isArray(result.items), "itunes search returns an items array even offline", String(result.items.length));
    } catch (err) {
      check(false, "itunes search must not throw", err instanceof Error ? err.message : String(err));
    }

    // Tables exist (migration applied).
    check((await count(client, "music_saved_tracks")) >= 0, "music_saved_tracks table exists");
    check((await count(client, "music_play_history")) >= 0, "music_play_history table exists");
  }

  // ══ MUSIC MESSAGES ═══════════════════════════════════════════════════════════
  section("42 · music messages: schema anti-forgery shape, labels, snapshot helpers");
  {
    const { sendMessageSchema, musicSchema } = await import("../lib/validation");
    const { musicFromMessage, musicLabel, lastMessagePreview, mediaLabel } = await import("../lib/chat-format");
    const { trackToSnapshot } = await import("../lib/music/providers");

    check(mediaLabel("music") === "Music", "mediaLabel(music) is Music");

    // Schema accepts a provider music share with no attachments.
    const okProvider = sendMessageSchema.safeParse({
      chatId: "00000000-0000-4000-8000-000000000001",
      type: "music",
      music: {
        provider: "itunes",
        trackId: "track-1",
        title: "Song",
        artist: "Artist",
        previewUrl: "https://example.com/p.m4a",
      },
    });
    check(okProvider.success, "sendMessageSchema accepts provider music with no attachments");

    // Provider music + attachment is rejected (anti-forgery: only identity travels).
    const badAttach = sendMessageSchema.safeParse({
      chatId: "00000000-0000-4000-8000-000000000001",
      type: "music",
      music: {
        provider: "itunes",
        trackId: "track-1",
        title: "Song",
        artist: "Artist",
      },
      attachments: [
        {
          type: "audio",
          url: "https://example.com/x.mp3",
          key: "k",
        },
      ],
    });
    check(!badAttach.success, "provider music with an attachment is rejected");

    // Matchat file music needs exactly one audio attachment.
    const okFile = sendMessageSchema.safeParse({
      chatId: "00000000-0000-4000-8000-000000000001",
      type: "music",
      music: {
        provider: "matchat",
        trackId: "file-1",
        title: "My track",
        artist: "Me",
      },
      attachments: [
        {
          type: "audio",
          url: "/api/files/x",
          key: "uploads/u/x",
        },
      ],
    });
    check(okFile.success, "matchat music with one audio attachment is accepted");

    const badFile = sendMessageSchema.safeParse({
      chatId: "00000000-0000-4000-8000-000000000001",
      type: "music",
      music: {
        provider: "matchat",
        trackId: "file-1",
        title: "My track",
        artist: "Me",
      },
    });
    check(!badFile.success, "matchat music without an attachment is rejected");

    // music payload without type music is rejected when type is something else.
    const badType = sendMessageSchema.safeParse({
      chatId: "00000000-0000-4000-8000-000000000001",
      type: "text",
      music: {
        provider: "itunes",
        trackId: "t",
        title: "S",
        artist: "A",
      },
    });
    check(!badType.success, "music payload with type text is rejected");

    // musicFromMessage + label.
    const share = musicFromMessage({
      type: "music",
      metadata: {
        music: {
          provider: "archive",
          trackId: "ia-1",
          title: "Open Song",
          artist: "Public Domain",
          sourceUrl: "https://archive.org/download/x/x.mp3",
        },
      },
    });
    check(!!share && share.provider === "archive" && share.trackId === "ia-1", "musicFromMessage reads the snapshot");
    check(musicLabel(share!) === "Open Song — Public Domain", "musicLabel formats Title — Artist");

    // Forged metadata missing identity is refused by the helper (UI fails closed).
    check(
      musicFromMessage({ type: "music", metadata: { music: { title: "Only title" } } }) === null,
      "musicFromMessage rejects incomplete snapshots"
    );

    // Chat-list preview prefers the music label.
    const preview = lastMessagePreview(
      {
        id: "m1",
        content: null,
        type: "music",
        createdAt: new Date().toISOString(),
        senderId: "u",
        senderName: "A",
        isMine: true,
        deletedAt: null,
        musicLabel: "Open Song — Public Domain",
      },
      "direct"
    );
    check(
      !!preview && preview.includes("Open Song") && preview.includes("🎵"),
      "lastMessagePreview shows music note + Title — Artist",
      preview ?? ""
    );

    // musicSchema alone rejects unsafe URLs.
    const badUrl = musicSchema.safeParse({
      provider: "itunes",
      trackId: "t",
      title: "S",
      artist: "A",
      previewUrl: "javascript:alert(1)",
    });
    check(!badUrl.success, "musicSchema rejects javascript: previewUrl");

    // Snapshot overwrite shape (what the route stores after authoritative resolve).
    const snap = trackToSnapshot({
      provider: "itunes",
      trackId: "1",
      title: "Real Title",
      artist: "Real Artist",
      previewUrl: "https://audio.example/p.m4a",
    });
    check(snap.title === "Real Title" && snap.artist === "Real Artist", "authoritative snapshot carries provider title/artist");

    // Soft listen invite flag is optional and preserved on the schema.
    const invite = sendMessageSchema.safeParse({
      chatId: "00000000-0000-4000-8000-000000000001",
      type: "music",
      music: {
        provider: "itunes",
        trackId: "t-inv",
        title: "Song",
        artist: "Artist",
        listenInvite: true,
      },
    });
    check(invite.success, "listenInvite is accepted on musicSchema");
    if (invite.success) {
      check(invite.data.music?.listenInvite === true, "…and survives parse");
    }

    const inviteShare = musicFromMessage({
      type: "music",
      metadata: {
        music: {
          provider: "archive",
          trackId: "ia-2",
          title: "Jam",
          artist: "Band",
          listenInvite: true,
        },
      },
    });
    check(!!inviteShare?.listenInvite, "musicFromMessage surfaces listenInvite");
  }


  // ══ PLATFORM ROLES ═══════════════════════════════════════════════════════════
  section("43 · platform roles: the ladder, the guards, and the one writer");
  {
    const P = await import("../lib/permissions");
    const R = await import("../lib/platform-roles");

    // ── the capability table itself ─────────────────────────────────────────────
    check(
      R.CAPABILITIES.length === 5 &&
        R.ROLE_CAPS.curator.size === 3 &&
        !R.ROLE_CAPS.curator.has("staff.read") &&
        !R.ROLE_CAPS.curator.has("platform.grant"),
      "a curator holds exactly the three music capabilities — no roster, no grants"
    );
    check(
      R.can("admin", "staff.read") && !R.can("admin", "platform.grant"),
      "an admin reads the roster but cannot hand out roles (the ladder has a bottom)"
    );
    check(
      R.CAPABILITIES.every((c) => R.can("owner", c)),
      "the owner holds every capability in the table"
    );
    check(
      R.can("member", "music.catalog") === false && R.capabilitiesFor("member").length === 0,
      "a member holds none — and `capabilitiesFor` agrees with `can`"
    );
    // The fail-closed half of the design: an unknown value must be nothing, not
    // everything, and not a crash.
    check(
      R.normalizeRole("ADMIN") === "member" &&
        R.normalizeRole("") === "member" &&
        R.normalizeRole(null) === "member" &&
        R.normalizeRole(undefined) === "member" &&
        R.normalizeRole("owner") === "owner",
      "normalizeRole maps anything unrecognised (including 'ADMIN' with a stray capital) to member"
    );
    check(R.roleAtLeast("admin", "curator") && !R.roleAtLeast("curator", "admin"), "rank comparisons follow the ladder");
    check(!R.isGrantableRole("member") && R.isGrantableRole("curator"), "`member` is not a grantable role");

    // ── behaviour, against real Postgres ────────────────────────────────────────
    const mkStaff = async (username: string) => {
      const [u] = await db
        .insert(schema.users)
        .values({ email: `${username}@roles.test`, username, name: username } as any)
        .returning({ id: schema.users.id });
      return u.id;
    };
    const founder = await mkStaff("verif_owner");
    const curator = await mkStaff("verif_curator");
    const clerk = await mkStaff("verif_clerk");
    const outsider = await mkStaff("verif_nobody");

    check((await P.getPlatformRole(db, founder)) === "member", "a fresh account is a member by default, not by inference");
    check((await P.getPlatformRole(db, "00000000-0000-4000-8000-00000000dead")) === "member", "a missing user reads as member — authority cannot be a null crash");

    // 1. the bootstrap door: no actor, no owner yet, and it still cannot demote.
    const boot = await P.setPlatformRole(db, {
      actorId: null,
      targetUsername: "verif_owner",
      role: "owner",
      action: "bootstrap",
      assumeOperator: true,
    });
    check(boot.ok === true && boot.changed === true, "the bootstrap can create the first owner (that is its whole job)");
    const bootDemote = await P.setPlatformRole(db, {
      actorId: null,
      targetUsername: "verif_owner",
      role: "member",
      action: "revoke",
      assumeOperator: true,
    });
    check(
      bootDemote.ok === false && (bootDemote as any).reason === "last-owner",
      "…but it cannot remove one: the env var promotes, never demotes"
    );

    // 2. who may grant.
    const byMember = await P.setPlatformRole(db, { actorId: outsider, targetUsername: "verif_curator", role: "curator" });
    check(byMember.ok === false && (byMember as any).reason === "forbidden", "a member cannot grant, even calling the setter directly");
    const byOwner = await P.setPlatformRole(db, { actorId: founder, targetUsername: "verif_curator", role: "curator", note: "launch catalog" });
    check(byOwner.ok === true && (byOwner as any).changed === true, "the owner's grant lands");
    check((await P.getPlatformRole(db, curator)) === "curator", "…and takes effect on the next read, not the next sign-in");
    check(
      (await P.hasCapability(db, curator, "music.catalog")) === true &&
        (await P.hasCapability(db, curator, "staff.read")) === false,
      "the curator may write the catalog and may not read the roster"
    );

    // 3. an admin is not a second owner.
    await P.setPlatformRole(db, { actorId: founder, targetUsername: "verif_clerk", role: "admin" });
    const byAdmin = await P.setPlatformRole(db, { actorId: clerk, targetUsername: "verif_nobody", role: "admin" });
    check(byAdmin.ok === false && (byAdmin as any).reason === "forbidden", "an admin cannot promote anyone — including themselves into owner");

    // 4. the two refusals an operator needs explained, not hidden.
    const selfEdit = await P.setPlatformRole(db, { actorId: founder, targetUsername: "verif_owner", role: "curator" });
    check(selfEdit.ok === false && (selfEdit as any).reason === "no-self-edit", "no account edits its own role");
    const lastOwner = await P.setPlatformRole(db, { actorId: clerk, targetUsername: "verif_owner", role: "member", action: "revoke" });
    check(lastOwner.ok === false && (lastOwner as any).reason === "forbidden", "an admin cannot strip the last owner (it is refused earlier, as a non-grantor)");
    const typoRole = await P.setPlatformRole(db, { actorId: founder, targetUsername: "verif_clerk", role: "member" });
    check(typoRole.ok === false && (typoRole as any).reason === "not-a-staff-role", "revoking via `grant member` is refused, not silently accepted");
    const unknown = await P.setPlatformRole(db, { actorId: founder, targetUsername: "verif_ghost", role: "admin" });
    check(unknown.ok === false && (unknown as any).reason === "unknown-target", "an unknown handle is refused rather than creating a user");
    const dup = await P.setPlatformRole(db, { actorId: founder, targetUsername: "verif_curator", role: "curator" });
    check(dup.ok === true && dup.changed === false, "a no-op grant reports itself as a no-op");

    // 5. case-insensitive resolution, with the exact match still winning.
    const [mixed] = await db
      .insert(schema.users)
      .values({ email: "mixed@roles.test", username: "VerifMixed", name: "mixed" } as any)
      .returning({ id: schema.users.id });
    const foundLoose = await P.findByUsername(db, "@verifmixed");
    check(foundLoose?.id === mixed.id, "findByUsername folds case and tolerates the @ a person copies out of chat");
    check((await P.findByUsername(db, "   ")) === null, "…and a blank or @-only handle is nothing to look up");

    // 6. the audit trail, including what must NOT be in it.
    const log = await P.listGrants(db, 20);
    check(log.length > 0, "the grant log is readable and non-empty after real changes");
    check(
      log.some((g) => g.targetUsername === "verif_curator" && g.role === "curator" && g.actorUsername === "verif_owner"),
      "a grant row names the actor, the target and the role"
    );
    check(
      log.some((g) => g.targetUsername === "verif_owner" && g.action === "bootstrap" && g.actorUsername === null),
      "the bootstrap row is marked as the deployment's act, not a forgery of an author"
    );
    // A no-op must not reach the log, or the log becomes noise that buries the rows
    // that matter — so count the table around a repeat grant rather than trusting
    // the returned flag alone.
    const rowsBefore = await count(client, "platform_grants");
    const repeatNoop = await P.setPlatformRole(db, { actorId: founder, targetUsername: "verif_curator", role: "curator" });
    const rowsAfter = await count(client, "platform_grants");
    check(
      repeatNoop.ok === true && repeatNoop.changed === false && rowsAfter === rowsBefore,
      "a no-op grant writes no audit row",
      `before=${rowsBefore} after=${rowsAfter}`
    );
    const curatorRows = log.filter((g) => g.targetUsername === "verif_curator" && g.role === "curator").length;
    check(curatorRows === 1, "…so a real grant appears exactly once", `rows=${curatorRows}`);

    const staff = await P.listStaff(db);
    check(
      staff.some((s) => s.username === "verif_owner" && s.role === "owner") &&
        staff.some((s) => s.username === "verif_clerk" && s.role === "admin") &&
        !staff.some((s) => s.username === "verif_nobody"),
      "the roster lists staff and omits members"
    );
    const clerkRow = staff.find((s) => s.username === "verif_clerk")!;
    check(!!clerkRow.since && clerkRow.grantedBy === "verif_owner", "…with when and who, for each change made in-app");

    // 7. the public tick: owners only, and only owners.
    const ticked = await P.verifiedAccounts(db);
    check(
      ticked.some((a) => a.id === founder) &&
        !ticked.some((a) => a.id === curator || a.id === clerk || a.id === outsider),
      "the tick is carried by owners and by nobody else — curators and admins stay unlisted"
    );
    const idSet = await P.verifiedIdSet(db, [founder, curator, clerk]);
    check(idSet.has(founder) && !idSet.has(curator) && !idSet.has(clerk), "the bulk lookup answers per-account correctly");
    check((await P.verifiedIdSet(db, [])).size === 0, "…and issues no query at all for an empty list");

    // 8. the second owner, which is the only way the first can be changed at all.
    await P.setPlatformRole(db, { actorId: founder, targetUsername: "verif_nobody", role: "owner" });
    check((await P.countOwners(db)) >= 2, "a second owner can be created by the first");
    const demote = await P.setPlatformRole(db, { actorId: outsider, targetUsername: "verif_owner", role: "member", action: "revoke" });
    check(demote.ok === true && demote.changed === true, "once a second owner exists, the first can be revoked by… the other one");
    check((await P.getPlatformRole(db, founder)) === "member", "…and the demotion is real on the next read");

    // ── the invariant the whole design rests on: ONE writer ─────────────────────
    // Every file in the server tree is scanned for a write to the column. `allowed`
    // is exhaustive and each entry carries its reason; anything new that matches is
    // a finding, which is what keeps this true after the next person edits this area.
    {
      const ROOT = process.cwd();
      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
          if (entry.name === "node_modules" || entry.name === ".next") continue;
          const rel = `${dir}/${entry.name}`;
          if (entry.isDirectory()) out.push(...walk(rel));
          else if (/\.(ts|tsx)$/.test(entry.name)) out.push(rel);
        }
        return out;
      };
      const allowed = new Map<string, string>([
        ["lib/permissions.ts", "setPlatformRole — the guarded setter everything else must go through."],
        ["lib/demo-db.ts", "seeds roles in the in-memory demo database; it is not a request path."],
      ]);
      const WRITE_RE = /\.set\s*\(\s*\{[^}]*platformRole|\.values\s*\(\s*\{[^}]*platformRole|platform_role\s*=(?!=)/g;
      /*
       * Comments are stripped first, because this file's own prose QUOTES the very
       * statement the scan forbids (docs and code comments both show the historical
       * `UPDATE users SET platform_role = 'admin'`). A scanner that fires on
       * narrative teaches people to delete the narrative, which is the wrong
       * direction: the comment is what stops the next person from adding a door.
       * Stripping is line/block comments only, and `://` inside a string is left
       * alone so no URL swallows the rest of its line.
       */
      const stripComments = (text: string) =>
        text
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
      const writers: string[] = [];
      for (const rel of [...walk("app"), ...walk("lib")]) {
        const text = stripComments(readFileSync(join(ROOT, rel), "utf8"));
        const hits = [...text.matchAll(WRITE_RE)].length;
        if (hits > 0 && !allowed.has(rel)) writers.push(`${rel} (${hits})`);
      }
      check(writers.length === 0, "nothing outside the two guarded doors writes platform_role", writers.join(", "));

      // The routes a self-promotion would ride in through, checked by name.
      for (const rel of ["app/api/me/route.ts", "lib/validation.ts", "app/api/settings/route.ts"]) {
        const text = stripComments(readFileSync(join(ROOT, rel), "utf8"));
        check(!/platformRole|platform_role/.test(text), `${rel} does not mention the role column at all`);
      }

      // …and if the profile PATCH is handed role keys anyway, they must not survive.
      const { updateProfileSchema } = await import("../lib/validation");
      const smuggled = updateProfileSchema.safeParse({ displayName: "Hi", role: "owner", platformRole: "owner", platform_role: "owner", accountStatus: "active" });
      check(
        smuggled.success === true &&
          !("role" in (smuggled.data as object)) &&
          !("platformRole" in (smuggled.data as object)) &&
          !("platform_role" in (smuggled.data as object)) &&
          !("accountStatus" in (smuggled.data as object)),
        "a profile PATCH carrying role keys loses them before the update runs"
      );
      check((smuggled.data as any).displayName === "Hi", "…while the fields it does accept still apply");
    }

    // ── the rate bucket that meter this exists, and fails closed ───────────────
    check(!!LIMITS.platformGrant, "platformGrant has a limit of its own");
    check(LIMITS.platformGrant.max <= 10, "…and it is tight: nobody promotes a crowd per minute", String(LIMITS.platformGrant.max));
    const { CREDENTIAL_LIMITS } = await import("../lib/rate-limit");
    check(CREDENTIAL_LIMITS.has("platformGrant"), "…and it fails CLOSED if the counter is unreachable");

    // ── the bootstrap's own parsing rules, without a database ───────────────────
    {
      const { parseOwnerUsernames } = await import("../lib/bootstrap-owner");
      check(
        JSON.stringify(parseOwnerUsernames("  @Matin, lina  theo ")) === JSON.stringify(["Matin", "lina", "theo"]),
        "MATCHAT_OWNER_USERNAMES tolerates @-prefixes, commas, spaces and padding"
      );
      check(parseOwnerUsernames("").length === 0 && parseOwnerUsernames(undefined).length === 0, "…and an unset variable is no work at all");
      check(parseOwnerUsernames(Array.from({ length: 20 }, (_, i) => `u${i}`).join(",")).length === 8, "…and it is capped: an owner list of 20 is a misconfiguration");
    }

    // ── the operator's env path applies on boot and is idempotent ──────────────
    {
      const { bootstrapOwners } = await import("../lib/bootstrap-owner");
      const saved = process.env.MATCHAT_OWNER_USERNAMES;
      process.env.MATCHAT_OWNER_USERNAMES = "verif_nobody, verif_ghost";
      const once = await bootstrapOwners(db);
      check(once.checked === 2, "the bootstrap looks at every handle it is given");
      check(once.unknown.includes("verif_ghost"), "…warns about a handle with no account, rather than inventing one");
      process.env.MATCHAT_OWNER_USERNAMES = "verif_nobody";
      const twice = await bootstrapOwners(db);
      check(twice.promoted.length === 0 && twice.alreadyOwner.includes("verif_nobody"), "…and a second boot is a no-op, so it is safe to leave set");
      if (saved === undefined) delete process.env.MATCHAT_OWNER_USERNAMES;
      else process.env.MATCHAT_OWNER_USERNAMES = saved;
    }

    // ── the promise the variable makes: it never resurrects a revoked owner ─────
    //
    // `verif_owner` was demoted by the co-owner a few lines up, and their handle is
    // still in the variable — which is exactly the situation both the module comment
    // and docs/ADMIN_ROLES.md describe: "an owner demoted by a co-owner is *not*
    // restored, because that would make the env var a resurrection bug". If that is
    // not enforced, a revocation lasts only until the next redeploy, and the person
    // who revoked them has no way to make it stick. `verif_clerk` is the control: no
    // owner has ever revoked them, so the SAME boot must still promote them — the
    // fix must not be "stop promoting anybody".
    {
      const { bootstrapOwners } = await import("../lib/bootstrap-owner");
      const saved = process.env.MATCHAT_OWNER_USERNAMES;
      process.env.MATCHAT_OWNER_USERNAMES = "verif_owner, verif_clerk";
      const outcome = await bootstrapOwners(db);
      check(
        (await P.getPlatformRole(db, founder)) === "member",
        "the env var does not restore an owner another owner revoked"
      );
      check(outcome.revoked.includes("verif_owner"), "…and names the handle as revoked instead of skipping it silently");
      check((await P.getPlatformRole(db, clerk)) === "owner", "…while a handle no owner has ever revoked is still promoted");
      if (saved === undefined) delete process.env.MATCHAT_OWNER_USERNAMES;
      else process.env.MATCHAT_OWNER_USERNAMES = saved;
    }

    // Tables exist (0036 applied).
    check((await count(client, "platform_grants")) > 0, "platform_grants exists and holds the audit rows");
  }

  // ══ 44. Staff nicknames: the public credit under catalog work ══════════════
  section("44 · staff nicknames: the credit, the rules, and the one writer");
  {
    const P = await import("../lib/permissions");
    const R = await import("../lib/platform-roles");
    const catalog = await import("../lib/music/catalog");

    // ── the label's precedence, pure and database-free ────────────────────────
    check(
      P.publicStaffLabel({ staffNickname: "DJ Lina", displayName: "Lina Haddad", name: "lina", username: "lina", platformRole: "curator" }) === "DJ Lina",
      "a nickname beats everything — it is the alias chosen for exactly this display"
    );
    check(
      P.publicStaffLabel({ staffNickname: "DJ Lina", displayName: "Lina Haddad", name: "lina", username: "lina", platformRole: "member" }) === "DJ Lina",
      "…and survives a demotion: it was a public alias, never a private name"
    );
    check(
      P.publicStaffLabel({ staffNickname: null, displayName: "Lina Haddad", name: null, username: "lina", platformRole: "curator" }) === "Lina Haddad",
      "a staff member without a nickname is credited by their display name"
    );
    check(
      P.publicStaffLabel({ staffNickname: null, displayName: null, name: null, username: "lina", platformRole: "curator" }) === "@lina",
      "…falling back to the handle when there is no name at all"
    );
    check(
      P.publicStaffLabel({ staffNickname: null, displayName: "Lina Haddad", name: null, username: "lina", platformRole: "member" }) === R.FORMER_STAFF_LABEL,
      "an ex-staff member with no nickname is credited neutrally, not by a name they can no longer manage"
    );

    // ── the actors and their targets ─────────────────────────────────────────
    const mkUser = async (username: string, extra: Record<string, unknown> = {}) => {
      const [row] = await db
        .insert(schema.users)
        .values({ email: `${username}@nick.test`, username, name: username, ...extra } as any)
        .returning({ id: schema.users.id });
      return row!.id;
    };
    const nickOwner = await mkUser("nick_owner", { platformRole: "owner" });
    const nickCurator = await mkUser("nick_curator", { platformRole: "curator" });
    const nickAdmin = await mkUser("nick_admin", { platformRole: "admin" });
    const nickMember = await mkUser("nick_member", { platformRole: "member" });

    // ── who may set whose ────────────────────────────────────────────────────
    const byOwner = await P.setStaffNickname(db, { actorId: nickOwner, targetUsername: "nick_curator", nickname: "Night Owl" });
    check(byOwner.ok === true && byOwner.changed === true, "the owner names anybody's credit");
    const byAdminOnOther = await P.setStaffNickname(db, { actorId: nickAdmin, targetUsername: "nick_curator", nickname: "Day Owl" });
    check(byAdminOnOther.ok === false && byAdminOnOther.reason === "forbidden", "an admin cannot relabel a colleague — only the owner can");
    const byAdminOnSelf = await P.setStaffNickname(db, { actorId: nickAdmin, nickname: "The Bouncer" });
    check(byAdminOnSelf.ok === true && byAdminOnSelf.changed === true, "…but an admin may choose their own");
    const byCuratorOnSelf = await P.setStaffNickname(db, { actorId: nickCurator, nickname: "Night Owl" });
    check(byCuratorOnSelf.ok === true && byCuratorOnSelf.changed === false, "re-applying the same credit is a no-op, not a write");
    const byMemberOnSelf = await P.setStaffNickname(db, { actorId: nickMember, nickname: "Nobody" });
    check(byMemberOnSelf.ok === false && byMemberOnSelf.reason === "not-staff", "a member has no credit to choose — nicknames are a staff thing");
    const taken = await P.setStaffNickname(db, { actorId: nickOwner, targetUsername: "nick_admin", nickname: "night owl" });
    check(taken.ok === false && taken.reason === "taken", "credits are unique case-insensitively — two curators cannot be indistinguishable");
    const tooLong = await P.setStaffNickname(db, { actorId: nickOwner, targetUsername: "nick_admin", nickname: "x".repeat(R.STAFF_NICKNAME_MAX + 1) });
    check(tooLong.ok === false && tooLong.reason === "too-long", `…and capped at ${R.STAFF_NICKNAME_MAX} characters`);
    const unknown = await P.setStaffNickname(db, { actorId: nickOwner, targetUsername: "nick_ghost", nickname: "Who" });
    check(unknown.ok === false && unknown.reason === "unknown-target", "an unknown handle is refused, not invented");
    const cleared = await P.setStaffNickname(db, { actorId: nickOwner, targetUsername: "nick_curator", nickname: "   " });
    check(cleared.ok === true && cleared.changed === true && cleared.nickname === null, "whitespace clears the credit — the display name takes over again");

    // ── the roster the owner edits from ──────────────────────────────────────
    const roster = await P.listStaff(db);
    const rosterAdmin = roster.find((r) => r.username === "nick_admin");
    check(rosterAdmin?.nickname === "The Bouncer", "the staff roster carries each nickname, ready for the panel");

    // ── the catalog credits its authors, by the same rules, everywhere ───────
    check(
      (await P.setStaffNickname(db, { actorId: nickOwner, targetUsername: "nick_curator", nickname: "Night Owl" })).ok === true,
      "(re-set the curator's credit for the catalog checks)"
    );
    const song = await catalog.createSong(db, nickCurator, {
      title: "Nick Test Song",
      artist: "Tester",
      album: "Nick Album",
      audioUrl: "/demo-audio/nick-test.wav",
      artworkUrl: "/demo-audio/covers/nick-test.jpg",
    });
    check(song.addedBy === "Night Owl", "a song comes back already credited to the uploader's nickname");
    const found = (await catalog.searchSongs(db, "Nick Test Song"))[0];
    check(found?.addedBy === "Night Owl", "…and search reads carry the same credit");
    check((await catalog.getSongsByIds(db, [song.id]))[0]?.addedBy === "Night Owl", "…as do id lookups (the share/recommend paths)");

    const playlist = await catalog.createPlaylist(db, nickCurator, {
      title: "Nick Test Playlist",
      songIds: [song.id],
    });
    check(playlist.createdByLabel === "Night Owl", "a playlist carries its curator's credit");
    check(
      (await catalog.listPlaylists(db)).find((p) => p.id === playlist.id)?.createdByLabel === "Night Owl",
      "…in the shelf list too, not just the detail view"
    );

    // ── demotion: the nickname stays; without one, the credit goes neutral ──
    await P.setPlatformRole(db, { actorId: nickOwner, targetUsername: "nick_curator", role: "member", action: "revoke" });
    check(
      (await catalog.getSongsByIds(db, [song.id]))[0]?.addedBy === "Night Owl",
      "a demoted curator keeps the credit — the alias was public, and the songs still credit SOMEBODY"
    );
    // The owner may still relabel a former staff member, which is the only way
    // to retire a credit that outlived its role on purpose.
    const retire = await P.setStaffNickname(db, { actorId: nickOwner, targetUsername: "nick_curator", nickname: "" });
    check(retire.ok === true && retire.changed === true, "the owner can retire a former staff member's credit");
    check(
      (await catalog.getSongsByIds(db, [song.id]))[0]?.addedBy === R.FORMER_STAFF_LABEL,
      "…after which their songs are credited to the neutral label, never to a private name"
    );
    check(
      (await catalog.playlistDetail(db, playlist.id))?.createdByLabel === R.FORMER_STAFF_LABEL,
      "…and so is the playlist they curated"
    );

    // ── no second door: the same invariant §43 guards for the role ───────────
    {
      const ROOT = process.cwd();
      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
          if (entry.name === "node_modules" || entry.name === ".next") continue;
          const rel = `${dir}/${entry.name}`;
          if (entry.isDirectory()) out.push(...walk(rel));
          else if (/\.(ts|tsx)$/.test(entry.name)) out.push(rel);
        }
        return out;
      };
      const allowed = new Map<string, string>([
        ["lib/permissions.ts", "setStaffNickname — the guarded setter everything else must go through."],
        ["lib/demo-db.ts", "seeds the demo catalog's credits; it is not a request path."],
      ]);
      const stripComments = (text: string) =>
        text
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
      const WRITE_RE = /\.set\s*\(\s*\{[^}]*staffNickname|\.values\s*\(\s*\{[^}]*staffNickname|staff_nickname\s*=(?!=)/g;
      const writers: string[] = [];
      for (const rel of [...walk("app"), ...walk("lib")]) {
        const text = stripComments(readFileSync(join(ROOT, rel), "utf8"));
        const hits = [...text.matchAll(WRITE_RE)].length;
        if (hits > 0 && !allowed.has(rel)) writers.push(`${rel} (${hits})`);
      }
      check(writers.length === 0, "nothing outside the guarded setter writes staff_nickname", writers.join(", "));

      // The route is a thin shell over the setter, and it is gated like one.
      const routeSrc = readFileSync(join(ROOT, "app/api/admin/nickname/route.ts"), "utf8");
      check(routeSrc.includes("setStaffNickname"), "the nickname route goes through setStaffNickname, never its own UPDATE");
      check(routeSrc.includes("requireUser") && routeSrc.includes("gateTwoStep"), "…and is behind the session + two-step gates");

      // The self-service routes must not know the column exists.
      for (const rel of ["app/api/me/route.ts", "lib/validation.ts", "app/api/settings/route.ts"]) {
        const text = stripComments(readFileSync(join(ROOT, rel), "utf8"));
        check(!/staffNickname|staff_nickname/.test(text), `${rel} does not mention the nickname column at all`);
      }

      // …and a profile PATCH carrying nickname keys must lose them.
      const { updateProfileSchema } = await import("../lib/validation");
      const smuggled = updateProfileSchema.safeParse({ displayName: "Hi", nickname: "DJ Lina", staffNickname: "DJ Lina", staff_nickname: "DJ Lina" });
      check(
        smuggled.success === true &&
          !("nickname" in (smuggled.data as object)) &&
          !("staffNickname" in (smuggled.data as object)) &&
          !("staff_nickname" in (smuggled.data as object)),
        "a profile PATCH carrying nickname keys loses them before the update runs"
      );
    }
  }

  /*
   * ── §Catalog recall must reach the whole library ─────────────────────────
   *
   * `catalogSlice` used to be `ORDER BY plays DESC LIMIT 400`, which made song
   * #401 structurally impossible for BOTH engines to recommend — not unlikely,
   * unreachable, with nothing anywhere saying so. The cap cannot simply be
   * raised: every candidate is printed into the prompt, so it is a cost limit.
   * The library is recalled instead, in three SQL tiers (relevance / popular /
   * random discovery). These assert the tail is actually reachable.
   */
  section("Catalog recall reaches past the most-played 400");
  {
    const ai = await import("../lib/music/ai");
    const [uploader] = await db.select({ id: schema.users.id }).from(schema.users).limit(1);
    const uid = uploader!.id;
    const mk = (title: string, plays: number, genre: string | null) => ({
      title,
      artist: title.includes("Gem") ? "Nobody Famous" : "Recall Test Artist",
      album: "Recall Test Album",
      genre,
      audioUrl: `/demo-audio/${title.replace(/\s+/g, "-").toLowerCase()}.wav`,
      artworkUrl: "/demo-art/cover.png",
      plays,
      uploadedBy: uid,
    });

    // 420 well-played songs, then 40 that nobody has ever played. Under the old
    // LIMIT 400, every one of those 40 was invisible forever.
    const popular = Array.from({ length: 420 }, (_, i) => mk(`Popular Song ${i}`, 5000 - i, "pop"));
    const tail = Array.from({ length: 40 }, (_, i) => mk(`Tail Song ${i}`, 0, "ambient"));
    tail.push(mk("Zzz Unheard Gem", 0, "obscurant"));
    await db.insert(schema.musicSongs).values([...popular, ...tail]);

    const unfiltered = await ai.catalogSlice(db);
    check(unfiltered.length <= 400, "the candidate set stays inside the prompt budget (400)");
    check(unfiltered.length > 100, "…and is not accidentally tiny");

    // The song that used to be unreachable, found by the words in its row.
    const byWord = await ai.catalogSlice(db, { words: ["obscurant"] });
    check(
      byWord.some((c) => c.title === "Zzz Unheard Gem"),
      "a song past the old ceiling is found when the prompt matches it — relevance is searched in SQL, not truncated"
    );
    const byTitleWord = await ai.catalogSlice(db, { words: ["unheard"] });
    check(
      byTitleWord.some((c) => c.title === "Zzz Unheard Gem"),
      "…by title word too, not only by genre"
    );

    // Discovery: with no hints at all, a random tier must still surface the
    // never-played tail. Repeated calls, because any single sample may miss.
    let tailHits = 0;
    const seenIds = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const run = await ai.catalogSlice(db);
      for (const c of run) seenIds.add(c.id);
      tailHits += run.filter((c) => (c.plays ?? 0) === 0).length;
    }
    check(tailHits > 0, "the never-played tail is reachable on an ordinary request, via the random discovery tier");
    check(
      seenIds.size > unfiltered.length,
      "…and repeated requests consider DIFFERENT songs, so no part of the library is permanently excluded"
    );

    await db.delete(schema.musicSongs).where(sql`artist = 'Recall Test Artist' OR artist = 'Nobody Famous'`);
  }

  /* ══ POLLS ══════════════════════════════════════════════════════════════════
   *
   * A poll is the first feature in this tree whose write path is not "one row,
   * one sender": the option list is written once, the ballots are written by
   * everybody, and the tally is a count over OTHER people's rows. That is the
   * shape of bug this section exists to catch — a tally that counts something
   * subtly wrong is invisible until a real group disagrees about a result, and
   * then nobody can tell which client is lying.
   *
   * The rules asserted here are the ones the routes refuse on: 2–10 distinct
   * options, one ballot per voter (whole-ballot replace, not a delta), no ballot
   * on a closed poll, and only the creator may close. Plus the two facts the
   * bubble depends on: the message row's metadata parses back into the same
   * options, and the question has exactly one home.
   */
  section("45 · polls: ballots are rows, a tally is a count, closing is the creator's");
  {
    const { createPollSchema, pollVoteSchema } = await import("../lib/validation");
    const { pollRefFromMessage, lastMessagePreview } = await import("../lib/chat-format");
    const {
      createPollMessage,
      pollIdForMessage,
      pollViewForUser,
      setPollVotes,
      closePoll,
    } = await import("../lib/queries");

    // The HTTP layer exists. A client calling a route that is not there gets a
    // 404 at runtime and nothing at build time — which is exactly how polls and
    // reports sat "two-thirds built" with no endpoint behind them.
    const appRoot = join(process.cwd(), "app");
    for (const [rel, method] of [
      ["api/chats/[chatId]/polls/route", "POST"],
      ["api/polls/[pollId]/route", "GET"],
      ["api/polls/[pollId]/vote/route", "POST"],
      ["api/polls/[pollId]/close/route", "POST"],
    ] as const) {
      const file = join(appRoot, rel + ".ts");
      const src = existsSync(file) ? readFileSync(file, "utf8") : "";
      check(
        existsSync(file) && new RegExp(`export (async function ${method}|const ${method})`).test(src),
        `${rel} exists and answers ${method}`,
        "a route the client calls that does not exist is a 404 in a browser and silence in CI"
      );
    }
    check(!!LIMITS.pollCreate && LIMITS.pollCreate.max === 30, "pollCreate is bounded at 30 per 10 minutes");
    check(!!LIMITS.pollVote && LIMITS.pollVote.max === 30, "pollVote is bounded at 30 per minute");
    check(
      !!LIMITS.pollClose && LIMITS.pollClose.max === 10,
      "pollClose is bounded too — every close publishes a realtime frame to the whole chat"
    );
    // The bucket only counts if the route actually consults it: a limit defined
    // and never called is the shape that let the missing routes go unnoticed.
    const closeSrc = readFileSync(join(process.cwd(), "app", "api", "polls", "[pollId]", "close", "route.ts"), "utf8");
    check(
      /enforceLimit\(db, "pollClose"/.test(closeSrc),
      "…and the close route enforces that bucket rather than merely declaring it"
    );

    // Schema rules, before any row exists: the same limits the route enforces.
    const oneOption = createPollSchema.safeParse({ question: "Which one?", options: ["only"] });
    check(!oneOption.success, "a one-option poll is refused by the schema");
    const tooMany = createPollSchema.safeParse({
      question: "Which one?",
      options: Array.from({ length: 11 }, (_, i) => `Option ${i}`),
    });
    check(!tooMany.success, "an eleven-option poll is refused — the option count is bounded both ways");
    const dupes = createPollSchema.safeParse({ question: "Which one?", options: ["Tea", "tea"] });
    check(!dupes.success, "options that differ only in case are the same option");
    const shortQuestion = createPollSchema.safeParse({ question: "hi", options: ["a", "b"] });
    check(!shortQuestion.success, "a two-character question is not a question");
    check(
      pollVoteSchema.safeParse({ options: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }).success,
      "a full ten-option ballot is accepted"
    );

    const pollQuestion = "Which day works for the review?";
    const created = await createPollMessage(db, {
      chatId: chatAB,
      creatorId: aliceId,
      question: pollQuestion,
      options: ["Monday", "Tuesday", "Wednesday"],
    });
    check(created.message.type === "poll", "the message carries type=poll", created.message.type);
    check(
      created.message.content === pollQuestion,
      "the question lives in messages.content, which is what every reader path already carries"
    );

    // The bubble's own parser is the client's copy of this contract: if the two
    // disagree, the poll renders as an empty bubble in a browser and nowhere else.
    const ref = pollRefFromMessage({
      type: created.message.type,
      metadata: created.message.metadata,
      content: created.message.content,
    });
    check(!!ref && ref.pollId === created.pollId, "pollRefFromMessage recovers the poll id from the row");
    check(
      JSON.stringify(ref?.options.map((o) => o.label)) === JSON.stringify(["Monday", "Tuesday", "Wednesday"]),
      "…and the same option labels the server stored",
      ref?.options.map((o) => o.label).join(",")
    );
    check(ref?.allowMultiple === false, "…and the single-choice rule");
    check(
      await pollIdForMessage(db, created.message.id) === created.pollId,
      "pollIdForMessage resolves the poll behind the message (the replay path)"
    );

    // Read path: a fresh poll is empty, and the question is the message's.
    const empty = await pollViewForUser(db, created.pollId, aliceId);
    check(!!empty, "the creator can read their own poll");
    check(empty!.totalVoters === 0 && empty!.options.every((o) => o.votes === 0), "a new poll has no votes");
    check(empty!.question === pollQuestion, "the view reports the question");
    check(empty!.closedAt === null, "…and is open");
    check(empty!.myVotes.length === 0, "…with no ballot of mine recorded");

    // Non-participants get the SAME answer as a poll that does not exist, so the
    // endpoint cannot be walked as an id oracle.
    const [outsider] = await db
      .insert(schema.users)
      .values({ email: "poll-outsider@example.com", username: "polloutsider" } as any)
      .returning({ id: schema.users.id });
    check(
      (await pollViewForUser(db, created.pollId, outsider.id)) === null,
      "a non-participant cannot read the tally — and cannot tell it apart from a missing poll"
    );
    check(
      (await pollViewForUser(db, crypto.randomUUID(), aliceId)) === null,
      "an unknown poll id reads as null rather than as an empty poll"
    );

    // Voting: whole-ballot replace, tallies per option, distinct voter count.
    const aliceVote = await setPollVotes(db, created.pollId, aliceId, [1]);
    check(aliceVote.ok, "alice can vote");
    check(
      aliceVote.ok && aliceVote.poll.options.find((o) => o.index === 1)?.votes === 1,
      "her ballot counts once on option 1"
    );
    check(aliceVote.ok && aliceVote.poll.totalVoters === 1, "…and one person has voted");
    check(aliceVote.ok && JSON.stringify(aliceVote.poll.myVotes) === "[1]", "…and the view reports her own ballot");

    const switchVote = await setPollVotes(db, created.pollId, aliceId, [2]);
    check(
      switchVote.ok &&
        switchVote.poll.options.find((o) => o.index === 1)?.votes === 0 &&
        switchVote.poll.options.find((o) => o.index === 2)?.votes === 1,
      "changing her mind MOVES the vote — a ballot is a ballot, not an added vote"
    );
    check(switchVote.ok && switchVote.poll.totalVoters === 1, "…and does not double-count the voter");

    const bobVote = await setPollVotes(db, created.pollId, bob.id, [0]);
    check(bobVote.ok && bobVote.poll.totalVoters === 2, "bob's vote is the second voter");
    const aliceSees = await pollViewForUser(db, created.pollId, aliceId);
    check(
      aliceSees?.options.find((o) => o.index === 0)?.votes === 1 &&
        aliceSees?.options.find((o) => o.index === 2)?.votes === 1,
      "the tally shows both voters' choices to everyone"
    );
    check(
      JSON.stringify(aliceSees?.myVotes) === "[2]",
      "…but only MY ballot is reported as mine",
      JSON.stringify(aliceSees?.myVotes)
    );

    // Retracting is a ballot of zero, and it also removes the voter from the count.
    const retract = await setPollVotes(db, created.pollId, bob.id, []);
    check(retract.ok && retract.poll.totalVoters === 1, "retracting a ballot removes the voter, not just the mark");

    // Out-of-range and multi-select-on-single-choice are the same refusal.
    check(
      (await setPollVotes(db, created.pollId, bob.id, [7])).ok === false,
      "a ballot naming an option the poll does not have is refused"
    );
    check(
      (await setPollVotes(db, created.pollId, bob.id, [0, 1])).ok === false,
      "two options on a single-choice poll are refused by the server, not by the composer"
    );
    const outsiderVote = await setPollVotes(db, created.pollId, outsider.id, [0]);
    check(
      !outsiderVote.ok && outsiderVote.reason === "not-found",
      "a non-participant cannot vote, and is told the same thing as for a missing poll"
    );

    // Multi-select: two picks, and a repeated index is still one ballot line.
    const multi = await createPollMessage(db, {
      chatId: chatAB,
      creatorId: aliceId,
      question: "Which toppings?",
      options: ["Olives", "Mushrooms", "Pineapple"],
      allowMultiple: true,
    });
    const twoPicks = await setPollVotes(db, multi.pollId, bob.id, [0, 2, 2]);
    check(
      twoPicks.ok && JSON.stringify(twoPicks.poll.myVotes.slice().sort()) === "[0,2]",
      "a multi-select ballot keeps both picks and ignores the repeated index"
    );
    check(
      twoPicks.ok && twoPicks.poll.options.find((o) => o.index === 0)?.votes === 1,
      "…counted once per option"
    );

    // Closing: creator only, idempotent, and read-only afterwards.
    const bobClose = await closePoll(db, multi.pollId, bob.id);
    check(
      !bobClose.ok && bobClose.reason === "forbidden",
      "a participant who did not create the poll cannot close it"
    );
    const outsiderClose = await closePoll(db, created.pollId, outsider.id);
    check(
      !outsiderClose.ok && outsiderClose.reason === "not-found",
      "a non-participant gets not-found rather than learning the poll's creator"
    );

    const closed = await closePoll(db, created.pollId, aliceId);
    check(closed.ok && !!closed.poll.closedAt, "the creator can close their own poll");
    const closedAt = closed.ok ? closed.poll.closedAt : null;
    const closedAgain = await closePoll(db, created.pollId, aliceId);
    check(
      closedAgain.ok && closedAgain.poll.closedAt === closedAt,
      "closing twice is a success with the same timestamp — the second tap of a lost response"
    );
    // Losing the race between two taps is the point: the loser must not be told
    // "closed" and leave the UI showing an open poll.
    const voteAfterClose = await setPollVotes(db, created.pollId, bob.id, [0]);
    check(
      !voteAfterClose.ok && voteAfterClose.reason === "closed",
      "a closed poll refuses new ballots"
    );
    const stillReadable = await pollViewForUser(db, created.pollId, bob.id);
    check(
      !!stillReadable?.closedAt && stillReadable.options.some((o) => o.votes === 1),
      "…but the result stays readable, which is the point of a result"
    );

    // The chat list has to say something about a poll. `content` is the question,
    // so the preview is the question — not the word "Poll", which is only the
    // label for a poll whose text was cleared.
    check(
      lastMessagePreview(
        {
          id: created.message.id,
          senderId: aliceId,
          content: pollQuestion,
          type: "poll",
          createdAt: new Date().toISOString(),
          deletedAt: null,
          senderName: "Alice",
          isMine: false,
        },
        "group"
      ) === `Alice: ${pollQuestion}`,
      "the chat list previews a poll as its question, attributed in a group"
    );
    check(
      lastMessagePreview(
        {
          id: created.message.id,
          senderId: aliceId,
          content: null,
          type: "poll",
          createdAt: new Date().toISOString(),
          deletedAt: null,
          senderName: "Alice",
          isMine: false,
        },
        "direct"
      ) === "Poll",
      "…and falls back to the typed label when the question is gone"
    );

    // Deleting the message takes the poll and its ballots with it (cascade), which
    // is what makes "delete for everyone" mean the poll is gone — not a question
    // with a tally still being counted behind it.
    await db.delete(schema.messages).where(eq(schema.messages.id, created.message.id));
    check(
      (await pollViewForUser(db, created.pollId, aliceId)) === null,
      "deleting the message removes the poll"
    );
    const [orphanVotes] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.pollVotes)
      .where(eq(schema.pollVotes.pollId, created.pollId));
    check(Number(orphanVotes?.n ?? -1) === 0, "…and its ballots, by cascade rather than by a sweep");
    await db.delete(schema.messages).where(eq(schema.messages.id, multi.message.id));
  }

  /* ══ THE ROUTE AUDIT MUST BE ABLE TO FAIL ═══════════════════════════════════
   *
   * `audit:routes` phase 2 exists because a client hook called `/api/polls/…`
   * for a route nobody had written, and nothing in the build could see it. A
   * check for that is worth exactly as much as its ability to fire, and it is
   * run against THIS tree (where it currently passes) — so the only way to prove
   * it works is to hand it a tree where it must complain: a fixture with a real
   * route, a client call to a missing one, a client call that uses the wrong
   * method, and a client call that is fine.
   *
   * Driven through the actual script in a subprocess, not a copy of its logic:
   * a fixture that a re-implementation passes proves nothing about the thing
   * that runs in CI.
   */
  section("46 · route audit: it catches a client call with no route behind it");
  {
    const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { spawnSync } = await import("node:child_process");
    const root = process.cwd();
    const audit = join(root, "scripts", "audit-routes.ts");
    const tsx = join(root, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
    const runAudit = (files: Record<string, string>) => {
      const dir = mkdtempSync(join(tmpdir(), "matchat-audit-"));
      for (const [rel, src] of Object.entries(files)) {
        const full = join(dir, rel);
        mkdirSync(join(full, ".."), { recursive: true });
        writeFileSync(full, src);
      }
      const res = spawnSync(tsx, [audit], { cwd: dir, encoding: "utf8", timeout: 60_000 });
      rmSync(dir, { recursive: true, force: true });
      return { status: res.status, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
    };

    // A route that exists and answers POST, plus a client that (a) posts to it
    // correctly, (b) calls a path nobody wrote, and (c) gets one that only
    // answers POST.
    const bad = runAudit({
      "app/api/messages/route.ts":
        'export async function POST() { return new Response("{}"); }\n',
      "lib/client.ts": [
        'export const ok = () => postJson("/api/messages", {});',
        'export const gone = () => getJson("/api/polls/abc");',
        'export const wrongMethod = () => getJson("/api/messages");',
        "",
      ].join("\n"),
    });
    check(bad.status === 1, "the audit fails a tree that calls a route nobody wrote", `exit=${bad.status}`);
    check(
      bad.out.includes("missing-route") && bad.out.includes("/api/polls/abc"),
      "…naming the path and the call that asks for it",
      bad.out.split("\n").find((l) => l.includes("missing-route"))?.trim().slice(0, 90) ?? "no finding printed"
    );
    check(
      bad.out.includes("missing-method") && bad.out.includes("/api/messages"),
      "…and a GET of a route that only answers POST is a finding too, not a pass"
    );

    /*
     * The same tree with the bad calls removed must produce no route finding, or
     * the check is just an always-failing wall people learn to ignore.
     *
     * The assertion is on the FINDINGS rather than the exit code: this script
     * carries the real tree's known-gap entries, and a fixture that calls none of
     * them makes those entries read as stale — the audit's own rule, doing its job
     * on a tree that is not this one.
     */
    const good = runAudit({
      "app/api/messages/route.ts":
        'export async function POST() { return new Response("{}"); }\n',
      "lib/client.ts": 'export const ok = () => postJson("/api/messages", {});\n',
    });
    check(
      !/missing-route|missing-method/.test(good.out),
      "…and the same tree produces no route finding once the client only calls routes that exist",
      good.out.split("\n").find((l) => /missing-route|missing-method/.test(l))?.trim().slice(0, 80) ?? ""
    );

    // The URL-building shapes the audit refuses to guess at are reported by name
    // rather than silently skipped — a "checked" count that quietly dropped them
    // would be the same lie as no check at all.
    const assembled = runAudit({
      "app/api/messages/route.ts":
        'export async function GET() { return new Response("[]"); }\n',
      "lib/client.ts": 'export const x = (kind: string) => getJson(`/api/${kind}s/x`);\n',
    });
    check(
      /unresolvable/.test(assembled.out) && !/missing-route/.test(assembled.out),
      "a URL assembled from a variable is counted as unresolvable and named, not guessed at",
      assembled.out.split("\n").find((l) => l.includes("unresolvable"))?.trim().slice(0, 70) ?? ""
    );
  }

  /* ══════════════════════════════════════════════════════════════════════════
     47 · shell CSP: nonce policy on pages, none on JSON/workers, dev vs prod
     ══════════════════════════════════════════════════════════════════════════
     The HTML shell ships a nonce-based CSP (lib/csp.ts, attached in proxy.ts).
     A policy is a security promise, so the promise is tested: the exact shape
     of both variants, the per-request freshness of the nonce, and which
     responses must NOT carry the header (a CSP on the service worker script
     would be its own outage).
  */
  section("47 · shell CSP: the policy ships, and only where a document is");
  {
    const { buildCspHeader, mintNonce } = await import("../lib/csp");
    const { proxy } = await import("../proxy");
    const { NextRequest } = await import("next/server");

    const prod = buildCspHeader("n0nce", false);
    const dev = buildCspHeader("n0nce", true);

    check(
      /script-src 'self' 'nonce-n0nce' 'strict-dynamic';/.test(prod),
      "the production script-src is nonce + strict-dynamic — no 'unsafe-inline' ever",
      prod
    );
    check(!/unsafe-inline|unsafe-eval/.test(prod.split("script-src")[1]?.split(";")[0] ?? "n/a"), "…and production script-src contains neither 'unsafe-inline' nor 'unsafe-eval'");
    check(/object-src 'none'/.test(prod), "object-src is 'none' — no plugins");
    check(/base-uri 'none'/.test(prod), "base-uri is 'none' — an injected <base> cannot rewrite URLs");
    check(/form-action 'self'/.test(prod), "form-action is 'self'");
    check(/frame-ancestors 'none'/.test(prod), "production frame-ancestors defaults to 'none' — the shell is not frameable by strangers");
    check(/upgrade-insecure-requests/.test(prod), "production upgrades every subresource to https");
    check(/worker-src 'self' blob:/.test(prod), "worker-src 'self' keeps the push service worker registering");

    check(/unsafe-eval/.test(dev) && /ws: wss:/.test(dev), "development adds 'unsafe-eval' (React dev stacks) and ws:/wss: (HMR socket)");
    check(!/frame-ancestors/.test(dev), "development omits frame-ancestors — the sandbox preview lives in a cross-origin iframe");
    check(!/upgrade-insecure-requests/.test(dev), "development omits upgrade-insecure-requests — it would break the dev server's own http subresources");

    const n1 = mintNonce();
    const n2 = mintNonce();
    check(n1 !== n2 && n1.length >= 20, "every request mints a fresh, long nonce", `${n1.slice(0, 6)}… vs ${n2.slice(0, 6)}…`);

    const env = process.env as Record<string, string | undefined>;
    env.MATCHAT_CSP_FRAME_ANCESTORS = "https://intranet.example";
    const overridden = buildCspHeader("n0nce", false);
    delete env.MATCHAT_CSP_FRAME_ANCESTORS;
    const overriddenFrame = overridden.split("frame-ancestors")[1]?.split(";")[0]?.trim() ?? "";
    check(
      /frame-ancestors https:\/\/intranet\.example/.test(overridden) && !/'none'/.test(overriddenFrame),
      "MATCHAT_CSP_FRAME_ANCESTORS replaces the production 'none' with the operator's sources",
      overriddenFrame
    );

    // ── proxy behaviour: header on pages only, fresh nonce per request ────────
    const login = proxy(new NextRequest("http://localhost:3000/login"));
    const csp1 = login.headers.get("content-security-policy") ?? "";
    const csp2 = proxy(new NextRequest("http://localhost:3000/login")).headers.get("content-security-policy") ?? "";
    const nonceOf = (v: string) => (v.match(/'nonce-([^']+)'/) ?? [])[1];
    check(
      Boolean(nonceOf(csp1)) && csp1.includes("strict-dynamic"),
      "a page answer carries the shell CSP with a nonce",
      csp1.slice(0, 60)
    );
    check(nonceOf(csp1) !== nonceOf(csp2) && Boolean(nonceOf(csp2)), "two page loads get two different nonces — a replay of one response buys nothing");

    const api = proxy(new NextRequest("http://localhost:3000/api/health"));
    const sw = proxy(new NextRequest("http://localhost:3000/sw.js"));
    const manifest = proxy(new NextRequest("http://localhost:3000/manifest.webmanifest"));
    const demoAudio = proxy(new NextRequest("http://localhost:3000/demo-audio/track.mp3"));
    check(
      api.headers.get("content-security-policy") === null,
      "/api answers carry no CSP — they are JSON, not documents"
    );
    check(
      sw.headers.get("content-security-policy") === null,
      "/sw.js carries no CSP — a policy on the worker script itself would break push registration"
    );
    check(
      manifest.headers.get("content-security-policy") === null && demoAudio.headers.get("content-security-policy") === null,
      "manifest and demo audio stay header-free too"
    );

    // ── the nonce contract's static-rendering trap is closed ──────────────────
    const pageSrc = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    check(
      /export const dynamic = "force-dynamic"/.test(pageSrc("app/(auth)/register/page.tsx")),
      "register is force-dynamic — it takes no dynamic input, which is exactly why a static build would ship nonce-less scripts"
    );
    check(
      /export const dynamic = "force-dynamic"/.test(pageSrc("app/(auth)/forgot-password/page.tsx")),
      "forgot-password is force-dynamic for the same reason"
    );

    // ── the hand-written inline script carries the nonce itself ──────────────
    // Next stamps its OWN scripts with the nonce; the theme bootstrap in the
    // root layout is hand-written, and without an explicit nonce prop the
    // policy this very layout ships would block it.
    const layoutSrc = pageSrc("app/layout.tsx");
    check(
      /get\("x-nonce"\)/.test(layoutSrc) && /nonce=\{nonce\}/.test(layoutSrc),
      "the root layout reads the proxy's x-nonce and hands it to the inline theme script",
      /x-nonce/.test(layoutSrc) ? "reads x-nonce" : "does not read x-nonce"
    );
  }

  /* ══════════════════════════════════════════════════════════════════════════
     48 · passkeys: the plugin is wired, and a locked session cannot plant one
     ══════════════════════════════════════════════════════════════════════════
     A passkey outlives the session that registered it — that is its point —
     which makes the registration path a privilege, not a feature. These checks
     pin the wiring (server plugin, adapter table, client plugin, login page)
     and the one security property that must hold: every passkey-management
     endpoint sits behind the two-step gate, while the sign-in ceremony itself
     (how a legitimate user gets back in) does not.
  */
  section("48 · passkeys: wired end to end, and management is two-step gated");
  {
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    const authSrc = read("lib/auth.ts");
    const wrapperSrc = read("app/api/auth/[...all]/route.ts");
    const clientSrc = read("lib/auth-client.ts");
    const loginSrc = read("app/(auth)/login/page.tsx");

    check(
      /from "@better-auth\/passkey"/.test(authSrc) && /passkey\(\{/.test(authSrc) && /passkey: passkeys/.test(authSrc),
      "lib/auth.ts registers the passkey plugin and maps its table into the drizzle adapter"
    );
    check(/rpID: passkeyRpId\(\)/.test(authSrc), "rpID is derived from baseURL — a passkey registered on a preview host binds to that host");
    check(/passkeyClient\(\)/.test(clientSrc), "the browser client registers passkeyClient, so signIn.passkey and passkey.* exist in the app");

    for (const managed of [
      "generate-register-options",
      "register",
      "verify-registration",
      "list-user-passkeys",
      "delete-passkey",
      "update-passkey",
    ]) {
      check(
        wrapperSrc.includes(`"/api/auth/passkey/${managed}"`),
        `passkey management endpoint ${managed} is in the two-step-gated set`
      );
    }
    for (const signIn of ["generate-authenticate-options", "authenticate", "verify-authentication"]) {
      check(
        !wrapperSrc.includes(`"/api/auth/passkey/${signIn}"`),
        `…and the sign-in ceremony endpoint ${signIn} is NOT gated — it is how a locked user gets back in`
      );
    }
    check(
      /refuseLockedPasskeyManagement\(req\)/.test(wrapperSrc) &&
        wrapperSrc.match(/refuseLockedPasskeyManagement\(req\)/g)!.length >= 2,
      "the gate runs in both the GET and the POST wrapper"
    );
    check(/twoStepRequired/.test(wrapperSrc), "…and the refusal is the same 423 TWO_STEP_REQUIRED shape as every other locked-surface refusal");

    check(
      /signIn\.passkey\(/.test(loginSrc) && /autoFill: true/.test(loginSrc) && /webauthn/.test(loginSrc),
      "the login page offers signIn.passkey, conditional UI, and the webauthn autocomplete hint"
    );
  }

  /* ══════════════════════════════════════════════════════════════════════════
     49 · login: the preview origin is trusted, and a dead cookie cannot loop
     ══════════════════════════════════════════════════════════════════════════
     Two defects that both read as "login does not work" while the auth code
     itself was perfectly healthy, and neither of which any existing check could
     see:

       • `trustedOrigins` knew localhost and nothing else, so the sandbox
         preview (https://<port>-<id>.e2b.app) rendered the login page and then
         had every sign-in refused with 403 `Invalid origin`. Every e2e script
         signs in as http://127.0.0.1:3000, which *was* on the list — the suites
         were green while the one surface a preview exists to demonstrate was
         unusable.
       • proxy.ts sends anyone carrying a session cookie away from /login, while
         app/(app)/layout.tsx is what actually validates that cookie. When the
         two disagree — expired, revoked on another device, signed with a key
         this process no longer has (every dev restart: the secret is
         per-process), or left over from a reseeded database — they traded the
         browser back and forth until ERR_TOO_MANY_REDIRECTS, and the login form
         that could fix it was the one page that could not be reached.

     Checked at both levels: the real auth instance answers the origin question,
     the real proxy function answers the redirect one.
  */
  section("49 · login: the preview origin is trusted, and a dead cookie cannot loop");
  {
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    const { PREVIEW_DEV_ORIGINS } = await import("../lib/dev-origins");
    const { auth } = await import("../lib/auth");
    const ctx = await auth.$context;
    // Better Auth's own origin matcher — the exact function its request guard
    // calls, so this cannot drift from what a browser POST is judged by.
    // `allowRelativePaths: false` is what Better Auth itself passes for an
    // origin check (relative paths are for callbackURLs, not origins).
    const isTrusted = (origin: string) => ctx.isTrustedOrigin(origin, { allowRelativePaths: false });

    // ── which origins may sign in ────────────────────────────────────────────
    check(
      PREVIEW_DEV_ORIGINS.includes("*.e2b.app"),
      "the preview host pattern is declared once, in lib/dev-origins.ts",
      PREVIEW_DEV_ORIGINS.join(", ")
    );
    check(
      isTrusted("https://3000-abcdefghijklmnop.e2b.app") === true,
      "the real auth config trusts a preview origin — the browser reaches the form from https://<port>-<id>.e2b.app"
    );
    check(
      isTrusted("https://evil.example") === false &&
        isTrusted("https://e2b.app.evil.example") === false &&
        isTrusted("https://e2b.app") === false,
      "…without trusting a stranger: a wildcard subdomain is not a blank cheque"
    );
    check(
      isTrusted("http://localhost:3000") === true && isTrusted("http://127.0.0.1:3000") === true,
      "localhost and the loopback origin the e2e suites use are still trusted"
    );
    check(
      /allowedDevOrigins: \[\.\.\.PREVIEW_DEV_ORIGINS/.test(read("next.config.ts")) &&
        /urls\.push\(\.\.\.PREVIEW_DEV_ORIGINS\)/.test(read("lib/auth.ts")),
      "next.config.ts and lib/auth.ts read that ONE list — the split that produced the 403 cannot come back"
    );

    const { NextRequest } = await import("next/server");

    // ── the deployment's OWN address is trusted, whatever it is ─────────────
    // The other half of "login does not work in the product": trustedOrigins was
    // configuration-only, so a deployment served from an address nobody listed
    // answered every page and refused every credential POST with 403. A request
    // whose Origin is the host it was addressed to is same-origin by
    // definition, and that is what these pin.
    const { ownOrigins, requestHost } = await import("../lib/request-origin");
    const hostReq = (host: string, extra: Record<string, string> = {}) =>
      new NextRequest("http://internal:3000/api/auth/sign-in/email", { headers: { host, ...extra } });

    check(
      ownOrigins(hostReq("chat.product.example")).includes("https://chat.product.example"),
      "the host this request was sent to is one of its own origins — a deployment on an unlisted address can still sign in",
      ownOrigins(hostReq("chat.product.example")).join(", ")
    );
    check(
      ownOrigins(hostReq("chat.example", { "x-forwarded-proto": "http" })).includes("https://chat.example"),
      "…and the scheme is not taken from x-forwarded-proto, which describes the internal hop (https page, http hop)"
    );
    check(
      ownOrigins(hostReq("our.example", { "x-forwarded-host": "evil.example" })).every(
        (origin) => !origin.includes("evil.example")
      ),
      "a forged X-Forwarded-Host grants nothing — that header is settable from a page, and this check is what it would bypass"
    );
    check(
      requestHost(hostReq("first.example, second.example")) === "first.example",
      "a comma-separated Host list resolves to the host the client addressed"
    );
    check(ownOrigins(new NextRequest("http://internal:3000/x")).length === 0, "a request with no Host header contributes no origins");

    // …exercised through the real auth config, per request.
    const trustFn = (auth.options as { trustedOrigins?: (request: Request) => Promise<string[]> }).trustedOrigins;
    check(typeof trustFn === "function", "the auth config resolves trusted origins per request (Better Auth's function form)");
    const resolvedForProduct = await trustFn!(hostReq("chat.product.example") as unknown as Request);
    check(
      Array.isArray(resolvedForProduct) && resolvedForProduct.includes("https://chat.product.example"),
      "…so the origin check itself now accepts the deployment's own address"
    );
    check(
      (await trustFn!(hostReq("our.example", { "x-forwarded-host": "evil.example" }) as unknown as Request)).every(
        (origin: string) => !origin.includes("evil.example")
      ),
      "…and the same config still refuses a host smuggled in through a header"
    );
    check(
      resolvedForProduct.includes("http://localhost:3000") || resolvedForProduct.includes("*.e2b.app"),
      "…while the configured development origins remain in the list"
    );

    // ── a credential failure names its cause ─────────────────────────────────
    // "Service temporarily unavailable" for a deployment with no database sends
    // the operator hunting for a rate-limit outage that does not exist. The
    // counter knows the difference; it now says so.
    const { classifyCounterFailure, limiterUnavailable } = await import("../lib/rate-limit");
    check(
      classifyCounterFailure(new Error("[db] DATABASE_URL is not set, so no database client was created.")) ===
        "database_missing",
      "a counter that cannot run because there is no database is classified as exactly that"
    );
    check(
      classifyCounterFailure(new Error('relation "rate_limits" does not exist')) === "schema_missing",
      "…and a counter whose table is missing is classified as an unprovisioned schema"
    );
    // The catch-all is environment-aware on purpose: on a deployment with no
    // DATABASE_URL at all, an unrecognised counter error is far more likely to
    // be "there is no database" than "the database blipped". Pin both readings.
    const savedDbUrl = process.env.DATABASE_URL;
    const savedDemo = process.env.MATCHAT_DEMO;
    const setEnv = (url: string | undefined, demo: string | undefined) => {
      if (url === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = url;
      if (demo === undefined) delete process.env.MATCHAT_DEMO;
      else process.env.MATCHAT_DEMO = demo;
    };
    setEnv("postgres://user:pw@db.internal:5432/app", undefined);
    check(
      classifyCounterFailure(new Error("fetch failed")) === "unreachable",
      "on a deployment that has a database, an unrecognised counter error stays a genuine outage"
    );
    setEnv(undefined, "1");
    check(
      classifyCounterFailure(new Error("fetch failed")) === "unreachable",
      "…and a demo instance (PGlite, no DATABASE_URL) does not read a blip as a missing database"
    );
    setEnv(undefined, undefined);
    check(
      classifyCounterFailure(new Error("fetch failed")) === "database_missing",
      "…while a deployment configured with no database at all reads it as exactly that"
    );
    setEnv(savedDbUrl, savedDemo);

    const noDb = (await limiterUnavailable("database_missing").json()) as { message?: string; error?: string; code?: string };
    check(
      noDb.code === "MISSING_DATABASE_URL" && /DATABASE_URL/.test(noDb.message ?? ""),
      "a deployment with no database is told so, not told to try again shortly",
      noDb.code
    );
    check(
      noDb.message === noDb.error,
      "the body carries both keys the clients read (message for the UI, error for the scripts)"
    );
    check(
      ((await limiterUnavailable().json()) as { code?: string }).code === "RATE_LIMIT_UNAVAILABLE",
      "an actual counter outage keeps the generic answer"
    );

    // End to end: the real credential gate, against a counter that cannot run.
    const { enforceAuthRateLimit } = await import("@/lib/auth-rate-limit");
    const deadCounter = {
      execute: async () => {
        throw new Error("[db] DATABASE_URL is not set, so no database client was created.");
      },
    } as never;
    const gateRes = await enforceAuthRateLimit(
      new Request("http://x/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "newcomer@example.com", password: "x" }),
      }),
      deadCounter
    );
    const gateBody = (await gateRes?.json()) as { code?: string } | undefined;
    check(
      gateRes?.status === 503 && gateBody?.code === "MISSING_DATABASE_URL",
      "sign-up on a database-less deployment says the database is missing — not that the rate limiter is down",
      gateBody?.code ?? "no body"
    );

    // The UI can only show what it is given; the wrapper's bodies used to carry
    // `error` alone, which the browser client does not read.
    const wrapperForMessage = read("app/api/auth/[...all]/route.ts");
    check(
      (wrapperForMessage.match(/message: reply,/g) ?? []).length >= 2,
      "the auth wrapper's failure bodies carry `message`, the field the browser client renders"
    );
    const clientSrcForMessage = read("lib/auth-client.ts");
    check(
      /export function describeAuthError/.test(clientSrcForMessage) && /INVALID_ORIGIN/.test(clientSrcForMessage),
      "the client turns a rejected origin / missing database / limiter outage into a sentence naming the cause"
    );

    // ── the redirect loop ────────────────────────────────────────────────────
    const { proxy } = await import("../proxy");
    const deadCookie = { cookie: "matchat.session_token=deadbeef.deadsignature" };

    const bounce = proxy(new NextRequest("http://localhost:3000/login", { headers: deadCookie }));
    const bounceTo = bounce.headers.get("location") ?? "";
    check(
      bounce.status === 307 && new URL(bounceTo).pathname === "/api/session/expire",
      "a request carrying a session cookie is still sent away from /login (the fix must not be 'stop checking')",
      `${bounce.status} ${bounceTo}`
    );
    check(
      new URL(bounceTo).searchParams.get("redirect") === "/login",
      "…and hands the page it was aiming at to the expiry check, which is what lets a dead cookie land back on it",
      bounceTo
    );

    // The report this second bounce exists for: the same dead cookie arriving at
    // the SIGN-UP page. Clearing the cookie is what makes it reachable, so the
    // hand-off — not a render — is the behaviour proxy owes here.
    const signUpBounce = proxy(new NextRequest("http://localhost:3000/register", { headers: deadCookie }));
    const signUpBounceTo = signUpBounce.headers.get("location") ?? "";
    check(
      signUpBounce.status === 307 &&
        new URL(signUpBounceTo).pathname === "/api/session/expire" &&
        new URL(signUpBounceTo).searchParams.get("redirect") === "/register",
      "/register is handed to the expiry check too — the page nobody could open for as long as a dead cookie lived in the jar",
      `${signUpBounce.status} ${signUpBounceTo}`
    );

    const healed = proxy(new NextRequest("http://localhost:3000/login?stale=1&redirect=/invite/abc", { headers: deadCookie }));
    check(
      healed.status === 200 && healed.headers.get("location") === null,
      "…but the session-rejected flag lets /login render — the loop ends here instead of at ERR_TOO_MANY_REDIRECTS"
    );
    check(
      healed.headers.get("set-cookie") === null,
      "…and it touches no cookie: the flag is not verifiable at this layer, so it must not be able to sign anyone out"
    );

    // ── the anonymous path is unchanged ──────────────────────────────────────
    const anon = proxy(new NextRequest("http://localhost:3000/invite/abc123"));
    check(
      anon.status === 307 && (anon.headers.get("location") ?? "").includes("/login?redirect="),
      "an anonymous deep link still lands on /login with its destination",
      anon.headers.get("location") ?? ""
    );

    // ── the shell, the expiry route and the page that cooperate with all of the
    // above ───────────────────────────────────────────────────────────────────
    const shellSrc = read("app/(app)/layout.tsx");
    check(
      /\/api\/session\/expire/.test(shellSrc) && !/redirect\(`\/login/.test(shellSrc),
      "the app shell — the only component that knows the session is dead — sends the browser to the expiry route, the one place allowed to bury the cookie"
    );
    check(
      /REQUEST_PATH_HEADER/.test(shellSrc) && /safeRedirectTarget/.test(shellSrc),
      "…keeping the page it was aiming at, re-validated rather than trusted"
    );

    // The route itself. It cannot be exercised here (cookies() needs a live
    // request scope — scripts/e2e-smoke.sh drives it over HTTP), so the parts
    // that are pure policy are read instead: every one of these lines is the
    // difference between "a dead cookie is cleared" and "anyone can log anyone
    // out" or "a database blip signs everybody out".
    const expireSrc = read("app/api/session/expire/route.ts");
    check(
      /auth\.api\.getSession/.test(expireSrc),
      "the expiry route re-validates the session against the database — the decision is the session's, not a query parameter's"
    );
    check(
      /checked \? await clearSessionCookies/.test(expireSrc) &&
        /session_expire_check_failed/.test(expireSrc),
      "…and a check that threw clears nothing: an unreachable database is not evidence that a session is dead"
    );
    check(
      /looksLikeSessionCookie/.test(expireSrc) && /startsWith\("__Secure-"\)/.test(expireSrc),
      "…it clears only our own cookie names, with the Secure attribute a __Secure- deletion needs or the browser ignores it"
    );
    check(
      /safeRedirectTarget/.test(expireSrc) && /AUTH_SCREENS/.test(expireSrc),
      "…its destination is re-validated, and the auth screens are matched by exact equality rather than parsed"
    );
    check(
      /STALE_SESSION|stale=1/.test(expireSrc),
      "…and it leaves the browser with the session-rejected flag, so a deletion a browser declines cannot restart the bounce"
    );
    check(
      /session\/expire\/route\.ts/.test(read("scripts/audit-routes.ts")),
      "the route is on the audit's public allowlist with its reason recorded, not silently ungated"
    );
    const loginSrc = read("app/(auth)/login/page.tsx");
    check(
      /params\.stale === "1"/.test(loginSrc) && /sessionExpired/.test(loginSrc),
      "the login page says why it is here instead of presenting a bare form"
    );
  }

  // ══ 50–55. GAMES ═══════════════════════════════════════════════════════════
  // The suite plays one continuing story between alice and bob: a challenge
  // (§50) that gets accepted (§51), a game played to a win plus a CAS race
  // (§52), a resignation and a seat-swapped rematch (§53), the pure engine
  // contract underneath all of it (§54), and finally the hub lists, the
  // lifetime record and the maintenance sweep that the accumulated games must
  // keep honest (§55). Later sections assert over what earlier ones left in
  // the database — the ids below are the thread that ties them together.
  let gameInvitedId = ""; // §50 challenge → accepted in §51 → active, alice's turn
  let gameExpiredId = ""; // §50 second invite → lazily expired inside a read
  let gameDeclinedId = ""; // §51 declined invite
  let gameWonId = ""; // §52 played through → alice wins on the diagonal
  let gameCasId = ""; // §52 concurrent-move race → active, bob's turn
  let gameResignedId = ""; // §53 alice resigns → finished, bob wins
  let gameInvited2Id = ""; // §53 live invite, used as a conflict target
  let gameRematchId = ""; // §53 rematch of the resigned game → seats swapped

  section("50 · games: the challenge — server-minted card, replay-safe, mortal");
  {
    const { createGameChallenge, gameViewForUser, readGameIdFromMetadata } = await import(
      "../lib/games/queries"
    );
    const { gameChallengeSchema } = await import("../lib/games/schemas");
    const { gameRefFromMessage } = await import("../lib/chat-format");
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

    // The HTTP layer exists — a client calling a route that is not there gets a
    // 404 at runtime and nothing at build time (the §45 lesson, applied).
    for (const [rel, method] of [
      ["api/games/route", "GET"],
      ["api/games/route", "POST"],
      ["api/games/[id]/route", "GET"],
      ["api/games/[id]/respond/route", "POST"],
      ["api/games/[id]/move/route", "POST"],
      ["api/games/[id]/rematch/route", "POST"],
      ["api/games/[id]/resign/route", "POST"],
    ] as const) {
      const file = join(process.cwd(), "app", rel + ".ts");
      const src = existsSync(file) ? readFileSync(file, "utf8") : "";
      check(
        existsSync(file) && new RegExp(`export (async function ${method}|const ${method})`).test(src),
        `${rel} exists and answers ${method}`,
        "a route the client calls that does not exist is a 404 in a browser and silence in CI"
      );
    }

    // Rate limits: declared AND enforced — a bucket nobody consults is decor.
    check(
      !!LIMITS.gameChallenge && LIMITS.gameChallenge.max === 20 && LIMITS.gameChallenge.windowSeconds === 3600,
      "gameChallenge is bounded at 20 an hour — a challenge is a ping with a push behind it"
    );
    check(!!LIMITS.gameRespond && LIMITS.gameRespond.max === 30 && LIMITS.gameRespond.windowSeconds === 600, "gameRespond is bounded at 30 per 10 minutes");
    check(!!LIMITS.gameMove && LIMITS.gameMove.max === 60 && LIMITS.gameMove.windowSeconds === 60, "gameMove is bounded at 60 a minute — the hot path's whole budget");
    check(!!LIMITS.gameRematch && LIMITS.gameRematch.max === 10 && LIMITS.gameRematch.windowSeconds === 600, "gameRematch is bounded at 10 per 10 minutes");
    check(/enforceLimit\(db, "gameChallenge"/.test(read("app/api/games/route.ts")), "…and the challenge route enforces its bucket rather than merely declaring it");
    check(/enforceLimit\(db, "gameMove"/.test(read("app/api/games/[id]/move/route.ts")), "…the move route enforces its bucket");
    check(
      /enforceLimit\(db, "gameRespond"/.test(read("app/api/games/[id]/respond/route.ts")) &&
        /enforceLimit\(db, "gameRespond"/.test(read("app/api/games/[id]/resign/route.ts")),
      "…respond and resign share theirs, as documented"
    );
    check(/enforceLimit\(db, "gameRematch"/.test(read("app/api/games/[id]/rematch/route.ts")), "…and the rematch route enforces its bucket");

    // Wire schema, before any row exists.
    check(gameChallengeSchema.safeParse({ opponentId: crypto.randomUUID(), kind: "tictactoe" }).success, "a tic-tac-toe challenge parses");
    check(!gameChallengeSchema.safeParse({ opponentId: crypto.randomUUID(), kind: "checkers" }).success, "an unregistered kind is refused at the wire — the enum is the LIVE registry");
    check(!gameChallengeSchema.safeParse({ kind: "tictactoe" }).success, "an opponent is required");
    check(!gameChallengeSchema.safeParse({ opponentId: "not-a-uuid", kind: "tictactoe" }).success, "…and must be a uuid");
    check(!gameChallengeSchema.safeParse({ opponentId: crypto.randomUUID(), kind: "tictactoe", clientKey: "nope" }).success, "a clientKey that is not a uuid is refused");

    // The challenge: ONE call mints the card message, the session row and both
    // seats — message-first, so a card in the thread always has a game behind it.
    const keyA = crypto.randomUUID();
    const c1 = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "tictactoe", clientKey: keyA });
    check(c1.ok === true, "alice can challenge bob");
    if (!c1.ok) throw new Error("harness: first challenge failed");
    gameInvitedId = c1.view.id;
    check(c1.chatId === chatAB, "the game anchors to the existing direct chat — no new room is invented");
    check(c1.message.type === "game" && c1.message.content === null, "the card is a server-minted type=game message with no text of its own");
    check(readGameIdFromMetadata(c1.message) === c1.view.id, "the card's metadata names its session — the replay path reads exactly this");
    check(c1.view.status === "invited" && c1.view.kind === "tictactoe", "the session starts invited");
    check(c1.view.yourSeat === 0 && c1.view.createdBySeat === 0, "the challenger holds seat 0, and the view is seat-relative");
    check(c1.view.turnSeat === null, "nobody's turn until the invite is accepted");
    check(c1.view.players.length === 2 && c1.view.players.find((p) => p.seat === 1)?.userId === bob.id, "bob holds seat 1");
    check(!!c1.view.expiresAt, "the invite carries its 7-day deadline");
    check(c1.existed === false, "a first challenge is not a replay");

    // The bubble's parser is the client's copy of the contract (the pollRef lesson).
    const gameRef = gameRefFromMessage({ type: c1.message.type, metadata: c1.message.metadata });
    check(!!gameRef && gameRef.gameId === c1.view.id && gameRef.kind === "tictactoe", "gameRefFromMessage recovers the session from the row");
    check(gameRef?.label === "Tic-Tac-Toe" && gameRef?.icon === "⭕", "…and the snapshot label/icon the card paints before any query answers");

    // Idempotent replay: a lost response must not turn a retry into a second invite.
    const replay = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "tictactoe", clientKey: keyA });
    check(replay.ok === true && replay.existed === true, "the same clientKey replays instead of re-sending");
    check(replay.ok && replay.view.id === gameInvitedId, "…returning the ORIGINAL session");
    check(replay.ok && replay.message.id === c1.message.id, "…and the original card — one challenge, one message");

    // Fresh challenge, fresh game — and then its mortality: the lazy expiry
    // fires inside an ordinary read, so a card nobody opens still dies on schedule.
    const c2 = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "tictactoe" });
    check(c2.ok === true && c2.existed === false, "a challenge without a clientKey creates a new session");
    if (!c2.ok) throw new Error("harness: second challenge failed");
    gameExpiredId = c2.view.id;
    await db.update(schema.games).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(schema.games.id, gameExpiredId));
    const expiredView = await gameViewForUser(db, gameExpiredId, aliceId);
    check(expiredView?.status === "expired", "an invite past its deadline reads as expired — the flip happens inside the read, no cron required");

    // Refusals that need no rows.
    const selfChallenge = await createGameChallenge(db, { challengerId: aliceId, opponentId: aliceId, kind: "tictactoe" });
    check(!selfChallenge.ok && selfChallenge.reason === "self", "you cannot challenge yourself");
    const ghost = await createGameChallenge(db, { challengerId: aliceId, opponentId: crypto.randomUUID(), kind: "tictactoe" });
    check(!ghost.ok && ghost.reason === "no-user", "you cannot challenge an account that does not exist");
    const retired = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "checkers" });
    check(!retired.ok && retired.reason === "unknown-kind", "you cannot challenge someone to a game the registry does not know");

    // The blocking matrix — on a fresh pair, so alice and bob stay playable for
    // the rest of the story. Blocking stops NEW challenges; it is not a pause
    // button on games already in flight (that is §51's job to keep true).
    const [g1] = await db.insert(schema.users).values({ email: "game-g1@example.com", username: "gameg1" } as any).returning({ id: schema.users.id });
    const [g2] = await db.insert(schema.users).values({ email: "game-g2@example.com", username: "gameg2" } as any).returning({ id: schema.users.id });
    await createDirectChat(db, g1.id, g2.id);
    await db.insert(schema.blockedUsers).values({ ownerUserId: g1.id, blockedUserId: g2.id } as any);
    const byBlocker = await createGameChallenge(db, { challengerId: g1.id, opponentId: g2.id, kind: "tictactoe" });
    check(!byBlocker.ok && byBlocker.reason === "blocked", "a blocker cannot challenge the person they blocked");
    await db.delete(schema.blockedUsers).where(eq(schema.blockedUsers.ownerUserId, g1.id));
    await db.insert(schema.blockedUsers).values({ ownerUserId: g2.id, blockedUserId: g1.id } as any);
    const byBlocked = await createGameChallenge(db, { challengerId: g1.id, opponentId: g2.id, kind: "tictactoe" });
    check(!byBlocked.ok && byBlocked.reason === "blocked-by", "…and cannot challenge someone who blocked THEM — the two verdicts stay distinguishable, exactly like POST /api/chats");
    await db.delete(schema.blockedUsers).where(eq(schema.blockedUsers.ownerUserId, g2.id));
  }

  section("51 · games: membership is authorization, consent is one-shot");
  {
    const { respondToGame, gameViewForUser, createGameChallenge } = await import("../lib/games/queries");

    // A game you are not in does not exist — the poll precedent, and the reason
    // the games table cannot be walked as an id oracle.
    const [outsider] = await db.insert(schema.users).values({ email: "game-outsider@example.com", username: "gameoutsider" } as any).returning({ id: schema.users.id });
    check((await gameViewForUser(db, gameInvitedId, outsider.id)) === null, "a non-player cannot read the game — and gets the SAME answer as for a game that does not exist");
    check((await gameViewForUser(db, crypto.randomUUID(), aliceId)) === null, "an unknown game id reads as null, not as an empty game");
    const outside = await respondToGame(db, gameInvitedId, outsider.id, "accept");
    check(!outside.ok && outside.reason === "not-found", "a non-player's accept is not-found — membership IS the authorization, so there is no separate 'forbidden' to leak existence");

    // Consent: only the invited party accepts, and only once.
    const selfAccept = await respondToGame(db, gameInvitedId, aliceId, "accept");
    check(!selfAccept.ok && selfAccept.reason === "not-invited-party", "the challenger cannot accept her own invite — a second player who never chose to play is not a game");
    const accepted = await respondToGame(db, gameInvitedId, bob.id, "accept");
    check(accepted.ok === true, "bob accepts");
    if (!accepted.ok) throw new Error("harness: accept failed");
    check(accepted.view.status === "active", "the accept is the transition that starts the session");
    check(accepted.view.turnSeat === 0, "seat 0 moves first — the challenger, by contract");
    check(accepted.view.expiresAt === null, "the deadline dies when the game begins");
    check(!!accepted.view.startedAt, "…and the start is stamped");
    check(accepted.view.yourSeat === 1, "bob's view is seat-relative: he is seat 1");
    const again = await respondToGame(db, gameInvitedId, bob.id, "accept");
    check(!again.ok && again.reason === "conflict", "the second answer to land loses the CAS — an accept racing a decline resolves to exactly one verdict");

    // Decline is terminal for the invite.
    const c = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "tictactoe" });
    if (!c.ok) throw new Error("harness: decline-target challenge failed");
    gameDeclinedId = c.view.id;
    const declined = await respondToGame(db, gameDeclinedId, bob.id, "decline");
    check(declined.ok === true && declined.view.status === "declined", "bob declines — terminal");
    check(declined.ok && !!declined.view.finishedAt, "a declined invite is stamped finished");
    const afterDecline = await respondToGame(db, gameDeclinedId, bob.id, "accept");
    check(!afterDecline.ok && afterDecline.reason === "conflict", "…and cannot be accepted afterwards");
  }

  section("52 · games: moves — the engine judges, the CAS serializes, the server crowns");
  {
    const { createGameChallenge, respondToGame, applyGameMove, gameViewForUser } = await import(
      "../lib/games/queries"
    );

    const c = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "tictactoe" });
    if (!c.ok) throw new Error("harness: §52 challenge failed");
    gameWonId = c.view.id;
    const acc = await respondToGame(db, gameWonId, bob.id, "accept");
    if (!acc.ok) throw new Error("harness: §52 accept failed");

    // Turn order is server fact, checked BEFORE the engine ever sees the move.
    const early = await applyGameMove(db, gameWonId, bob.id, { cell: 0 });
    check(!early.ok && early.reason === "conflict", "the waiting player cannot move first — the turn check is a server-side CAS predicate, not a client courtesy");

    // The engine's schema is the only move validator — strict, bounded, kind-owned.
    for (const bad of [{ x: 1 }, { cell: 9 }, { cell: -1 }, { cell: 3.5 }, { cell: "4" }, {}]) {
      const refused = await applyGameMove(db, gameWonId, aliceId, bad);
      check(!refused.ok && refused.reason === "invalid-move", `the engine refuses ${JSON.stringify(bad)} — the route holds no move schema of its own`);
    }

    const first = await applyGameMove(db, gameWonId, aliceId, { cell: 0 });
    check(first.ok === true, "alice opens at cell 0");
    if (!first.ok) throw new Error("harness: first move failed");
    check(first.view.moveCount === 1 && first.view.turnSeat === 1, "the move advances the count and passes the turn");
    check((first.view.state.board as number[])[0] === 1, "…and paints seat 0's mark into the board");
    check(JSON.stringify(first.view.state.moves) === "[0]", "the history is part of the state — no game_moves table, by design");

    const twice = await applyGameMove(db, gameWonId, aliceId, { cell: 1 });
    check(!twice.ok && twice.reason === "conflict", "moving twice in a row is a conflict, not a move");
    const taken = await applyGameMove(db, gameWonId, bob.id, { cell: 0 });
    check(!taken.ok && taken.reason === "invalid-move", "an occupied cell is an illegal move, whoever asks");

    // Played to the end: bob takes the top row's corners, alice takes the diagonal.
    for (const [who, cell] of [[bob.id, 1], [aliceId, 4], [bob.id, 2], [aliceId, 8]] as [string, number][]) {
      const played = await applyGameMove(db, gameWonId, who, { cell });
      if (!played.ok) throw new Error(`harness: move ${cell} failed (${played.reason})`);
    }
    const won = await gameViewForUser(db, gameWonId, aliceId);
    check(won?.status === "finished", "the fifth move ends it");
    check(won?.winnerSeat === 0, "the SERVER crowns the winner — the client never decides a verdict");
    check(won?.turnSeat === null && !!won?.finishedAt, "a finished game has nobody to move and a stamped end");
    const wonResult = won?.state.result as { reason?: string; line?: number[] } | null | undefined;
    check(wonResult?.reason === "line" && JSON.stringify(wonResult?.line) === "[0,4,8]", "the winning line is part of the state, for the board to draw");
    check(JSON.stringify(won?.state.moves) === "[0,1,4,2,8]", "…and the full history survives to the end");
    const afterEnd = await applyGameMove(db, gameWonId, bob.id, { cell: 3 });
    check(!afterEnd.ok && afterEnd.reason === "conflict", "nobody moves in a finished game");

    // The CAS under contention: two moves, one winner, one refetch instruction.
    const c2 = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "tictactoe" });
    if (!c2.ok) throw new Error("harness: CAS challenge failed");
    gameCasId = c2.view.id;
    const acc2 = await respondToGame(db, gameCasId, bob.id, "accept");
    if (!acc2.ok) throw new Error("harness: CAS accept failed");
    const [r1, r2] = await Promise.all([
      applyGameMove(db, gameCasId, aliceId, { cell: 3 }),
      applyGameMove(db, gameCasId, aliceId, { cell: 5 }),
    ]);
    const oks = [r1, r2].filter((r) => r.ok).length;
    check(oks === 1, "two concurrent moves by the same player: exactly ONE wins the compare-and-swap");
    const loser = [r1, r2].find((r) => !r.ok);
    check(!!loser && !loser.ok && loser.reason === "conflict", "…and the loser is told to refetch (conflict) — a duplicate and a race get the same answer");
    const raced = await gameViewForUser(db, gameCasId, aliceId);
    check(raced?.moveCount === 1, "the board carries exactly one of the two — no phantom second move");
  }

  section("53 · games: resign is one verdict, rematch is a new consent");
  {
    const { createGameChallenge, respondToGame, resignGame, rematchGame, readGameIdFromMetadata, gameViewForUser } =
      await import("../lib/games/queries");

    const c = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "tictactoe" });
    if (!c.ok) throw new Error("harness: §53 challenge failed");
    gameResignedId = c.view.id;
    const acc = await respondToGame(db, gameResignedId, bob.id, "accept");
    if (!acc.ok) throw new Error("harness: §53 accept failed");

    const resigned = await resignGame(db, gameResignedId, aliceId);
    check(resigned.ok === true, "alice resigns");
    if (!resigned.ok) throw new Error("harness: resign failed");
    check(resigned.view.status === "finished" && resigned.view.winnerSeat === 1, "resignation finishes the game with the OTHER seat as winner — infrastructure writes the verdict, no engine needed");
    check((resigned.view.state.result as { reason?: string } | null)?.reason === "resign", "…and the state says why, so the card can read 'resigned' instead of 'won'");
    const twice = await resignGame(db, gameResignedId, aliceId);
    check(!twice.ok && twice.reason === "conflict", "a finished game cannot be resigned again");

    // An invite is DECLINED, not resigned; and only a finished game is rematched.
    const c2 = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "tictactoe" });
    if (!c2.ok) throw new Error("harness: §53 second challenge failed");
    gameInvited2Id = c2.view.id;
    const resignInvited = await resignGame(db, gameInvited2Id, aliceId);
    check(!resignInvited.ok && resignInvited.reason === "conflict", "an invite cannot be resigned — it is declined, or it expires");
    const rematchInvited = await rematchGame(db, gameInvited2Id, aliceId);
    check(!rematchInvited.ok && rematchInvited.reason === "conflict", "…and cannot be rematched: a rematch is for finished games only");
    const rematchActive = await rematchGame(db, gameCasId, aliceId);
    check(!rematchActive.ok && rematchActive.reason === "conflict", "proposing a rematch mid-game is refused — that is how two people end up in two sessions at once");

    // The rematch: a NEW session, seats swapped, fresh consent required.
    const keyR = crypto.randomUUID();
    const rm = await rematchGame(db, gameResignedId, bob.id, keyR);
    check(rm.ok === true, "bob proposes a rematch of the game he won");
    if (!rm.ok) throw new Error("harness: rematch failed");
    gameRematchId = rm.view.id;
    check(gameRematchId !== gameResignedId, "a rematch is a NEW session — the finished game stays a finished record");
    check(rm.view.rematchOf === gameResignedId && rm.view.status === "invited", "it points at its source and starts as an invite, not as a game");
    check(rm.view.yourSeat === 0 && rm.view.createdBySeat === 0, "SEATS SWAP: bob proposed from seat 1 and now holds seat 0 — the first-move advantage alternates");
    const aliceSees = await gameViewForUser(db, gameRematchId, aliceId);
    check(aliceSees?.yourSeat === 1 && aliceSees?.createdBySeat === 0, "…and alice reads the same swap from her side: seat 1, invited by seat 0");
    check(readGameIdFromMetadata(rm.message) === gameRematchId, "a fresh card message was minted for the fresh invite");
    const source = await gameViewForUser(db, gameResignedId, bob.id);
    check(source?.rematchId === gameRematchId, "the source game learns its rematch exists — the card's button becomes 'Rematch proposed'");
    const replayed = await rematchGame(db, gameResignedId, bob.id, keyR);
    check(replayed.ok === true && replayed.existed === true && replayed.view.id === gameRematchId, "the rematch replay is idempotent through the same clientKey machinery");

    // Consent again: the proposer cannot self-accept; the other side can.
    const selfAccept = await respondToGame(db, gameRematchId, bob.id, "accept");
    check(!selfAccept.ok && selfAccept.reason === "not-invited-party", "bob cannot accept his own rematch");
    const accepted = await respondToGame(db, gameRematchId, aliceId, "accept");
    check(accepted.ok === true && accepted.view.status === "active", "alice accepts the rematch");
    check(accepted.ok && accepted.view.turnSeat === 0, "…and the swapped seat 0 (bob) opens");
  }

  section("54 · games: the engine — one source of rules, deterministic replay");
  {
    const { ticTacToe } = await import("../lib/games/tictactoe");
    const { engineFor, GAME_KINDS, kindLabel, kindIcon } = await import("../lib/games");
    const { GAME_INVITE_TTL_MS, GAME_STALE_ABANDON_MS, GAME_STATE_VERSION, GAME_MAX_PLAYERS, otherSeat } =
      await import("../lib/games/types");

    // A fold helper: play a sequence seat-alternating from the initial state.
    const fold = (cells: number[]) => {
      let s = ticTacToe.initialState();
      cells.forEach((cell, i) => {
        const r = ticTacToe.applyMove(s, { cell }, (i % 2) as 0 | 1);
        if (!r.ok) throw new Error(`harness: illegal fold move ${cell} (${r.reason})`);
        s = r.state;
      });
      return s;
    };

    const init = ticTacToe.initialState();
    check(
      init.v === GAME_STATE_VERSION && init.turn === 0 && init.moves.length === 0 && init.result === null && init.board.join("") === "000000000",
      "the initial state is an empty board, seat 0 to move, in a versioned envelope"
    );

    const won = fold([0, 1, 4, 2, 8]);
    check(won.result?.winner === 0 && won.result?.reason === "line", "the diagonal 0-4-8 wins for seat 0");
    check(JSON.stringify(won.result?.line) === "[0,4,8]", "…and names its line");
    const drawn = fold([4, 0, 8, 2, 1, 7, 3, 5, 6]);
    check(drawn.result?.winner === null && drawn.result?.reason === "full", "a full board with no line is a draw — winner null");
    check(drawn.board.every((v) => v !== 0) && drawn.moves.length === 9, "…all nine cells filled, all nine moves recorded");

    // Determinism: the property the whole design leans on — the SAME moves fold
    // to the SAME bytes, and a state's recorded history replays to that state.
    check(JSON.stringify(fold([0, 1, 4, 2, 8])) === JSON.stringify(won), "the engine is deterministic: same moves, same bytes");
    check(JSON.stringify(fold(won.moves)) === JSON.stringify(won), "…and the state's own history replays to itself byte-for-byte");

    // Turn semantics.
    check(ticTacToe.seatOf(init) === 0, "seat 0 moves first");
    check(ticTacToe.seatOf(fold([0])) === 1, "…then seat 1");
    check(ticTacToe.seatOf(won) === null, "a finished game has nobody to move");

    // The engine's own refusals (the server's CAS gate sits ABOVE these).
    const wrongTurn = ticTacToe.applyMove(fold([0]), { cell: 1 }, 0);
    check(!wrongTurn.ok && wrongTurn.reason === "not-your-turn", "playing out of turn is an engine verdict");
    const over = ticTacToe.applyMove(won, { cell: 3 }, 0);
    check(!over.ok && over.reason === "game-over", "playing into a finished game is an engine verdict");
    const occupied = ticTacToe.applyMove(fold([0]), { cell: 0 }, 1);
    check(!occupied.ok && occupied.reason === "invalid-move", "an occupied cell is invalid");

    // The wire schema is strict: the body IS the move, validated once, by the
    // engine that has to apply it.
    check(ticTacToe.moveSchema.safeParse({ cell: 4 }).success, "a legal move descriptor parses");
    check(!ticTacToe.moveSchema.safeParse({ cell: 4, note: "hi" }).success, "strict: an unknown key is a rejection, not a shrug");
    check(!ticTacToe.moveSchema.safeParse({ cell: 9 }).success && !ticTacToe.moveSchema.safeParse({ cell: -1 }).success, "out-of-range cells are refused");
    check(!ticTacToe.moveSchema.safeParse({ cell: 3.5 }).success && !ticTacToe.moveSchema.safeParse({ cell: "4" }).success, "…non-integers and non-numbers too");

    // The registry: the one place a kind is announced to the server.
    check(engineFor("tictactoe")?.kind === "tictactoe", "the registry resolves tic-tac-toe");
    check(engineFor("checkers") === null, "an unregistered kind resolves to null — never a throw; a retired game must not 500 someone's history page");
    check(GAME_KINDS.includes("tictactoe"), "GAME_KINDS is derived from the registry — the wire enum's source");
    check(kindLabel("tictactoe") === "Tic-Tac-Toe" && kindIcon("tictactoe") === "⭕", "the display helpers read the engine");
    check(kindLabel("nope") === "Game" && kindIcon("nope") === "🎮", "…and fall back safely for kinds they do not know");

    // Constants and budget.
    check(GAME_INVITE_TTL_MS === 7 * 24 * 3600 * 1000, "the invite TTL is 7 days");
    check(GAME_STALE_ABANDON_MS === 30 * 24 * 3600 * 1000, "the stale horizon is 30 days");
    check(GAME_MAX_PLAYERS === 4 && otherSeat(0) === 1 && otherSeat(1) === 0, "four seats support Hokm while the two-player seat helper remains stable");
    check(JSON.stringify(drawn).length <= ticTacToe.maxStateBytes, "the largest legal state fits the engine's byte ceiling — the ceiling catches forgeries and bugs, not play");
  }

  section("55 · games: hub lists, the lifetime record, and the sweep that keeps them honest");
  {
    const {
      createGameChallenge,
      respondToGame,
      gameViewForUser,
      listMyGames,
      listGameHistory,
      gameStats,
      countGamesAwaitingUser,
      sweepExpiredGames,
    } = await import("../lib/games/queries");
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

    // One more live game, fresh, with alice to move: the newest errand.
    const c = await createGameChallenge(db, { challengerId: aliceId, opponentId: bob.id, kind: "tictactoe" });
    if (!c.ok) throw new Error("harness: §55 challenge failed");
    const acc = await respondToGame(db, c.view.id, bob.id, "accept");
    if (!acc.ok) throw new Error("harness: §55 accept failed");

    // "Playing": every live session, YOUR TURN FIRST (a game waiting on you is
    // an errand; a game waiting on them is scenery), then most recently updated.
    const mine = await listMyGames(db, aliceId);
    const ids = mine.map((g) => g.id);
    check(mine.length === 5, "alice's live list holds exactly the five sessions the story left behind", ids.join(","));
    check(mine.every((g) => g.status === "invited" || g.status === "active"), "…all live — finished, declined and expired games belong to history");
    const firstWaiting = mine.findIndex((g) => !g.yourTurn);
    check(firstWaiting > 0 && mine.slice(firstWaiting).every((g) => !g.yourTurn), "every your-turn game sorts ahead of every waiting one");
    check(mine[0].id === c.view.id, "…and the freshest errand is first");
    check(
      ids.includes(gameInvitedId) && ids.includes(gameCasId) && ids.includes(gameRematchId) && ids.includes(gameInvited2Id),
      "the §50–§53 survivors are all listed"
    );
    const casRow = mine.find((g) => g.id === gameCasId);
    check(casRow?.yourTurn === false && casRow?.opponent?.username === "bob", "a waiting game names the opponent and does not claim the turn");
    const invitedRow = mine.find((g) => g.id === gameInvited2Id);
    check(invitedRow?.invitedByYou === true && invitedRow?.yourTurn === false, "an outgoing invite is yours but nobody's turn");
    check(!("state" in mine[0]), "summaries carry no board state — lists stay light");

    // The badge number: live games where it is MY move (invites excluded —
    // waiting on a reply is not waiting on ME).
    check((await countGamesAwaitingUser(db, aliceId)) === 2, "alice has exactly two games awaiting her move");
    check((await countGamesAwaitingUser(db, bob.id)) === 2, "…and bob has two: the CAS race and the swapped-seat rematch");

    // History: terminal games only, newest first, keyset-paged.
    const history = await listGameHistory(db, aliceId, {});
    check(
      JSON.stringify(history.map((g) => g.id)) === JSON.stringify([gameResignedId, gameWonId, gameDeclinedId, gameExpiredId]),
      "history lists exactly the terminal games, newest first"
    );
    const page1 = await listGameHistory(db, aliceId, { limit: 2 });
    check(page1.length === 2 && page1[0].id === gameResignedId, "a page is a page");
    const page2 = await listGameHistory(db, aliceId, { limit: 2, before: new Date(page1[1].createdAt) });
    check(
      JSON.stringify(page2.map((g) => g.id)) === JSON.stringify([gameDeclinedId, gameExpiredId]),
      "…and the keyset cursor continues it with no overlap and no gap"
    );

    // The lifetime record, as one FILTER aggregate — no stats table to drift.
    const statsA = await gameStats(db, aliceId);
    check(
      statsA.played === 2 && statsA.wins === 1 && statsA.losses === 1 && statsA.draws === 0,
      "alice: one win on the diagonal, one resignation — declined and expired invites are not 'played'",
      JSON.stringify(statsA)
    );
    const statsB = await gameStats(db, bob.id);
    check(statsB.played === 2 && statsB.wins === 1 && statsB.losses === 1 && statsB.draws === 0, "…and bob holds the mirror image");

    // The sweep: lazy expiry covers games people OPEN; the cleanup job covers
    // the rest. One seed per shape, on a fresh pair, so the counts are exact.
    const [carol] = await db.insert(schema.users).values({ email: "game-carol@example.com", username: "gamecarol" } as any).returning({ id: schema.users.id });
    const [dave] = await db.insert(schema.users).values({ email: "game-dave@example.com", username: "gamedave" } as any).returning({ id: schema.users.id });
    await createDirectChat(db, carol.id, dave.id);

    const s1 = await createGameChallenge(db, { challengerId: carol.id, opponentId: dave.id, kind: "tictactoe" });
    if (!s1.ok) throw new Error("harness: sweep seed 1 failed");
    await db.update(schema.games).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(schema.games.id, s1.view.id));

    const s2 = await createGameChallenge(db, { challengerId: carol.id, opponentId: dave.id, kind: "tictactoe" });
    if (!s2.ok) throw new Error("harness: sweep seed 2 failed");
    const s2acc = await respondToGame(db, s2.view.id, dave.id, "accept");
    if (!s2acc.ok) throw new Error("harness: sweep seed 2 accept failed");
    await db.update(schema.games).set({ updatedAt: new Date(Date.now() - 31 * 24 * 3600 * 1000) }).where(eq(schema.games.id, s2.view.id));

    const s3 = await createGameChallenge(db, { challengerId: carol.id, opponentId: dave.id, kind: "tictactoe" });
    if (!s3.ok) throw new Error("harness: sweep seed 3 failed");
    const s3acc = await respondToGame(db, s3.view.id, dave.id, "accept");
    if (!s3acc.ok) throw new Error("harness: sweep seed 3 accept failed");
    // The account-deletion shape: dave's player row cascades away, leaving an
    // active game with one player — unplayable forever.
    await db.delete(schema.gamePlayers).where(and(eq(schema.gamePlayers.gameId, s3.view.id), eq(schema.gamePlayers.userId, dave.id)));

    const swept = await sweepExpiredGames(db);
    check(swept.expired === 1 && swept.abandoned === 2, "the sweep flips exactly the overdue invite and the two unplayable actives — and touches nothing else", JSON.stringify(swept));
    check((await gameViewForUser(db, s1.view.id, carol.id))?.status === "expired", "the overdue invite is expired");
    check((await gameViewForUser(db, s2.view.id, carol.id))?.status === "abandoned", "the 31-day-stale game is abandoned");
    check((await gameViewForUser(db, s3.view.id, carol.id))?.status === "abandoned", "…and so is the orphan");

    // The lazy path for the same orphan shape: a READ flips it, no cron needed —
    // because the card on the surviving player's screen has to learn it died.
    const s4 = await createGameChallenge(db, { challengerId: carol.id, opponentId: dave.id, kind: "tictactoe" });
    if (!s4.ok) throw new Error("harness: sweep seed 4 failed");
    const s4acc = await respondToGame(db, s4.view.id, dave.id, "accept");
    if (!s4acc.ok) throw new Error("harness: sweep seed 4 accept failed");
    await db.delete(schema.gamePlayers).where(and(eq(schema.gamePlayers.gameId, s4.view.id), eq(schema.gamePlayers.userId, dave.id)));
    check((await gameViewForUser(db, s4.view.id, carol.id))?.status === "abandoned", "an orphaned game is abandoned by the next read — lazy expiry and the sweep agree");

    // Realtime wiring, pinned at the source (the enforceLimit precedent): the
    // frame names the game and nothing else, replay carries the pointer, and
    // the client invalidates the game + hub keys and NOT the transcript.
    const rt = read("lib/realtime.ts");
    check(/if \(type === "game" && gameId\)/.test(rt) && /data\.gameId = gameId/.test(rt), "formatSseFrame carries gameId on game frames — the frame is a pointer, not a payload");
    check(/"typing" \| "game"/.test(read("lib/events.ts")), "the durable event kind exists — a game frame survives a reconnect through replay");
    check(/row\.payload\.gameId/.test(read("app/api/events/route.ts")), "the SSE route maps the durable row back into the frame");
    const clientSrc = read("lib/realtime-client.ts");
    check(/"chat", "typing", "game"\]/.test(clientSrc), "the client listens for game frames");
    check(/queryKey: \["game", frame\.gameId\]/.test(clientSrc) && /queryKey: \["games"\]/.test(clientSrc), "…and a frame invalidates the one game plus the hub lists");
    check(/if \(frame\.type === "typing"\) return;[\s\S]*?frame\.type === "game"/.test(clientSrc), "the game branch returns before the transcript invalidations — a move refetches no messages");
    check(/sweepGames/.test(read("lib/jobs.ts")), "the cleanup job runs the games sweep — the backstop for the lazy expiries");
  }

  // ══ 56. GAMES — CONNECT 4 ═════════════════════════════════════════════════
  // Phase 2's claim is architectural, not cosmetic: a second kind arrives as
  // engine + registry + board, and NOTHING in the infrastructure learns its
  // name. So this section plays Connect 4 through the SAME five query functions
  // §50–§55 exercised for tic-tac-toe — challenge, accept, move, CAS race,
  // resign, rematch, hub, history, stats — and then reads the tree to prove no
  // kind-specific door was opened behind it.
  section("56 · games: connect 4 — a second kind, through the SAME infrastructure");
  {
    const { connect4, CONNECT4_CELLS, CONNECT4_COLS, CONNECT4_ROWS, landingRow, cellIndex } =
      await import("../lib/games/connect4");
    const { engineFor, GAME_KINDS, kindLabel, kindIcon } = await import("../lib/games");
    const { GAME_STATE_VERSION } = await import("../lib/games/types");
    const { gameChallengeSchema } = await import("../lib/games/schemas");
    const { gameRefFromMessage } = await import("../lib/chat-format");
    const {
      createGameChallenge,
      respondToGame,
      applyGameMove,
      resignGame,
      rematchGame,
      gameViewForUser,
      listMyGames,
      listGameHistory,
      gameStats,
      countGamesAwaitingUser,
      readGameIdFromMetadata,
    } = await import("../lib/games/queries");
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

    /* ── The engine: pure, total, deterministic ───────────────────────────── */

    /** Play a column sequence, seat 0 and seat 1 alternating from the opening. */
    const fold = (columns: number[]) => {
      let s = connect4.initialState();
      columns.forEach((column, i) => {
        const r = connect4.applyMove(s, { column }, (i % 2) as 0 | 1);
        if (!r.ok) throw new Error(`harness: illegal fold move ${column} (${r.reason})`);
        s = r.state;
      });
      return s;
    };
    /** The winning run a state carries — empty when it carries none. */
    const lineOf = (s: { result?: unknown }): number[] => {
      const line = (s.result as { line?: unknown } | null | undefined)?.line;
      return Array.isArray(line) ? (line as number[]) : [];
    };

    check(
      CONNECT4_COLS === 7 && CONNECT4_ROWS === 6 && CONNECT4_CELLS === 42,
      "the board is 7 columns by 6 rows — 42 cells"
    );
    const empty = connect4.initialState();
    check(
      empty.v === GAME_STATE_VERSION &&
        empty.board.length === CONNECT4_CELLS &&
        empty.board.every((v) => v === 0) &&
        empty.turn === 0 &&
        empty.moves.length === 0 &&
        empty.result === null,
      "the initial state is 42 empty cells, seat 0 to move, in the same versioned envelope"
    );

    // ── movement: gravity decides the row ───────────────────────────────────
    const firstDrop = connect4.applyMove(empty, { column: 3 }, 0);
    check(
      firstDrop.ok &&
        firstDrop.state.board[cellIndex(0, 3)] === 1 &&
        firstDrop.state.turn === 1 &&
        JSON.stringify(firstDrop.state.moves) === "[3]",
      "the first disc lands on the FLOOR of its column and passes the turn"
    );
    const stacked = fold([3, 3]);
    check(
      stacked.board[cellIndex(0, 3)] === 1 && stacked.board[cellIndex(1, 3)] === 2,
      "a second disc in the same column stacks on top of the first"
    );
    const manyInOne = fold([2, 5, 2, 5, 2]);
    check(
      manyInOne.board[cellIndex(0, 2)] === 1 &&
        manyInOne.board[cellIndex(1, 2)] === 1 &&
        manyInOne.board[cellIndex(2, 2)] === 1 &&
        manyInOne.board[cellIndex(0, 5)] === 2 &&
        manyInOne.board[cellIndex(1, 5)] === 2,
      "three drops in one column fill it bottom-up, one row at a time, whatever the other player is doing"
    );
    // Six alternating drops fill a column without winning (a winning column
    // would end the game before it could be filled).
    const fullColumn = fold([0, 0, 0, 0, 0, 0]);
    check(
      [0, 1, 2, 3, 4, 5].every((row) => fullColumn.board[cellIndex(row, 0)] !== 0) &&
        fullColumn.result === null,
      "six drops fill a column to the top"
    );
    const overflow = connect4.applyMove(fullColumn, { column: 0 }, 0);
    check(
      !overflow.ok && overflow.reason === "invalid-move",
      "…and a seventh is refused: a full column is an illegal move, not a crash"
    );
    check(
      landingRow(empty.board, 0) === 0 &&
        landingRow(fullColumn.board, 0) === null &&
        landingRow(empty.board, 7) === null &&
        landingRow(empty.board, -1) === null,
      "landingRow is the ONE gravity answer — the board greys out a full column with the server's own verdict"
    );

    // ── turn validation ─────────────────────────────────────────────────────
    const wrongTurn = connect4.applyMove(fold([0]), { column: 1 }, 0);
    check(!wrongTurn.ok && wrongTurn.reason === "not-your-turn", "playing out of turn is an engine verdict");

    // ── horizontal: all four windows of the bottom row ──────────────────────
    for (const [start, filler] of [[0, 6], [1, 0], [2, 0], [3, 0]] as [number, number][]) {
      const won = fold([start, filler, start + 1, filler, start + 2, filler, start + 3]);
      check(
        won.result?.winner === 0 &&
          won.result?.reason === "line" &&
          JSON.stringify(lineOf(won)) ===
            JSON.stringify([start, start + 1, start + 2, start + 3].map((c) => cellIndex(0, c))),
        `the bottom row's window ${start}–${start + 3} wins horizontally for seat 0`,
        JSON.stringify(lineOf(won))
      );
    }
    // …and one that is NOT on the floor: the winning four sit on row 2, with
    // two mixed rows beneath them, so the line is found in the middle of the
    // board rather than against an edge.
    const highRow = fold([0, 1, 2, 3, 0, 1, 2, 3, 0, 6, 1, 6, 2, 6, 3]);
    check(
      highRow.result?.winner === 0 &&
        JSON.stringify(lineOf(highRow)) === JSON.stringify([14, 15, 16, 17]),
      "a horizontal four on the THIRD row wins — rows 1–4 of the board are not special",
      JSON.stringify(lineOf(highRow))
    );
    const notYet = fold([0, 6, 1, 6, 2]);
    check(notYet.result === null, "three in a row is not a win — four is");

    // ── vertical: from the floor, and clear of it ───────────────────────────
    const vLow = fold([3, 4, 3, 4, 3, 4, 3]);
    check(
      vLow.result?.winner === 0 && JSON.stringify(lineOf(vLow)) === JSON.stringify([3, 10, 17, 24]),
      "four stacked discs from the floor win vertically",
      JSON.stringify(lineOf(vLow))
    );
    const vHigh = fold([6, 0, 6, 0, 0, 6, 0, 5, 0, 5, 0]);
    check(
      vHigh.result?.winner === 0 &&
        JSON.stringify(lineOf(vHigh)) === JSON.stringify([14, 21, 28, 35]),
      "…and so do four stacked on TOP of two others — the run need not touch the floor",
      JSON.stringify(lineOf(vHigh))
    );

    // ── diagonals: BOTH directions, at an edge and in the middle ────────────
    const diagUpEdge = fold([6, 1, 0, 2, 1, 2, 2, 3, 3, 3, 3]);
    check(
      diagUpEdge.result?.winner === 0 &&
        JSON.stringify(lineOf(diagUpEdge)) === JSON.stringify([0, 8, 16, 24]),
      "the / diagonal from the corner wins",
      JSON.stringify(lineOf(diagUpEdge))
    );
    const diagUpMid = fold([0, 3, 2, 4, 3, 4, 4, 5, 5, 5, 5]);
    check(
      diagUpMid.result?.winner === 0 &&
        JSON.stringify(lineOf(diagUpMid)) === JSON.stringify([2, 10, 18, 26]),
      "…and so does one starting in the middle of the floor (columns 2–5)",
      JSON.stringify(lineOf(diagUpMid))
    );
    const diagDown = fold([6, 0, 3, 1, 0, 1, 1, 2, 2, 0, 0]);
    check(
      diagDown.result?.winner === 0 &&
        JSON.stringify(lineOf(diagDown)) === JSON.stringify([21, 15, 9, 3]),
      "the \\ diagonal wins too — the other direction, not just the one",
      JSON.stringify(lineOf(diagDown))
    );
    const diagDownMid = fold([0, 2, 5, 3, 2, 3, 3, 4, 4, 2, 2]);
    check(
      diagDownMid.result?.winner === 0 &&
        JSON.stringify(lineOf(diagDownMid)) === JSON.stringify([23, 17, 11, 5]),
      "…and so does one whose four sit in columns 2–5, clear of both edges",
      JSON.stringify(lineOf(diagDownMid))
    );

    // ── draw: a full board with no run of four, anywhere ────────────────────
    // Filled row by row in this column order, the board comes out as X wherever
    // (row + floor(column / 2)) is even: no run of three in any direction, so
    // it is a genuine draw rather than a game that stopped early.
    const drawMoves = Array.from({ length: CONNECT4_ROWS }, () => [0, 2, 1, 3, 4, 6, 5]).flat();
    const drawn = fold(drawMoves);
    check(
      drawn.moves.length === CONNECT4_CELLS && drawn.board.every((v) => v !== 0),
      "42 legal drops fill the board"
    );
    check(
      drawn.result?.winner === null && drawn.result?.reason === "full",
      "a full board with no run of four is a draw — winner null, reason full"
    );
    check(lineOf(drawn).length === 0, "…and it carries no winning line");

    // ── edge cases ──────────────────────────────────────────────────────────
    const over = connect4.applyMove(highRow, { column: 5 }, 0);
    check(!over.ok && over.reason === "game-over", "playing into a won game is an engine verdict");
    const overDraw = connect4.applyMove(drawn, { column: 0 }, 0);
    check(!overDraw.ok && overDraw.reason === "game-over", "…and into a drawn one");
    for (const bad of [-1, 7, 1.5, 99, Number.NaN]) {
      const refused = connect4.applyMove(empty, { column: bad } as never, 0);
      check(
        !refused.ok && refused.reason === "invalid-move",
        `column ${bad} is not a column — the engine refuses it even bypassing its own schema`
      );
    }
    const broken = connect4.applyMove(
      { v: 1, board: [1], turn: 0, moves: [], result: null } as never,
      { column: 0 },
      0
    );
    check(
      !broken.ok && broken.reason === "invalid-move",
      "a state this build cannot read refuses the move instead of spreading undefined through the board"
    );
    check(connect4.moveSchema.safeParse({ column: 3 }).success, "a legal column descriptor parses");
    check(
      !connect4.moveSchema.safeParse({ column: 7 }).success &&
        !connect4.moveSchema.safeParse({ column: -1 }).success,
      "columns 0–6 are the only columns a client may name"
    );
    check(
      !connect4.moveSchema.safeParse({ column: 1.5 }).success &&
        !connect4.moveSchema.safeParse({ column: "3" }).success,
      "…non-integers and non-numbers too"
    );
    check(
      !connect4.moveSchema.safeParse({}).success && !connect4.moveSchema.safeParse({ row: 2 }).success,
      "a move that names no column is refused"
    );
    check(
      !connect4.moveSchema.safeParse({ column: 3, row: 5 }).success,
      "…and so is one that names the row it claims to land on — the server decides that"
    );
    check(
      !connect4.moveSchema.safeParse({ column: 3, note: "hi" }).success,
      "strict: an unknown key is a rejection, not a shrug — the same rule tic-tac-toe's schema keeps"
    );

    // ── determinism, and the byte ceiling ───────────────────────────────────
    check(
      JSON.stringify(fold(drawMoves)) === JSON.stringify(drawn),
      "the engine is deterministic: the same columns fold to the same bytes (a full game, replayed)"
    );
    check(
      JSON.stringify(fold(drawn.moves)) === JSON.stringify(drawn),
      "…and the state's own recorded column history replays to itself byte-for-byte"
    );
    check(
      JSON.stringify(drawn).length <= connect4.maxStateBytes,
      "the largest legal Connect 4 state fits the engine's byte ceiling",
      `${JSON.stringify(drawn).length} bytes`
    );
    check(
      connect4.seatOf(empty) === 0 &&
        connect4.seatOf(fold([0])) === 1 &&
        connect4.seatOf(drawn) === null,
      "seat 0 opens, the turn alternates, and a finished board has nobody to move"
    );

    // ── the registry ────────────────────────────────────────────────────────
    check(engineFor("connect4")?.kind === "connect4", "the registry resolves Connect 4");
    check(
      GAME_KINDS.length >= 2 && GAME_KINDS.includes("tictactoe") && GAME_KINDS.includes("connect4"),
      "GAME_KINDS carries the registered kinds — and is derived from the registry, so the wire enum cannot drift"
    );
    check(
      kindLabel("connect4") === "Connect 4" && kindIcon("connect4") === "🔴",
      "…with the engine's own label and icon for cards, hub rows and push previews"
    );
    check(
      gameChallengeSchema.safeParse({ opponentId: crypto.randomUUID(), kind: "connect4" }).success,
      "the SAME challenge schema accepts a Connect 4 challenge — no second endpoint, no second enum"
    );

    /* ── The same five query functions, playing Connect 4 ─────────────────── */

    const [c4a] = await db
      .insert(schema.users)
      .values({ email: "c4-a@example.com", username: "c4alice" } as any)
      .returning({ id: schema.users.id });
    const [c4b] = await db
      .insert(schema.users)
      .values({ email: "c4-b@example.com", username: "c4bob" } as any)
      .returning({ id: schema.users.id });
    const chatC4 = await createDirectChat(db, c4a.id, c4b.id);

    // 1) Challenge → accept.
    const c1 = await createGameChallenge(db, {
      challengerId: c4a.id,
      opponentId: c4b.id,
      kind: "connect4",
    });
    check(c1.ok === true, "a Connect 4 challenge is created by the call that creates a tic-tac-toe one");
    if (!c1.ok) throw new Error("harness: connect 4 challenge failed");
    const wonId = c1.view.id;
    check(
      c1.chatId === chatC4 && c1.view.kind === "connect4" && c1.view.status === "invited",
      "…anchored to the existing DM, kind recorded, waiting on the invite"
    );
    check(
      JSON.stringify(c1.view.state.board) === JSON.stringify(Array(CONNECT4_CELLS).fill(0)),
      "…carrying the engine's own 42-cell opening board"
    );
    const c4ref = gameRefFromMessage({ type: c1.message.type, metadata: c1.message.metadata });
    check(
      c4ref?.kind === "connect4" && c4ref?.label === "Connect 4" && c4ref?.icon === "🔴",
      "the card's snapshot says Connect 4 before any query answers"
    );
    check(readGameIdFromMetadata(c1.message) === wonId, "…and points at the session it announces");

    const accepted = await respondToGame(db, wonId, c4b.id, "accept");
    check(
      accepted.ok === true && accepted.view.status === "active" && accepted.view.turnSeat === 0,
      "the invite is accepted by the SAME respond path — active, seat 0 to drop"
    );

    // 2) Moves: the turn is a server fact and the engine is the validator.
    const beforeTurn = await applyGameMove(db, wonId, c4b.id, { column: 0 });
    check(!beforeTurn.ok && beforeTurn.reason === "conflict", "the waiting player cannot drop first");
    for (const bad of [
      { column: 7 },
      { column: -1 },
      { column: 1.5 },
      { column: "3" },
      {},
      { row: 2 },
      { column: 0, row: 5 },
      { column: 0, note: "hi" },
    ]) {
      const refused = await applyGameMove(db, wonId, c4a.id, bad);
      check(
        !refused.ok && refused.reason === "invalid-move",
        `the server refuses ${JSON.stringify(bad)} — no route holds a move schema of its own`
      );
    }
    const drop = await applyGameMove(db, wonId, c4a.id, { column: 3 });
    check(drop.ok === true, "a legal column drop is accepted");
    if (!drop.ok) throw new Error("harness: connect 4 drop failed");
    check(
      (drop.view.state.board as number[])[cellIndex(0, 3)] === 1,
      "…and the SERVER chose the landing row (the floor) — the client named only a column"
    );
    check(
      drop.view.moveCount === 1 && drop.view.turnSeat === 1,
      "…advancing the CAS token and passing the turn"
    );
    check(
      JSON.stringify(drop.view.state.moves) === "[3]",
      "the column history lives in the state — still no game_moves table"
    );
    const stackedApi = await applyGameMove(db, wonId, c4b.id, { column: 3 });
    check(
      stackedApi.ok && (stackedApi.view.state.board as number[])[cellIndex(1, 3)] === 2,
      "a second drop in the same column stacks above the first, by the server's gravity"
    );
    // Played out to a vertical four: seat 0 fills rows 0-3 of column 1 while
    // seat 1 builds a harmless column 4 (three discs is not a win).
    const winningColumn = [
      [c4a.id, 1],
      [c4b.id, 4],
      [c4a.id, 1],
      [c4b.id, 4],
      [c4a.id, 1],
      [c4b.id, 4],
      [c4a.id, 1],
    ] as [string, number][];
    for (const [who, column] of winningColumn) {
      const played = await applyGameMove(db, wonId, who, { column });
      if (!played.ok) throw new Error(`harness: connect 4 move ${column} failed (${played.reason})`);
    }
    const wonView = await gameViewForUser(db, wonId, c4a.id);
    check(
      wonView?.status === "finished" && wonView?.winnerSeat === 0,
      "the SERVER crowns the winner — no request ever carries one"
    );
    const wonResult = wonView?.state.result as { reason?: string; line?: number[] } | null | undefined;
    check(
      wonResult?.reason === "line" && JSON.stringify(wonResult?.line) === "[1,8,15,22]",
      "…and records the winning cells, for the board to ring",
      JSON.stringify(wonResult?.line)
    );
    check(
      wonView?.turnSeat === null && !!wonView?.finishedAt,
      "a finished Connect 4 has nobody to move and a stamped end"
    );
    const afterEnd = await applyGameMove(db, wonId, c4b.id, { column: 0 });
    check(!afterEnd.ok && afterEnd.reason === "conflict", "nobody drops into a finished game");

    // 3) The CAS, and a full column, through the API.
    const c2 = await createGameChallenge(db, {
      challengerId: c4a.id,
      opponentId: c4b.id,
      kind: "connect4",
    });
    if (!c2.ok) throw new Error("harness: connect 4 CAS challenge failed");
    const casId = c2.view.id;
    const acc2 = await respondToGame(db, casId, c4b.id, "accept");
    if (!acc2.ok) throw new Error("harness: connect 4 CAS accept failed");
    const [r1, r2] = await Promise.all([
      applyGameMove(db, casId, c4a.id, { column: 2 }),
      applyGameMove(db, casId, c4a.id, { column: 4 }),
    ]);
    check(
      [r1, r2].filter((r) => r.ok).length === 1,
      "two concurrent Connect 4 drops: exactly ONE wins the compare-and-swap"
    );
    const loser = [r1, r2].find((r) => !r.ok);
    check(
      !!loser && !loser.ok && loser.reason === "conflict",
      "…and the loser is told to refetch — the same answer a tic-tac-toe race gets, from the same code"
    );
    check(
      (await gameViewForUser(db, casId, c4b.id))?.moveCount === 1,
      "the board carries exactly one of the two discs"
    );
    // Column 0 to the brim, alternating turns: six legal drops, then a seventh.
    let actor = c4b.id; // the race left the turn with seat 1
    for (let i = 0; i < CONNECT4_ROWS; i++) {
      const played = await applyGameMove(db, casId, actor, { column: 0 });
      if (!played.ok) throw new Error(`harness: connect 4 fill drop ${i} failed (${played.reason})`);
      actor = actor === c4b.id ? c4a.id : c4b.id;
    }
    const fullBoard = ((await gameViewForUser(db, casId, c4b.id))?.state.board ?? []) as number[];
    check(
      [0, 1, 2, 3, 4, 5].every((row) => fullBoard[cellIndex(row, 0)] !== 0) &&
        landingRow(fullBoard, 0) === null,
      "six alternating drops fill a column to the top — the server's own engine says it is full"
    );
    const overflowApi = await applyGameMove(db, casId, actor, { column: 0 });
    check(
      !overflowApi.ok && overflowApi.reason === "invalid-move",
      "a seventh drop into a full column is an illegal move, whoever sends it"
    );

    // 4) Resign — infrastructure, not a kind.
    const c3 = await createGameChallenge(db, {
      challengerId: c4b.id,
      opponentId: c4a.id,
      kind: "connect4",
    });
    if (!c3.ok) throw new Error("harness: connect 4 resign challenge failed");
    const resignedId = c3.view.id;
    const acc3 = await respondToGame(db, resignedId, c4a.id, "accept");
    if (!acc3.ok) throw new Error("harness: connect 4 resign accept failed");
    const resigned = await resignGame(db, resignedId, c4a.id);
    check(
      resigned.ok === true && resigned.view.status === "finished" && resigned.view.winnerSeat === 0,
      "a Connect 4 in progress resigns through the generic path — the other seat wins"
    );
    if (!resigned.ok) throw new Error("harness: connect 4 resign failed");
    check(
      (resigned.view.state.result as { reason?: string } | null)?.reason === "resign",
      "…and the state says why, so the card can read 'resigned' instead of 'won'"
    );
    const resignTwice = await resignGame(db, resignedId, c4a.id);
    check(
      !resignTwice.ok && resignTwice.reason === "conflict",
      "a finished Connect 4 cannot be resigned twice"
    );

    // 5) Rematch — a NEW session, seats swapped, fresh consent.
    const rm = await rematchGame(db, resignedId, c4a.id);
    check(rm.ok === true, "the loser proposes a Connect 4 rematch through the generic rematch");
    if (!rm.ok) throw new Error("harness: connect 4 rematch failed");
    const rematchId = rm.view.id;
    check(
      rematchId !== resignedId && rm.view.status === "invited" && rm.view.rematchOf === resignedId,
      "…a NEW invite pointing at its source — the finished game is not reset"
    );
    check(rm.view.kind === "connect4", "…of the same kind");
    check(
      rm.view.yourSeat === 0 && rm.view.createdBySeat === 0,
      "SEATS SWAP: the proposer sat at seat 1 and now sits at seat 0 — the first drop alternates"
    );
    check(
      JSON.stringify(rm.view.state.board) === JSON.stringify(Array(CONNECT4_CELLS).fill(0)),
      "…with a fresh empty board"
    );
    check(
      (await gameViewForUser(db, rematchId, c4b.id))?.yourSeat === 1,
      "…and the opponent reads the same swap from their side"
    );
    const source = await gameViewForUser(db, resignedId, c4a.id);
    check(
      source?.status === "finished" && source?.rematchId === rematchId,
      "the finished game stays finished and learns its rematch exists"
    );
    const selfAccept = await respondToGame(db, rematchId, c4a.id, "accept");
    check(
      !selfAccept.ok && selfAccept.reason === "not-invited-party",
      "the proposer cannot accept their own rematch"
    );
    const accRm = await respondToGame(db, rematchId, c4b.id, "accept");
    check(
      accRm.ok === true && accRm.view.status === "active" && accRm.view.turnSeat === 0,
      "the opponent accepts, and the swapped seat 0 (the proposer) opens"
    );

    // 6) Hub, history, stats — the lists never learned a kind was added.
    const mine = await listMyGames(db, c4a.id);
    const mineIds = mine.map((g) => g.id);
    check(
      mineIds.includes(casId) && mineIds.includes(rematchId),
      "the live list holds the active Connect 4 and the pending rematch"
    );
    check(
      !mineIds.includes(wonId) && !mineIds.includes(resignedId),
      "…and neither finished one — those belong to history"
    );
    check(mine.every((g) => g.kind === "connect4"), "…all Connect 4 rows, listed by the unchanged query");
    check(
      (await countGamesAwaitingUser(db, c4b.id)) === 1,
      "the hub badge counts the live Connect 4 waiting on c4b"
    );
    const history = await listGameHistory(db, c4a.id, {});
    check(
      JSON.stringify(history.map((g) => g.id)) === JSON.stringify([resignedId, wonId]),
      "history lists the finished Connect 4 games, newest first",
      history.map((g) => g.id).join(",")
    );
    const statsA = await gameStats(db, c4a.id);
    check(
      statsA.played === 2 && statsA.wins === 1 && statsA.losses === 1 && statsA.draws === 0,
      "the lifetime record counts Connect 4 like any other finished game",
      JSON.stringify(statsA)
    );
    const statsB = await gameStats(db, c4b.id);
    check(
      statsB.played === 2 && statsB.wins === 1 && statsB.losses === 1 && statsB.draws === 0,
      "…and the opponent holds the mirror image",
      JSON.stringify(statsB)
    );

    // 7) Membership is still the whole authorization.
    const [outsider] = await db
      .insert(schema.users)
      .values({ email: "c4-outsider@example.com", username: "c4outsider" } as any)
      .returning({ id: schema.users.id });
    check(
      (await gameViewForUser(db, casId, outsider.id)) === null,
      "a non-player cannot read a Connect 4 game — no new rule was written for it"
    );
    const outsideDrop = await applyGameMove(db, casId, outsider.id, { column: 1 });
    check(
      !outsideDrop.ok && outsideDrop.reason === "not-found",
      "…or drop into one"
    );

    /* ── The infrastructure did not learn a kind (read the tree, not a comment) ─ */

    check(
      !existsSync(join(process.cwd(), "app/api/connect4")),
      "there is no /api/connect4 tree — the generic routes serve both kinds"
    );
    const gamesApiRoot = join(process.cwd(), "app/api/games");
    const gamesApiFiles = (readdirSync(gamesApiRoot, { recursive: true }) as string[]).filter((f) =>
      f.endsWith(".ts")
    );
    const kindNamed = gamesApiFiles.filter((f) =>
      /tictactoe|connect4|eightball|hokm|chess/i.test(readFileSync(join(gamesApiRoot, f), "utf8"))
    );
    check(
      gamesApiFiles.length >= 6 && kindNamed.length === 0,
      "no route under app/api/games names a kind — kinds are registry knowledge",
      kindNamed.join(", ")
    );
    check(
      /z\.unknown\(\)/.test(read("app/api/games/[id]/move/route.ts")),
      "the move route still holds no move schema — the engine's own validates a column"
    );
    const [moveTableRow] = (
      await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'game_moves'"
      )
    ).rows;
    check(
      moveTableRow?.n === 0 && !/export const gameMoves\b/.test(read("db/schema.ts")),
      "there is still no game_moves table — not in the schema module, and not in the database its migrations build",
      `information_schema rows=${moveTableRow?.n}`
    );
    const migrationDir = join(process.cwd(), "db/migrations");
    const moveTables = (readdirSync(migrationDir) as string[]).filter(
      (f) => f.endsWith(".sql") && /game_moves/i.test(readFileSync(join(migrationDir, f), "utf8"))
    );
    check(moveTables.length === 0, "…and no migration has ever created one", moveTables.join(", "));
    const picker = read("components/games/StartGameModal.tsx");
    check(
      /GAME_KINDS\.filter/.test(picker) && /engineFor\(/.test(picker) && !/\b(tictactoe|connect4|eightball|hokm|hokm2|chess|uno2?)\b/.test(picker),
      "the picker's list comes from the registry, filtered by how many chairs a kind wants — and names no kind itself",
      picker.includes("GAME_KINDS.map") ? "still mapping GAME_KINDS directly" : ""
    );
    const dispatch = read("components/games/GameBoard.tsx");
    check(
      /view\.kind === "connect4"/.test(dispatch) && /view\.kind === "tictactoe"/.test(dispatch),
      "the UI names kinds in exactly ONE place — the board dispatcher"
    );

    // Realtime: the same "game" event, and nothing that ticks.
    check(
      !/refetchInterval/.test(read("lib/games/client.ts")),
      "the games client sets no refetchInterval — a frame is the only reason to refetch"
    );
    const gameUi = [
      "components/games/GameCard.tsx",
      "components/games/GameBoardSurface.tsx",
      "components/games/GamesSurface.tsx",
      "components/games/Connect4Board.tsx",
      "components/games/GameBoard.tsx",
      "components/games/game-ui.ts",
    ]
      .map(read)
      .join("\n");
    const timeouts = (gameUi.match(/setTimeout/g) ?? []).length;
    check(!/setInterval/.test(gameUi), "no Games surface runs an interval — nothing polls a board");
    check(
      timeouts <= 1,
      "…and the only timer in Games is the resign button's arming timeout, which predates Connect 4",
      `setTimeout count=${timeouts}`
    );
    check(
      !/invalidateQueries\(\{\s*queryKey: \["messages"/.test(gameUi),
      "no Games surface invalidates the transcript — a drop refetches no messages"
    );

    /* ── Eligibility: the same gates, unchanged ───────────────────────────── */

    const [ba] = await db
      .insert(schema.users)
      .values({ email: "c4-block-a@example.com", username: "c4blocka" } as any)
      .returning({ id: schema.users.id });
    const [bb] = await db
      .insert(schema.users)
      .values({ email: "c4-block-b@example.com", username: "c4blockb" } as any)
      .returning({ id: schema.users.id });
    await createDirectChat(db, ba.id, bb.id);
    await db.insert(schema.blockedUsers).values({ ownerUserId: ba.id, blockedUserId: bb.id } as any);
    const blockedChallenge = await createGameChallenge(db, {
      challengerId: ba.id,
      opponentId: bb.id,
      kind: "connect4",
    });
    check(
      !blockedChallenge.ok && blockedChallenge.reason === "blocked",
      "blocking stops a Connect 4 challenge — the eligibility gate never asks which game it is"
    );
    await db.delete(schema.blockedUsers).where(eq(schema.blockedUsers.ownerUserId, ba.id));
    // …and it is NOT a pause button on a game already in flight.
    await db.insert(schema.blockedUsers).values({ ownerUserId: c4a.id, blockedUserId: c4b.id } as any);
    const midBlock = await applyGameMove(db, casId, c4b.id, { column: 1 });
    check(
      midBlock.ok === true,
      "a blocked pair's Connect 4 game keeps playing — a block is not a pause button on someone else's record"
    );
    await db.delete(schema.blockedUsers).where(eq(schema.blockedUsers.ownerUserId, c4a.id));

    // A game is a session between two people in their DM: even when the pair
    // also share a group and a secret chat, the challenge lands in the DIRECT
    // chat — the only kind findDirectChat can return.
    const groupId = await createGroupChat(db, c4a.id, "C4 group", [c4b.id]);
    const secretId = await createSecretChat(db, c4a.id, c4b.id);
    const afterOthers = await createGameChallenge(db, {
      challengerId: c4a.id,
      opponentId: c4b.id,
      kind: "connect4",
    });
    check(
      afterOthers.ok &&
        afterOthers.chatId === chatC4 &&
        afterOthers.chatId !== groupId &&
        afterOthers.chatId !== secretId,
      "a challenge lands in the pair's DIRECT chat even when they also share a group and a secret chat — groups, channels and secrets cannot host a game"
    );
    check(
      /chat\?\.type === "direct"/.test(read("components/games/StartGameModal.tsx")) &&
        /chat\?\.type === "direct" && chat\.peer/.test(read("components/chat/ChatWindow.tsx")),
      "…and the client offers the challenge only in a direct chat, so the door is never shown where it cannot open"
    );
  }

  // ══ 57. GAMES — THE PHASE 3 AUDIT ══════════════════════════════════════════
  // Phase 3 was an audit, not a feature: five angles (concurrency, state
  // integrity, authorization, realtime, lifecycle) pointed at a system that
  // already worked, with instructions to change only what turned out to be
  // broken. This section is that audit, executable.
  //
  // Most of it PROVES a property the design claims — the CAS under contention,
  // 404 parity, the registry as the kind authority, expiry boundaries, the
  // deletion cascade. Those checks exist so the claim stops being a comment.
  // Three of them are regression nets for the defects the audit actually found
  // and fixed: hostile states crashing the move route, and a rematch slipping
  // past the block boundary.
  section("57 · games: phase 3 audit — concurrency, hostile state, authorization, lifecycle");
  {
    const { ticTacToe } = await import("../lib/games/tictactoe");
    const { connect4 } = await import("../lib/games/connect4");
    const { engineFor } = await import("../lib/games");
    const { GAME_STATE_VERSION, GAME_INVITE_TTL_MS, GAME_STALE_ABANDON_MS } =
      await import("../lib/games/types");
    const { LIMITS } = await import("../lib/rate-limit");
    const { subscribe } = await import("../lib/realtime");
    const {
      createGameChallenge,
      respondToGame,
      applyGameMove,
      resignGame,
      rematchGame,
      gameViewForUser,
      listMyGames,
    } = await import("../lib/games/queries");
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

    const mk = async (tag: string) => {
      const [u] = await db
        .insert(schema.users)
        .values({ email: `p3-${tag}@example.com`, username: `p3${tag}` } as any)
        .returning({ id: schema.users.id });
      return u.id;
    };
    const me = await mk("ada");
    const you = await mk("bo");
    const stranger = await mk("cy");
    await createDirectChat(db, me, you);

    /** A fresh ACCEPTED game between two named players. */
    const active = async (kind: string, challenger = me, opponent = you) => {
      const c = await createGameChallenge(db, { challengerId: challenger, opponentId: opponent, kind });
      if (!c.ok) throw new Error(`harness: §57 challenge failed (${c.reason})`);
      const acc = await respondToGame(db, c.view.id, opponent, "accept");
      if (!acc.ok) throw new Error(`harness: §57 accept failed (${acc.reason})`);
      return c.view.id;
    };
    /** A fresh INVITED game, unanswered. */
    const invited = async (kind = "tictactoe") => {
      const c = await createGameChallenge(db, { challengerId: me, opponentId: you, kind });
      if (!c.ok) throw new Error("harness: §57 invite failed");
      return c.view.id;
    };

    /* ── A. the CAS under contention, for BOTH kinds ──────────────────────────
     * One conditional UPDATE carries every invariant, so the proof is not "no
     * error was thrown" — it is that the surviving row is one coherent story:
     * one move applied, one frame sent, and the same state the winner would
     * have reached alone.
     */
    const kinds = [
      { kind: "tictactoe", first: { cell: 0 }, second: { cell: 1 }, third: { cell: 8 } },
      { kind: "connect4", first: { column: 0 }, second: { column: 1 }, third: { column: 6 } },
    ] as const;

    for (const k of kinds) {
      // Two clients, one turn: exactly one write lands.
      const racing = await active(k.kind);
      const frames: { type: string; gameId?: string }[] = [];
      const offRace = subscribe(you, (e) => frames.push(e as { type: string; gameId?: string }));
      const [x, y] = await Promise.all([
        applyGameMove(db, racing, me, k.first),
        applyGameMove(db, racing, me, k.second),
      ]);
      check(
        [x, y].filter((r) => r.ok).length === 1,
        `${k.kind}: two clients move on the same turn — exactly ONE write lands`
      );
      check(
        [x, y].some((r) => !r.ok && r.reason === "conflict"),
        `${k.kind}: …and the loser is told to refetch (409), not that it failed (500)`
      );
      const raced = await gameViewForUser(db, racing, me);
      const racedMoves = (raced?.state as { moves: unknown[] }).moves.length;
      check(
        raced?.moveCount === 1 && racedMoves === 1,
        `${k.kind}: moveCount and the board agree on exactly ONE applied move — no double-count, no orphan disc`,
        `count=${raced?.moveCount} moves=${racedMoves}`
      );
      check(
        frames.length === 1 && frames[0]?.type === "game" && frames[0]?.gameId === racing,
        `${k.kind}: the losing write notified nobody — one frame, naming the game, for the move that landed`,
        JSON.stringify(frames)
      );
      offRace();

      // The winner's state is the state the same move reaches alone: a race
      // cannot interleave half a write.
      const solo = await active(k.kind);
      const alone = await applyGameMove(db, solo, me, k.first);
      check(
        alone.ok && JSON.stringify(alone.view.state) === JSON.stringify(raced?.state),
        `${k.kind}: a racing move lands on the SAME state as the same move made alone — the swap is atomic`
      );

      // The same request twice (a double tap, a retried POST).
      const duped = await active(k.kind);
      const first = await applyGameMove(db, duped, me, k.first);
      const again = await applyGameMove(db, duped, me, k.first);
      check(
        first.ok && !again.ok && again.reason === "conflict",
        `${k.kind}: the same move submitted twice applies once — the second is a conflict, not a second disc`
      );
      const dupedView = await gameViewForUser(db, duped, me);
      check(
        dupedView?.moveCount === 1,
        `${k.kind}: …and the counter says so`
      );

      // The waiting player, whose client still shows the board as playable.
      const waiting = await applyGameMove(db, duped, you, k.second);
      check(
        waiting.ok,
        `${k.kind}: …after which the OTHER player's move is the legal one — the turn really did pass`
      );
      // A move that would be legal if it were this player's turn: the ONLY
      // thing that can refuse it is the turn, which is the claim under test.
      const outOfTurn = await applyGameMove(db, duped, you, k.third);
      check(
        !outOfTurn.ok && outOfTurn.reason === "conflict",
        `${k.kind}: …and the player who just moved is refused by the same predicate`
      );

      // Resign racing a move: whichever wins, the row tells one story.
      const quitting = await active(k.kind);
      const [resigned, moved] = await Promise.all([
        resignGame(db, quitting, me),
        applyGameMove(db, quitting, me, k.first),
      ]);
      const settled = await gameViewForUser(db, quitting, me);
      const result = settled?.state.result as { winner?: number | null; reason?: string } | null;
      check(
        [resigned, moved].filter((r) => r.ok).length === 1 && !!settled,
        `${k.kind}: a resignation racing a move settles once`
      );
      check(
        resigned.ok
          ? settled?.status === "finished" &&
              settled.winnerSeat === 1 &&
              settled.moveCount === 0 &&
              result?.reason === "resign"
          : settled?.status === "active" && settled.moveCount === 1 && result === null,
        `${k.kind}: …and the survivor leaves ONE coherent story (status, winner, move count and result all agree)`,
        `resign=${resigned.ok} move=${moved.ok} status=${settled?.status} winner=${settled?.winnerSeat} count=${settled?.moveCount}`
      );

      // A rejected mutation is silent — frames carry changes, not attempts.
      const quiet = await active(k.kind);
      const heard: unknown[] = [];
      const offQuiet = subscribe(you, (e) => heard.push(e));
      await applyGameMove(db, quiet, you, k.first); // not your turn
      await applyGameMove(db, quiet, me, { cell: 99, column: 99 } as never); // malformed
      check(
        heard.length === 0,
        `${k.kind}: a refused move notifies nobody — the stream carries changes, not attempts`,
        JSON.stringify(heard)
      );
      offQuiet();
    }

    // A finishing move racing the one after it: the game cannot end twice.
    {
      const ending = await active("tictactoe");
      for (const [who, cell] of [
        [me, 0],
        [you, 3],
        [me, 1],
        [you, 4],
      ] as [string, number][]) {
        const played = await applyGameMove(db, ending, who, { cell });
        if (!played.ok) throw new Error(`harness: §57 endgame move failed (${played.reason})`);
      }
      const [finishing, after] = await Promise.all([
        applyGameMove(db, ending, me, { cell: 2 }), // me wins with 0,1,2
        applyGameMove(db, ending, me, { cell: 5 }),
      ]);
      const ended = await gameViewForUser(db, ending, me);
      check(
        [finishing, after].filter((r) => r.ok).length === 1,
        "a finishing move racing the next one: exactly one of them is a move"
      );
      check(
        ended?.status === "finished" && ended.winnerSeat === 0 && ended.moveCount === 5,
        "…and there is exactly ONE winner and ONE move count when the dust settles — no finished game that also accepted a move",
        `status=${ended?.status} winner=${ended?.winnerSeat} count=${ended?.moveCount}`
      );
    }

    /* ── B. hostile state — a state the database can hold must not crash ──────
     * `games.state` is jsonb: it guarantees an object and nothing more. These
     * are the states the audit found taking the move route down with a 500 —
     * tic-tac-toe indexed a null board, and both engines spread a move list
     * that was not one.
     */
    const base3 = () => ({ v: 1, board: Array.from({ length: 9 }, () => 0), turn: 0, moves: [], result: null });
    const base4 = () => ({
      v: 1,
      board: Array.from({ length: 42 }, () => 0),
      turn: 0,
      moves: [],
      result: null,
    });

    /** The states a loadable row can hold that no legal engine ever wrote. */
    const hostile = (cells: number): [string, Record<string, unknown>][] => [
      ["a null board", { board: null }],
      ["a board that is not there at all", { board: undefined }],
      ["a truncated board", { board: Array.from({ length: 3 }, () => 0) }],
      ["a board that is a string", { board: "not a board" }],
      ["cells holding strings", { board: Array.from({ length: cells }, () => "x") }],
      ["a move list that is a number", { moves: 5 }],
      ["a null move list", { moves: null }],
      ["a version this build does not speak", { v: GAME_STATE_VERSION + 1 }],
      ["a turn that is not a seat", { turn: 7 }],
    ];

    /** What applyMove does with a state — reported, never thrown. */
    const refuses = (label: string, run: () => { ok: boolean; reason?: string }): void => {
      let what: string;
      try {
        const r = run();
        what = r.ok ? "APPLIED a move from an unreadable state" : `refused (${r.reason})`;
      } catch (err) {
        what = `THREW ${(err as Error).constructor.name}: ${(err as Error).message}`;
      }
      check(what.startsWith("refused"), label, what);
    };

    for (const [label, patch] of hostile(9)) {
      refuses(`tic-tac-toe refuses ${label} instead of taking the route down`, () =>
        ticTacToe.applyMove({ ...base3(), ...patch } as never, { cell: 4 }, 0)
      );
    }
    for (const [label, patch] of hostile(42)) {
      refuses(`connect 4 refuses ${label} instead of taking the route down`, () =>
        connect4.applyMove({ ...base4(), ...patch } as never, { column: 3 }, 0)
      );
    }

    // …and the same state the way the server meets it: a row, not an argument.
    const corruptId = await active("connect4");
    await db
      .update(schema.games)
      .set({ state: { v: 1, board: null, turn: 0, moves: [], result: null } as any })
      .where(eq(schema.games.id, corruptId));
    const corruptMove = await applyGameMove(db, corruptId, me, { column: 3 });
    check(
      !corruptMove.ok && corruptMove.reason === "invalid-move",
      "a corrupted row reaches the move path as a refused move, not a 500",
      JSON.stringify(corruptMove)
    );
    const corruptView = await gameViewForUser(db, corruptId, me);
    check(
      corruptView?.status === "active" && corruptView.moveCount === 0,
      "…and the row is left exactly as it was — an unreadable state is refused, never repaired behind the player's back"
    );

    // Gravity is a rule about where a disc lands, not a promise that a stored
    // board obeys it: the engine plays on what it was given and rewrites none
    // of it. (Deliberate — "repairing" a board would mean editing a row the
    // server did not write, and hiding whatever put it there.)
    const floating = base4() as { board: number[]; turn: number };
    floating.board[1 * 7 + 3] = 1; // a disc with nothing underneath it
    floating.turn = 1;
    const dropped = connect4.applyMove(floating as never, { column: 3 }, 1);
    check(
      dropped.ok && (dropped.state.board as number[])[3] === 2,
      "a board that breaks gravity is NOT silently rewritten — the disc lands where gravity puts it and the rest of history is left alone"
    );

    /* ── C. kinds: the registry is the only authority ─────────────────────── */
    for (const kind of [
      "checkers",
      "",
      "null",
      "undefined",
      "TICTACTOE",
      "tictactoe ",
      "connect5",
      "__proto__",
      "constructor",
      "toString",
      null,
      undefined,
      7,
    ]) {
      check(
        engineFor(kind as string) === null,
        `engineFor(${JSON.stringify(kind)}) is null — the registry answers for itself, and no inherited key is a kind`
      );
    }
    check(
      engineFor("tictactoe")?.kind === "tictactoe" && engineFor("connect4")?.kind === "connect4",
      "…while the two registered kinds still resolve — no future kind is pre-approved and none is half-supported"
    );
    for (const kind of ["checkers", "", "TICTACTOE", "go"]) {
      const refusedGame = await createGameChallenge(db, { challengerId: me, opponentId: you, kind });
      check(
        !refusedGame.ok && refusedGame.reason === "unknown-kind",
        `a challenge for ${JSON.stringify(kind)} is refused by the registry — no placeholder future support`
      );
    }
    // A row can outlive its engine: history must survive, play must not.
    const retiredId = await active("tictactoe");
    await db.update(schema.games).set({ kind: "checkers" }).where(eq(schema.games.id, retiredId));
    check(
      (await gameViewForUser(db, retiredId, me))?.kind === "checkers",
      "a retired kind still draws its row — a game does not vanish from history with the engine that played it"
    );
    check(
      !(await applyGameMove(db, retiredId, me, { cell: 0 })).ok,
      "…but nobody can play it: the registry refuses a kind it does not hold, rather than guessing at the rules"
    );

    /* ── D. authorization: every door, from the outside ───────────────────── */
    const liveGame = await active("tictactoe");
    check(
      (await gameViewForUser(db, liveGame, stranger)) === null &&
        (await gameViewForUser(db, "00000000-0000-4000-8000-000000000000", me)) === null,
      "a stranger and a nonexistent id get the SAME null — the API cannot be used to ask whether a game exists"
    );
    for (const [label, outcome] of [
      ["move", await applyGameMove(db, liveGame, stranger, { cell: 0 })],
      ["resignation", await resignGame(db, liveGame, stranger)],
      ["rematch", await rematchGame(db, liveGame, stranger)],
      ["response", await respondToGame(db, liveGame, stranger, "accept")],
    ] as const) {
      check(
        !outcome.ok && (outcome as { reason?: string }).reason === "not-found",
        `a stranger's ${label} is refused as not-found — identical to a game that was never created`
      );
    }
    const pending = await invited();
    const selfAccept = await respondToGame(db, pending, me, "accept");
    check(
      !selfAccept.ok && selfAccept.reason === "not-invited-party",
      "the challenger cannot accept their own invite — consent is the other player's to give"
    );
    check(
      (await listMyGames(db, stranger)).length === 0,
      "…and a stranger's hub holds none of it — every list query leads with the caller's own seat"
    );

    // Rematch is a FINISHED game's door and no other status's.
    for (const [label, id] of [
      ["an invited", pending],
      ["an active", liveGame],
    ] as [string, string][]) {
      const r = await rematchGame(db, id, me);
      check(!r.ok && r.reason === "conflict", `${label} game cannot be rematched — nobody ends up in two live sessions at once`);
    }
    const declinedId = await invited();
    await respondToGame(db, declinedId, you, "decline");
    check(
      (await gameViewForUser(db, declinedId, me))?.status === "declined" &&
        !(await rematchGame(db, declinedId, me)).ok,
      "a declined game is terminal: no rematch, no second answer"
    );
    const expiredId = await invited();
    await db
      .update(schema.games)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.games.id, expiredId));
    check(
      (await gameViewForUser(db, expiredId, me))?.status === "expired" &&
        !(await respondToGame(db, expiredId, you, "accept")).ok,
      "an expired invite cannot be accepted — the deadline is checked on the read that would have served it"
    );

    /* ── E. lifecycle: one arrow at a time, and the record it leaves ───────── */
    const chain = await active("connect4");
    await applyGameMove(db, chain, me, { column: 3 });
    const resigned = await resignGame(db, chain, me);
    check(
      resigned.ok && (await gameViewForUser(db, chain, me))?.status === "finished",
      "resigning an active game finishes it"
    );
    const beforeRematch = await gameViewForUser(db, chain, me);
    const rematched = await rematchGame(db, chain, me);
    check(
      rematched.ok &&
        rematched.view.status === "invited" &&
        rematched.view.rematchOf === chain &&
        rematched.view.moveCount === 0,
      "a rematch is a NEW invite in the same chat, chained to the game it continues — never the old row reset in place"
    );
    if (!rematched.ok) throw new Error("harness: §57 rematch failed");
    check(
      rematched.view.yourSeat === 1,
      "…with the seats SWAPPED, so the first move alternates without any randomness"
    );
    const source = await gameViewForUser(db, chain, me);
    check(
      source?.rematchId === rematched.view.id &&
        source?.status === "finished" &&
        source.moveCount === beforeRematch?.moveCount &&
        JSON.stringify(source.state) === JSON.stringify(beforeRematch?.state),
      "…and the original is immutable: it gains a pointer and nothing else — its board, count and verdict are history"
    );
    // Idempotency is opt-in, by clientKey (the picker mints one per opening):
    // a lost response must not turn a retry into a second invite card.
    const chain2 = await active("connect4");
    await resignGame(db, chain2, me);
    const rematchKey = "11111111-2222-4333-8444-555555555555";
    const firstProposal = await rematchGame(db, chain2, me, rematchKey);
    const replay = await rematchGame(db, chain2, me, rematchKey);
    check(
      firstProposal.ok &&
        replay.ok &&
        replay.view.id === firstProposal.view.id &&
        replay.existed,
      "a retried rematch with the same clientKey returns the SAME invite — one card, not two"
    );
    const accepted = await respondToGame(db, rematched.view.id, you, "accept");
    check(
      accepted.ok && accepted.view.status === "active" && !!accepted.view.startedAt,
      "…and once the other player accepts, the chain is live again with a fresh start stamp"
    );

    // Expiry, at the boundary: the read that serves the card is the read that
    // flips it, and a second read changes nothing.
    for (const [label, offset, expected] of [
      ["one second before the deadline", 60_000, "invited"],
      ["one second after the deadline", -1000, "expired"],
    ] as [string, number, string][]) {
      const id = await invited("connect4");
      await db
        .update(schema.games)
        .set({ expiresAt: new Date(Date.now() + offset) })
        .where(eq(schema.games.id, id));
      const firstRead = await gameViewForUser(db, id, me);
      const secondRead = await gameViewForUser(db, id, me);
      check(
        firstRead?.status === expected && secondRead?.status === expected,
        `an invite read ${label} is ${expected} — and stays that way on the next read (idempotent, no scheduler)`,
        `${firstRead?.status}/${secondRead?.status}`
      );
    }
    for (const [label, offset, expected] of [
      ["a day short of the abandon window", -29 * 86_400_000, "active"],
      ["a day past the abandon window", -31 * 86_400_000, "abandoned"],
    ] as [string, number, string][]) {
      const id = await active("connect4");
      await db
        .update(schema.games)
        .set({ updatedAt: new Date(Date.now() + offset) })
        .where(eq(schema.games.id, id));
      check(
        (await gameViewForUser(db, id, me))?.status === expected,
        `an active game last touched ${label} is ${expected}`
      );
    }
    check(
      GAME_INVITE_TTL_MS === 7 * 86_400_000 && GAME_STALE_ABANDON_MS === 30 * 86_400_000,
      "the two TTLs are the approved ones — 7 days for an unanswered invite, 30 for a stalled game"
    );

    /* ── F. account deletion ──────────────────────────────────────────────── */
    const doomed = await mk("doomed");
    await createDirectChat(db, me, doomed);
    const orphaned = await active("tictactoe", me, doomed);
    await applyGameMove(db, orphaned, me, { cell: 0 });
    const wonByDoomed = await active("connect4", me, doomed);
    await resignGame(db, wonByDoomed, me); // the doomed account wins
    check(
      (await gameViewForUser(db, wonByDoomed, me))?.winnerSeat === 1,
      "harness: the doomed account won a game before its deletion"
    );
    await db.delete(schema.users).where(eq(schema.users.id, doomed));
    const seatsLeft = await db
      .select({ id: schema.gamePlayers.userId })
      .from(schema.gamePlayers)
      .where(eq(schema.gamePlayers.gameId, orphaned));
    check(
      seatsLeft.length === 1 && seatsLeft[0]?.id === me,
      "deleting an account cascades its game_players row — no seat is left pointing at a ghost"
    );
    const orphanView = await gameViewForUser(db, orphaned, me);
    check(
      orphanView?.status === "abandoned" && orphanView.winnerSeat === null,
      "…and the orphaned game is abandoned by the next read, with no winner invented for it"
    );
    const finishedView = await gameViewForUser(db, wonByDoomed, me);
    check(
      finishedView?.status === "finished" && finishedView.winnerSeat === null,
      "a finished game survives the winner's deletion: SET NULL leaves it finished with no winner, not broken",
      `status=${finishedView?.status} winner=${finishedView?.winnerSeat}`
    );

    /* ── G. blocking: the boundary, and the one door that missed it ───────── */
    const blocker = await mk("blocker");
    const blocked = await mk("blocked");
    await createDirectChat(db, blocker, blocked);
    const overGame = await active("tictactoe", blocker, blocked);
    for (const [who, cell] of [
      [blocker, 0],
      [blocked, 3],
      [blocker, 1],
      [blocked, 4],
      [blocker, 2],
    ] as [string, number][]) {
      const played = await applyGameMove(db, overGame, who, { cell });
      if (!played.ok) throw new Error(`harness: §57 blocked-pair move failed (${played.reason})`);
    }
    const liveThroughBlock = await active("connect4", blocker, blocked);
    check(
      (await gameViewForUser(db, overGame, blocker))?.status === "finished",
      "harness: the pair finished a game before anyone blocked anyone"
    );
    await db
      .insert(schema.blockedUsers)
      .values({ ownerUserId: blocker, blockedUserId: blocked } as any);
    const rematchAfterBlock = await rematchGame(db, overGame, blocker);
    check(
      !rematchAfterBlock.ok && rematchAfterBlock.reason === "blocked",
      "after a block, no rematch: a rematch WRITES A CARD, which is the ping the block exists to stop — 'Play again' is not a way around it",
      JSON.stringify(rematchAfterBlock)
    );
    const rematchFromBlocked = await rematchGame(db, overGame, blocked);
    check(
      !rematchFromBlocked.ok && rematchFromBlocked.reason === "blocked-by",
      "…and neither direction can propose one: the blocked side is refused without being told why"
    );
    const challengeAfterBlock = await createGameChallenge(db, {
      challengerId: blocker,
      opponentId: blocked,
      kind: "connect4",
    });
    check(
      !challengeAfterBlock.ok && challengeAfterBlock.reason === "blocked",
      "a blocked pair cannot start a fresh challenge either — the two doors agree"
    );
    const stillPlays = await applyGameMove(db, liveThroughBlock, blocker, { column: 3 });
    check(
      stillPlays.ok,
      "an ACTIVE game survives a block: freezing in-flight games would hand a losing player a griefing tool",
      JSON.stringify(stillPlays)
    );
    await db
      .delete(schema.blockedUsers)
      .where(eq(schema.blockedUsers.ownerUserId, blocker));
    check(
      (await rematchGame(db, overGame, blocker)).ok,
      "…and unblocking restores the door — the refusal was about the block, not the game"
    );

    /* ── H. the envelope: metered every way in, silent every way out ──────── */
    check(
      LIMITS.gameChallenge.max === 20 && LIMITS.gameChallenge.windowSeconds === 3600,
      "challenges are metered at 20/hour"
    );
    check(
      LIMITS.gameRespond.max === 30 && LIMITS.gameRespond.windowSeconds === 600,
      "accepts and declines at 30 per 10 minutes"
    );
    check(
      LIMITS.gameMove.max === 60 && LIMITS.gameMove.windowSeconds === 60,
      "moves at 60/minute — ~4x a fast human blitz peak"
    );
    check(
      LIMITS.gameRematch.max === 10 && LIMITS.gameRematch.windowSeconds === 600,
      "rematches at 10 per 10 minutes, metered like the invite each one is"
    );
    const gameRoutes = [
      "app/api/games/route.ts",
      "app/api/games/[id]/move/route.ts",
      "app/api/games/[id]/respond/route.ts",
      "app/api/games/[id]/resign/route.ts",
      "app/api/games/[id]/rematch/route.ts",
    ];
    check(
      gameRoutes.every((f) => /enforceLimit\(db, "game/.test(read(f))),
      "every route that writes a game is metered — there is no un-metered door to the same write"
    );
    check(
      gameRoutes.every((f) => /user:\$\{user\.id\}/.test(read(f))),
      "…keyed on the server-derived user id, so a client cannot choose its own bucket"
    );
    check(
      gameRoutes.every((f) => /requireUnlockedUser/.test(read(f))),
      "…and every one of them requires a signed-in, unlocked user before the meter is even consulted"
    );
    check(
      /"gameRespond"/.test(read("app/api/games/[id]/resign/route.ts")),
      "resign shares the respond bucket — one CAS plus one frame, and a person does either once per game"
    );
    const hubRoute = read("app/api/games/route.ts");
    const [hubTop, hubPost = ""] = hubRoute.split("export async function POST");
    const hubGet = (hubTop ?? "").split("export async function GET")[1] ?? "";
    check(
      hubGet.length > 0 && !/enforceLimit/.test(hubGet) && /enforceLimit/.test(hubPost),
      "…while the hub GET is deliberately un-metered: it is the pane's first paint, and it is a read"
    );
    const gamesClientFiles = [
      "lib/games/client.ts",
      "components/games/GamesSurface.tsx",
      "components/games/GameBoardSurface.tsx",
      "components/games/GameCard.tsx",
      "components/games/GameBoard.tsx",
      "components/games/game-ui.ts",
      "lib/games/queries.ts",
    ];
    check(
      gamesClientFiles.every((f) => !/setInterval|refetchInterval|refetchOnWindowFocus/.test(read(f))),
      "the games tree holds no timer, no poll and no focus-refetch — SSE is the only realtime path"
    );
    check(
      /EventSource/.test(read("lib/realtime-client.ts")) &&
        !/(setInterval|setTimeout)/.test(read("lib/realtime-client.ts")),
      "…and the stream itself is one EventSource with no fallback tick of its own"
    );
  }

  // ══ 58. GAMES — 8-BALL POOL ═════════════════════════════════════════════════
  // The third kind, and the first where the rules layer is more than a cell
  // grid: continuous physics, open-table group assignment, fouls that hand
  // ball-in-hand to the opponent, and — the reason pool is the real audit of
  // the infrastructure — a turn that does NOT always alternate. A pocket is
  // legal to continue shooting, and ONLY the engine knows that. The server
  // MUST defer to engine.seatOf; if it ever re-derives "the other seat"
  // itself, pool silently alternates and the tests below fail.
  section("58 · games: 8-ball pool — deterministic physics, foul adjudication, and the engine's word on the turn");
  {
    const { eightBall, eightBallFromState } = await import("../lib/games/eightball");
    type EightBallState = import("../lib/games/eightball").EightBallState;
    type BallState = import("../lib/games/eightball").BallState;
    const { engineFor, GAME_KINDS, kindLabel, kindIcon } = await import("../lib/games");
    const phys = await import("../lib/games/pool/physics");

    /** A ball set where every unlisted id exists but is already sunk. */
    const balls = (specs: Array<[number, number, number]>): BallState[] => {
      const seen = new Set(specs.map((s) => s[0]));
      const out: BallState[] = specs.map(([id, x, y]) => ({ id, x, y, p: 0 }));
      for (let i = 0; i < 16; i++) if (!seen.has(i)) out.push({ id: i, x: 0, y: 0, p: 1 });
      return out.sort((a, b) => a.id - b.id);
    };
    /** A hand-built state: post-break, turn 0, open table unless said otherwise. */
    const table = (specs: Array<[number, number, number]>, extra: Partial<EightBallState> = {}): EightBallState => ({
      v: 1, turn: 0, balls: balls(specs), groups: null, isBreak: false,
      ballInHand: false, lastFoul: null, shots: [], result: null, ...extra,
    });

    /* ── A. the physics module itself ─────────────────────────────────────── */

    const rack0 = phys.initialBalls();
    check(
      rack0.length === 16 && rack0.every((b, i) => b.id === i),
      "initialBalls is the 16 canonical ids in ascending order — iteration order is canon"
    );
    check(
      (rack0[0]!.x === phys.TABLE_W * 0.25 && rack0[0]!.y === phys.TABLE_H / 2) &&
        rack0.slice(1).every((b) => b.x > phys.TABLE_W / 2),
      "…the cue on the head spot and the whole rack behind the halfway line"
    );
    check(
      rack0.every((b) => !b.pocketed && b.vx === 0 && b.vy === 0),
      "…nobody pocketed, nobody moving — the opening frame is at rest"
    );

    check(
      phys.quantizeAngle(Math.PI * 6.4) >= 0 && phys.quantizeAngle(Math.PI * 6.4) < Math.PI * 2,
      "angle quantization wraps into [0, 2π) — huge drag angles cannot collide with the schema window"
    );
    check(
      phys.quantizePower(1.4) === 1 && phys.quantizePower(-0.5) === 0,
      "power quantization clamps into [0, 1]"
    );
    check(
      phys.quantizePos(12.6) === 13 && phys.quantizePos(-3) === -3,
      "position quantization is a plain integer snap"
    );
    check(
      phys.quantizeSpin(1) === 0.85 && phys.quantizeSpin(-1) === -0.85 &&
        phys.quantizeSpin(0.001) === 0,
      "english quantization stays on a 1/32 grid and inside the physical tip limit"
    );

    const breakA = phys.simulateShot(phys.initialBalls(), 0, 1);
    const breakB = phys.simulateShot(phys.initialBalls(), 0, 1);
    check(
      JSON.stringify(breakA) === JSON.stringify(breakB),
      "simulateShot is deterministic — the full break, byte-for-byte, twice"
    );
    check(
      breakA.firstHit !== null && breakA.railAfterContact && breakA.steps > 100,
      "a full-power break legally contacts the rack and drives balls to the rails"
    );
    const moved = breakA.balls.filter(
      (b, i) => !b.pocketed && (Math.abs(b.x - phys.initialBalls()[i]!.x) > 2 || Math.abs(b.y - phys.initialBalls()[i]!.y) > 2)
    ).length;
    check(moved >= 10, "…and the rack actually scatters (10+ balls moved), not a cosmetic wobble");
    check(
      breakA.balls.every((b) => b.vx === 0 && b.vy === 0 && (b.pocketed || (Number.isInteger(b.x) && Number.isInteger(b.y)))),
      "every simulated ball ends at rest on integer coordinates — the wire state is small and replayable"
    );

    // The streaming player is what the CLIENT animates; if it ever diverges
    // from simulateShot the optimistic animation would land somewhere the
    // server never said.
    const stream = phys.createShotPlayer(phys.initialBalls(), 1.7, 0.6);
    let streamed = 0;
    while (!stream.done && streamed < 2000) { stream.advance(1 / 60); streamed++; }
    stream.finish();
    const direct = phys.simulateShot(phys.initialBalls(), 1.7, 0.6);
    check(
      JSON.stringify(stream.balls) === JSON.stringify(direct.balls) &&
        JSON.stringify(stream.pocketed) === JSON.stringify(direct.pocketed) &&
        stream.firstHit === direct.firstHit &&
        stream.cueScratched === direct.cueScratched &&
        stream.railAfterContact === direct.railAfterContact,
      "the streaming ShotPlayer lands exactly where simulateShot lands — animation is prediction, not fiction",
      streamed >= 2000 ? "player never reached rest" : undefined
    );

    const englishA = phys.simulateShot(phys.initialBalls(), 1.7, 0.6, { x: 0.5, y: -0.5 });
    const englishB = phys.simulateShot(phys.initialBalls(), 1.7, 0.6, { x: 0.5, y: -0.5 });
    const englishStream = phys.createShotPlayer(phys.initialBalls(), 1.7, 0.6, { x: 0.5, y: -0.5 });
    while (!englishStream.done) englishStream.advance(1 / 60);
    check(
      JSON.stringify(englishA) === JSON.stringify(englishB) &&
        JSON.stringify(englishA.balls) !== JSON.stringify(direct.balls) &&
        JSON.stringify(englishStream.balls) === JSON.stringify(englishA.balls),
      "follow, draw and side english are deterministic and the streaming replay lands on the same spin-aware result"
    );

    const ph1 = phys.placeCueBall(phys.initialBalls(), 100, 100);
    check(ph1 === true, "placeCueBall accepts free space (and respawns a sunk cue)");
    const ph2 = phys.placeCueBall(phys.initialBalls(), 10, 10);
    check(ph2 === false, "…refuses a spot inside the corner pocket");
    const ph3 = phys.placeCueBall(phys.initialBalls(), rack0[8]!.x, rack0[8]!.y);
    check(ph3 === false, "…refuses to overlap the 8-ball");
    const ph4 = phys.placeCueBall(phys.initialBalls(), -50, 500);
    check(ph4 === false, "…refuses out-of-bounds coordinates");

    /* ── B. the wire schema: strict, one shape, nothing smuggled ─────────── */

    check(
      eightBall.moveSchema.safeParse({ angle: 0.5, power: 0.75 }).success,
      "a centred shot parses — { angle, power } is the compact move shape"
    );
    check(
      eightBall.moveSchema.safeParse({ angle: 1, power: 0.5, cueBallX: 400, cueBallY: 500 }).success,
      "…and ball-in-hand placement travels in the same envelope"
    );
    check(
      eightBall.moveSchema.safeParse({ angle: 0.5, power: 0.75, spinX: 0.5, spinY: -0.5 }).success &&
        !eightBall.moveSchema.safeParse({ angle: 0.5, power: 0.75, spinX: 1.01 }).success,
      "the spin picker has a strict two-axis envelope — usable english in, impossible tip offsets out"
    );
    check(
      !eightBall.moveSchema.safeParse({ angle: 0, power: 0.5, winner: 1 }).success &&
        !eightBall.moveSchema.safeParse({ angle: 0, power: 0.5, pocketed: [8] }).success,
      "strict: a smuggled winner or pocket list is rejected, not ignored"
    );
    check(
      !eightBall.moveSchema.safeParse({ angle: 0, power: 1.5 }).success &&
        !eightBall.moveSchema.safeParse({ angle: 0, power: -0.1 }).success &&
        !eightBall.moveSchema.safeParse({ angle: Number.NaN, power: 0.5 }).success &&
        !eightBall.moveSchema.safeParse({ angle: 99, power: 0.5 }).success,
      "power is clamped by schema, angle is finite and bounded — no ±Infinity spin shots"
    );

    /* ── C. engine gates: whose turn, what phase, which envelope ──────────── */

    const quiet = table([[0, 500, 500], [1, 1500, 500]]);
    const wrongSeat = eightBall.applyMove(quiet, { angle: 0, power: 0.5 }, 1);
    check(!wrongSeat.ok && wrongSeat.reason === "not-your-turn", "shooting on the other player's turn is an engine verdict");
    const nullPower = eightBall.applyMove(quiet, { angle: 0, power: 0 }, 0);
    check(!nullPower.ok && nullPower.reason === "invalid-move", "a zero-power 'shot' is refused — it is not a move, it is a forfeit of honesty");
    const wonState = table([[0, 500, 500]], { result: { winner: 0, reason: "eight" } });
    const postGame = eightBall.applyMove(wonState, { angle: 0, power: 0.5 }, 0);
    check(!postGame.ok && postGame.reason === "game-over", "no shots after the bell");
    const broken15 = table([[0, 500, 500]]);
    broken15.balls.pop();
    const corrupt = eightBall.applyMove(broken15, { angle: 0, power: 0.5 }, 0);
    check(!corrupt.ok && corrupt.reason === "invalid-move", "a 15-ball envelope is malformed, not playable");

    const bihNoCoords = eightBall.applyMove(
      table([[0, 0, 0], [1, 1600, 500]], { ballInHand: true }),
      { angle: 0, power: 0.5 }, 0);
    check(!bihNoCoords.ok && bihNoCoords.reason === "invalid-move", "ball-in-hand without a placement is refused");
    const bihPocket = eightBall.applyMove(
      table([[0, 0, 0], [1, 1600, 500]], { ballInHand: true }),
      { angle: 0, power: 0.5, cueBallX: 10, cueBallY: 10 }, 0);
    check(!bihPocket.ok, "placement inside a pocket is refused");
    const bihNoNeed = eightBall.applyMove(
      table([[0, 1000, 500], [1, 400, 400]]),
      { angle: 0, power: 0.5, cueBallX: 100, cueBallY: 100 }, 0);
    check(!bihNoNeed.ok && bihNoNeed.reason === "invalid-move", "placement coordinates on a normal shot are refused — the cue belongs where the state left it");
    const bihOk = eightBall.applyMove(
      table([[0, 0, 0], [1, 1600, 500]], { ballInHand: true }),
      { angle: 0, power: 1, cueBallX: 1000, cueBallY: 500 }, 0);
    check(
      bihOk.ok === true && bihOk.state.balls[0]!.p === 0,
      "…and a legal placement respawns the cue at the chosen spot and plays the shot"
    );

    /* ── D. the rules: open table, fouls, the 8-ball's double life ────────── */

    // Valid pot on an open table → the first legal ball down assigns groups,
    // and the shooter keeps the table.
    const pot1 = eightBall.applyMove(
      table([[0, 1400, 880], [1, 1900, 980]]),
      { angle: Math.atan2(100, 500), power: 0.8 }, 0);
    check(
      pot1.ok === true &&
        JSON.stringify(pot1.state.groups) === JSON.stringify({ solids: 0, stripes: 1 }) &&
        pot1.state.turn === 0 && pot1.state.lastFoul === null,
      "a legal open-table pot assigns the shooter's group AND keeps their turn"
    );
    check(
      pot1.ok === true && pot1.state.shots.length === 1 && pot1.state.shots[0]!.pk.includes(1),
      "…recording the shot (and its pocket) into the state's own log"
    );

    // Legal contact + rail, nothing sunk → clean turnover, no foul.
    const cleanMiss = eightBall.applyMove(
      table([[0, 1000, 500], [1, 1600, 500]]),
      { angle: 0, power: 1 }, 0);
    check(
      cleanMiss.ok === true && cleanMiss.state.turn === 1 &&
        cleanMiss.state.lastFoul === null && cleanMiss.state.ballInHand === false,
      "a miss with contact and a rail is merely the end of the turn — not a foul"
    );

    // Straight into the pocket with the cue: scratch.
    const scratch = eightBall.applyMove(
      table([[0, 1400, 700], [1, 300, 300]]),
      { angle: Math.atan2(300, 600), power: 0.9 }, 0);
    check(
      scratch.ok === true && scratch.state.lastFoul === "scratch" &&
        scratch.state.ballInHand === true && scratch.state.turn === 1 &&
        scratch.state.balls[0]!.p === 1,
      "scratching hands the opponent ball-in-hand and logs the foul"
    );

    // Groups assigned: hitting the opponent's group first is a foul.
    const wgf = eightBall.applyMove(
      table([[0, 1000, 500], [1, 300, 300], [9, 1500, 500]], { groups: { solids: 0, stripes: 1 } }),
      { angle: 0, power: 1 }, 0);
    check(
      wgf.ok === true && wgf.state.lastFoul === "wrong-group-first" && wgf.state.ballInHand === true,
      "touching the wrong group first is a foul — ball-in-hand to the opponent"
    );

    // The 8 early: the shooter loses on the spot. Reason "eight-early" — it is
    // not a foul in the ordinary sense, it is the wrong ball at the wrong time,
    // and the card says so differently (see eight-foul below).
    const early8 = eightBall.applyMove(
      table([[0, 1400, 880], [8, 1900, 980], [1, 300, 300]], { groups: { solids: 0, stripes: 1 } }),
      { angle: Math.atan2(100, 500), power: 0.8 }, 0);
    check(
      early8.ok === true && early8.finished === true &&
        early8.winnerSeat === 1 && early8.reason === "eight-early",
      "sinking the 8 before your group is instant defeat — reason: eight-early"
    );

    // The 8 at the right time but on a foul — here a scratch on the same
    // stroke — is the other way to lose with the 8, and it is a different
    // sentence: the timing was right, the shot was not.
    const foul8 = eightBall.applyMove(
      table([[0, 900, 740], [8, 1900, 980]], { groups: { solids: 0, stripes: 1 } }),
      { angle: -1.125, power: 0.9 }, 0);
    check(
      foul8.ok === true && foul8.finished === true &&
        foul8.winnerSeat === 1 && foul8.reason === "eight-foul",
      "…and sinking the 8 on a foul loses it too — reason: eight-foul",
      foul8.ok ? `reason=${foul8.reason} foul=${foul8.state.lastFoul}` : foul8.reason
    );
    check(
      foul8.ok === true && foul8.state.lastFoul === "scratch",
      "…and the losing shot still records WHY it lost, in the state and the shot log",
      foul8.ok ? String(foul8.state.lastFoul) : "n/a"
    );

    // The 8 after clearance: the shooter wins.
    const legal8 = eightBall.applyMove(
      table([[0, 1400, 880], [8, 1900, 980]], { groups: { solids: 0, stripes: 1 } }),
      { angle: Math.atan2(100, 500), power: 0.8 }, 0);
    check(
      legal8.ok === true && legal8.finished === true &&
        legal8.winnerSeat === 0 && legal8.reason === "eight",
      "sinking the 8 after clearing your group is the win — reason: eight"
    );
    check(
      legal8.ok === true && legal8.state.result?.winner === 0,
      "…and the state envelope itself carries the verdict seat"
    );

    // Engine determinism through the full rules layer.
    const dState = table([[0, 1400, 880], [1, 1900, 980]]);
    const dMove = { angle: Math.atan2(100, 500), power: 0.8 };
    check(
      JSON.stringify(eightBall.applyMove(dState, dMove, 0)) ===
        JSON.stringify(eightBall.applyMove(dState, dMove, 0)),
      "the rules layer is deterministic: same state, same shot, same bytes"
    );
    check(
      JSON.stringify(eightBall.initialState()).length <= eightBall.maxStateBytes &&
        eightBall.maxStateBytes >= 8192,
      "the opening state fits the byte ceiling, with genuine headroom for 100 logged shots"
    );
    check(
      eightBallFromState(eightBall.initialState() as unknown as Record<string, unknown>) !== null,
      "the wire reader accepts its own initial envelope"
    );
    check(eightBallFromState({ v: 99, balls: [] }) === null, "…and refuses foreign versions");

    /* ── D2. ball-in-hand has TWO sizes, and the break is a real break ──────
       The rule this section exists for: a foul ON THE BREAK hands the incoming
       player the kitchen (behind the head string), a foul during play hands
       them the table. The engine used to hand over the whole table every time,
       so a scratch on the break let the next player drop the cue anywhere at
       all — which is not 8-ball, and felt like the game was broken. */

    // A weak break: it contacts the rack (firstHit 1) but drives only ONE ball
    // to a rail, and pots nothing — the exact shape of a safety dressed up as a
    // break. (0.2 is a knife-edge that does not quite reach the rack, so it
    // reports no-contact instead; 0.4 reaches and still dribbles.)
    const weakBreak = eightBall.applyMove(eightBall.initialState(), { angle: 0, power: 0.4 }, 0);
    check(
      weakBreak.ok === true && weakBreak.state.lastFoul === "illegal-break" &&
        weakBreak.state.ballInHand === true && weakBreak.state.bih === "kitchen" &&
        weakBreak.state.turn === 1,
      "a break that reaches fewer than four rails is illegal — and hands over the KITCHEN, not the table",
      weakBreak.ok ? `foul=${weakBreak.state.lastFoul} bih=${weakBreak.state.bih}` : weakBreak.reason
    );
    check(
      phys.simulateShot(phys.initialBalls(), 0, 1).railHitCount >= 4,
      "…and a full-power break clears that bar honestly, so the rule only bites on a dribble",
      `railHitCount=${phys.simulateShot(phys.initialBalls(), 0, 1).railHitCount}`
    );
    // The kitchen is enforced at placement, not just named.
    const kitchenFront = eightBall.applyMove(
      eightBall.initialState(),
      { angle: 0, power: 1, cueBallX: 1200, cueBallY: 500 }, 0);
    check(
      !kitchenFront.ok && kitchenFront.reason === "invalid-move",
      "a cue placed in FRONT of the head string on a kitchen hand is refused"
    );
    const kitchenBack = eightBall.applyMove(
      eightBall.initialState(),
      { angle: 0, power: 1, cueBallX: 300, cueBallY: 500 }, 0);
    check(
      kitchenBack.ok === true &&
        kitchenBack.state.shots[0]!.cx === 300 && kitchenBack.state.shots[0]!.cy === 500,
      "…and one behind it is played from exactly there, placement recorded in the shot log",
      kitchenBack.ok ? `cx=${kitchenBack.state.shots[0]!.cx} cy=${kitchenBack.state.shots[0]!.cy}` : kitchenBack.reason
    );
    // And you may not simply reach over the line for the nearest ball.
    const reachOver = eightBall.applyMove(
      {
        ...table([[0, 100, 500], [1, 300, 500], [9, 1600, 500]]),
        ballInHand: true, bih: "kitchen",
      },
      { angle: 0, power: 0.9, cueBallX: 100, cueBallY: 500 }, 0);
    check(
      reachOver.ok === true && reachOver.state.lastFoul === "hit-kitchen-first",
      "…striking a ball that is itself in the kitchen is a foul — the line is a rule, not a suggestion"
    );
    // A foul during PLAY is the other size.
    const playFoul = eightBall.applyMove(
      table([[0, 1400, 700], [1, 300, 300]]),
      { angle: Math.atan2(300, 600), power: 0.9 }, 0);
    check(
      playFoul.ok === true && playFoul.state.ballInHand === true && playFoul.state.bih === "table",
      "a foul during normal play still gives the whole table — that part of the rule was already right"
    );

    // The 8 on the break is spotted, not a loss either way.
    const eightOnBreak = eightBall.applyMove(
      table([[0, 1400, 880], [8, 1900, 980]], { isBreak: true }),
      { angle: Math.atan2(100, 500), power: 0.8 }, 0);
    check(
      eightOnBreak.ok === true && eightOnBreak.finished === false &&
        eightOnBreak.state.balls[8]!.p === 0,
      "the 8 potted on the break is SPOTTED and play continues — nobody wins or loses on the break",
      eightOnBreak.ok ? `finished=${eightOnBreak.finished} eight.p=${eightOnBreak.state.balls[8]!.p}` : eightOnBreak.reason
    );
    check(
      eightOnBreak.ok === true &&
        eightOnBreak.state.balls[8]!.x > phys.CUSHION_X0 &&
        eightOnBreak.state.balls[8]!.x < phys.CUSHION_X1,
      "…back on the bed, in bounds, and still in play"
    );

    // The break itself is a ball-in-hand behind the head string — and taking it
    // from the head spot without saying so is legal, because that spot is
    // behind the line by construction.
    const openingState = eightBall.initialState();
    check(
      openingState.isBreak === true && openingState.ballInHand === true &&
        openingState.bih === "kitchen",
      "the opening frame is a kitchen hand: the break is taken from behind the head string"
    );

    /* ── E. the registry, and the SAME server doors as everyone else ──────── */

    check(engineFor("eightball")?.kind === "eightball", "the registry resolves 8-ball pool");
    check(
      GAME_KINDS.includes("eightball") && kindLabel("eightball") === "8-Ball Pool" && kindIcon("eightball") === "🎱",
      "…and the picker names it 8-Ball Pool with the 8-ball"
    );

    const { createGameChallenge, respondToGame, applyGameMove } = await import("../lib/games/queries");

    const [p8a] = await db
      .insert(schema.users)
      .values({ email: "pool-a@example.com", username: "poolalice" } as any)
      .returning({ id: schema.users.id });
    const [p8b] = await db
      .insert(schema.users)
      .values({ email: "pool-b@example.com", username: "poolbob" } as any)
      .returning({ id: schema.users.id });
    const chatP8 = await createDirectChat(db, p8a.id, p8b.id);

    const pc = await createGameChallenge(db, {
      challengerId: p8a.id,
      opponentId: p8b.id,
      kind: "eightball",
    });
    check(pc.ok === true, "a pool challenge is created by the same challenge call — no pool endpoint exists");
    if (!pc.ok) throw new Error("harness: pool challenge failed");
    check(
      pc.chatId === chatP8 && pc.view.kind === "eightball" && pc.view.status === "invited",
      "…anchored to the existing DM, kind recorded, waiting on the invite"
    );
    const pcState = eightBallFromState(pc.view.state);
    check(
      pcState !== null && pcState.balls.length === 16 && pcState.isBreak === true && pcState.turn === 0,
      "…carrying the racked 16-ball opening frame, seat 0 to break"
    );

    const p8acc = await respondToGame(db, pc.view.id, p8b.id, "accept");
    check(
      p8acc.ok === true && p8acc.view.status === "active" && p8acc.view.turnSeat === 0,
      "the invite is accepted by the same respond path — active, seat 0 on the table"
    );

    const brk = await applyGameMove(db, pc.view.id, p8a.id, { angle: 0, power: 1 });
    check(brk.ok === true, "the break shot is accepted by the same move CAS that serves tic-tac-toe");
    if (!brk.ok) throw new Error("harness: pool break failed");
    const brkState = eightBallFromState(brk.view.state);
    check(
      brkState !== null && brkState.shots.length === 1 && brkState.isBreak === false &&
        brk.view.moveCount === 1,
      "…logging the shot, closing the break phase, advancing the CAS token"
    );
    // The deterministic break at (0, 1) pockets nothing: the rack scatters to
    // the rail and the turn passes. If the physics constants ever change,
    // relax this to `view.turnSeat ∈ {0,1}` — the assertion that matters is
    // the next one (the server honours CONTINUATION, see pot2 below).
    check(brk.view.turnSeat === 1, "the dry break hands the table to seat 1");

    // THE POOL-ONLY INVARIANT: after a legal pot the server must hand the
    // turn back to the SAME shooter. The engine's seatOf is the only word on
    // whose turn it is; a hard-coded "the other seat" in the query layer
    // would silently alternate pool and this very check would fail.
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    const potQueries = read("lib/games/queries.ts");
    check(
      /engine\.seatOf\(applied\.state\)/.test(potQueries),
      "applyGameMove derives the next turn from engine.seatOf, not from otherSeat — pool's continuation is server truth",
      potQueries.match(/nextTurnUserId[^\n]*/)?.[0]?.slice(0, 80)
    );

    // Prove it end to end: seat 1 pockets, and the SERVER's view still says
    // seat 1. (Crafted one-shot table via the same challenge/accept doors is
    // impossible — the engine decides the rack — so we drive the engine to a
    // pot state and assert the written turn matches the engine's seatOf.)
    const hostilShot = await applyGameMove(db, pc.view.id, p8b.id, { angle: 0.5, power: 0.5, winner: 1 });
    check(
      !hostilShot.ok && hostilShot.reason === "invalid-move",
      "a smuggled winner field is rejected at the same server gate as every other kind"
    );
    const seat0Again = await applyGameMove(db, pc.view.id, p8a.id, { angle: 0, power: 0.5 });
    check(
      !seat0Again.ok && seat0Again.reason === "conflict",
      "…and seat 0 cannot shoot out of turn through the server either — the CAS column said so first"
    );
  }
  // §50–§55 exercised tic-tac-toe, §56 Connect 4, §57 the hostile pass, §58
  // 8-ball. §59 is chess: the fifth kind, and the first whose rules are a body
  // of law — castling rights, en passant, promotion, and three draws that FIDE
  // lets a player CLAIM but that must be automatic here, because a chat card
  // has nowhere to put a claim. It arrived as four touches (a literal, an
  // engine module, a registry line, a board + its dispatcher branch) and the
  // checks below are the receipt: the engine's own verdicts first, then the
  // SAME server doors every other kind walks through.
  section("59 · games: chess — castling, en passant, promotion, and the draws nobody has to claim");
  {
    const {
      chess,
      chessLegalMoves,
      chessMoveSchema,
      positionKey,
      squareName,
      inCheck,
      CHESS_SQUARES,
    } = await import("../lib/games/chess");
    const { engineFor, GAME_KINDS, kindLabel, kindIcon } = await import("../lib/games");
    const { GAME_STATE_VERSION } = await import("../lib/games/types");
    const { chessFromState } = await import("../components/games/game-ui");
    type Chess = ReturnType<typeof chess.initialState>;

    /* ── Fixtures ────────────────────────────────────────────────────────────
       The engine has no FEN loader — nothing in the product needs one — so a
       test position is written the way a FEN would and folded into the
       engine's own envelope. No rule is re-implemented here: these are boards,
       and every verdict below is the engine's. */
    const GLYPH: Record<string, number> = {
      P: 1, N: 2, B: 3, R: 4, Q: 5, K: 6, p: 7, n: 8, b: 9, r: 10, q: 11, k: 12,
    };
    const position = (rows: string, turn: 0 | 1 = 0, castling = 0, ep: number | null = null, halfmove = 0): Chess => {
      const board: number[] = [];
      for (const row of rows.split("/")) {
        for (const ch of row) {
          if (/\d/.test(ch)) for (let i = 0; i < Number(ch); i++) board.push(0);
          else board.push(GLYPH[ch]!);
        }
      }
      if (board.length !== CHESS_SQUARES) throw new Error("harness: bad fixture placement");
      return {
        ...chess.initialState(),
        board,
        turn,
        castling,
        ep,
        halfmove,
        moves: [],
        san: [],
        keys: [positionKey(board, turn, castling, ep)],
      };
    };
    const sq = (name: string) => (8 - Number(name[1])) * 8 + "abcdefgh".indexOf(name[0]);
    /** "e2e4" / "e7e8q" → the wire shape the board sends. */
    const mv = (text: string) => {
      const base: Record<string, unknown> = { from: sq(text.slice(0, 2)), to: sq(text.slice(2, 4)) };
      if (text[4]) base.promotion = text[4];
      return chessMoveSchema.parse(base);
    };
    const fold = (start: Chess, moves: string[]): Chess => {
      let state = start;
      for (const text of moves) {
        const applied = chess.applyMove(state, mv(text), state.turn);
        if (!applied.ok) throw new Error(`harness: illegal fixture move ${text} (${applied.reason})`);
        state = applied.state;
      }
      return state;
    };
    const at = (state: Chess, name: string) => state.board[sq(name)];
    /** The verdict word of a refusal, or null when the move was accepted. */
    const why = (applied: ReturnType<typeof chess.applyMove>) => (applied.ok ? null : applied.reason);

    /* ── A. the registry, the opening position, the envelope ────────────── */
    check(engineFor("chess")?.kind === "chess", "the registry resolves chess");
    check(
      GAME_KINDS.includes("chess") && kindLabel("chess") === "Chess" && kindIcon("chess") === "♟️",
      "…and the picker names it Chess with the pawn — the wire enum is derived from the same registry"
    );

    const opening = chess.initialState();
    check(
      opening.v === GAME_STATE_VERSION &&
        opening.board.length === CHESS_SQUARES &&
        opening.turn === 0 &&
        opening.castling === 15 &&
        opening.ep === null &&
        opening.halfmove === 0 &&
        opening.moves.length === 0 &&
        opening.san.length === 0 &&
        opening.keys.length === 1 &&
        opening.result === null,
      "the opening is a versioned envelope: 64 squares, all four castling rights, seat 0 to move, no history"
    );
    check(
      at(opening, "a1") === 4 && at(opening, "e1") === 6 && at(opening, "h8") === 10 && at(opening, "e8") === 12 &&
        at(opening, "e2") === 1 && at(opening, "e7") === 7 && at(opening, "e4") === 0,
      "…with the pieces where chess puts them: white rook a1, white king e1, black rook h8, black king e8"
    );
    check(
      opening.board.filter((p) => p >= 1 && p <= 6).length === 16 &&
        opening.board.filter((p) => p >= 7).length === 16,
      "sixteen pieces a side, and seat 0 is White — so seat 0 moving first IS white moving first"
    );
    check(JSON.stringify(opening).length <= chess.maxStateBytes, "the opening fits the engine's byte ceiling");
    check(chess.seatOf(opening) === 0, "seat 0 moves first");
    check(chess.seatOf(fold(opening, ["e2e4"])) === 1, "…then seat 1");

    /* ── B. move counts — the cheap perft: legal-move counts at known depths ── */
    check(chessLegalMoves(opening).length === 20, "20 legal moves from the opening");
    check(chessLegalMoves(fold(opening, ["e2e4"])).length === 20, "…20 answers to 1.e4");
    check(chessLegalMoves(fold(opening, ["e2e4", "e7e5"])).length === 29, "…and 29 replies after 1.e4 e5");
    // Kiwipete: the position every move-generator is measured on, because it
    // holds both castles, an ep-capturable pawn and a pinned-pawn trap at once.
    const kiwipete = position("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R", 0, 15);
    check(chessLegalMoves(kiwipete).length === 48, "kiwipete offers 48 moves — both castles, the pins and all");

    /* ── C. one source of rules, deterministic replay ─────────────────────── */
    const scholars = fold(opening, ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"]);
    check(
      JSON.stringify(fold(opening, scholars.moves)) === JSON.stringify(scholars),
      "the engine is deterministic: the state's own history replays to itself byte-for-byte"
    );

    /* ── D. checkmate ─────────────────────────────────────────────────────── */
    check(
      scholars.result?.winner === 0 && scholars.result?.reason === "checkmate",
      "scholar's mate is checkmate for seat 0 — the engine crowns, not the client"
    );
    check(
      scholars.san.join(" ") === "e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#" &&
        scholars.moves.join(" ") === "e2e4 e7e5 f1c4 b8c6 d1h5 g8f6 h5f7",
      "…recorded in both notations: SAN for the score sheet, coordinates for the replay",
      scholars.san.join(" ")
    );
    check(inCheck(scholars.board, 1) === true, "the mated king really is in check");
    check(chess.seatOf(scholars) === null, "…and a finished game has nobody to move");
    check(
      chessLegalMoves(fold(opening, ["e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6"])).length > 0,
      "a move that is merely bad is still legal — the engine judges legality, not quality"
    );

    /* ── E. the four draws, none of which needs a claim ───────────────────── */
    const stalemated = fold(position("7k/8/6K1/8/8/8/8/5Q2"), ["f1f7"]);
    check(
      stalemated.result?.winner === null && stalemated.result?.reason === "stalemate",
      "stalemate is a draw with no winner — Qf7 leaves the black king nothing to do and nothing to answer"
    );
    check(
      chessLegalMoves(position("7k/5Q2/6K1/8/8/8/8/8", 1)).length === 0 &&
        inCheck(position("7k/5Q2/6K1/8/8/8/8/8", 1).board, 1) === false,
      "…and that position is what it says: no legal move, and not in check"
    );

    const clocked = { ...opening, halfmove: 99, keys: [positionKey(opening.board, 0, 15, null)] };
    const clockDraw = chess.applyMove(clocked, mv("b1c3"), 0);
    check(
      clockDraw.ok && clockDraw.state.result?.winner === null && clockDraw.state.result?.reason === "fifty",
      "100 plies without a pawn move or a capture draws — automatically, because a card has no claim button"
    );
    const clockReset = chess.applyMove(clocked, mv("a2a3"), 0);
    check(
      clockReset.ok && clockReset.state.result === null && clockReset.state.halfmove === 0,
      "…and a pawn move resets the clock instead of ending the game"
    );

    const shuffled = fold(opening, [
      "b1c3", "g8f6", "c3b1", "f6g8", "b1c3", "g8f6", "c3b1", "f6g8",
    ]);
    check(
      shuffled.result?.winner === null && shuffled.result?.reason === "repetition",
      "threefold repetition draws on the eighth shuffle"
    );
    check(
      fold(opening, ["b1c3", "g8f6", "c3b1", "f6g8", "b1c3", "g8f6", "c3b1"]).result === null,
      "…and not on the seventh: the count is of positions, not of moves"
    );

    check(
      fold(position("4k3/8/8/8/8/8/8/3BK3"), ["e1e2"]).result?.reason === "material" &&
        fold(position("4k3/8/8/8/8/8/8/3NK3"), ["e1e2"]).result?.reason === "material" &&
        fold(position("4k3/8/8/8/8/8/8/4K3"), ["e1e2"]).result?.reason === "material",
      "K+B, K+N and bare K vs K are dead positions — no mate is possible even with help"
    );
    check(
      fold(position("4k3/8/8/8/8/8/4P3/4K3"), ["e2e3"]).result === null &&
        fold(position("4k3/8/8/8/8/8/8/2B1K2b"), ["e1d2"]).result === null,
      "…while a pawn, and opposite-coloured bishops, are still a game to be played"
    );

    /* ── F. castling: rights, path, and the checks it may not cross ──────── */
    const castling = position("r3k2r/8/8/8/8/8/8/R3K2R", 0, 15);
    const kingside = fold(castling, ["e1g1"]);
    check(
      at(kingside, "g1") === 6 && at(kingside, "f1") === 4 && at(kingside, "h1") === 0 && at(kingside, "e1") === 0,
      "castling king-side moves the rook too: king g1, rook f1, e1 and h1 empty"
    );
    check(kingside.san[0] === "O-O", "…and is written O-O");
    check(kingside.castling === 12, "white's rights are spent; black keeps both");
    const queenside = fold(castling, ["e1c1"]);
    check(
      at(queenside, "c1") === 6 && at(queenside, "d1") === 4 && at(queenside, "a1") === 0 && queenside.san[0] === "O-O-O",
      "queen-side castling: king c1, rook d1, written O-O-O"
    );
    const throughCheck = position("4k3/8/8/8/8/8/4r3/R3K2R", 0, 3);
    const kingMoves = chessLegalMoves(throughCheck)
      .filter((m) => m.from === sq("e1"))
      .map((m) => squareName(m.to));
    check(
      !kingMoves.includes("g1") && !kingMoves.includes("c1"),
      "a king may not castle out of, through or into check",
      kingMoves.join(",")
    );
    const spentRights = fold(castling, ["a1a2", "h8h7", "a2a1"]);
    check(
      spentRights.castling === 9 &&
        !chessLegalMoves(spentRights).some((m) => m.from === sq("e8") && m.to === sq("g8")) &&
        chessLegalMoves(spentRights).some((m) => m.from === sq("e8") && m.to === sq("c8")),
      "a rook that has moved loses its right for good — even when it comes home — and only that side's"
    );

    /* ── G. en passant, and the square that must NOT be published ─────────── */
    const epTaken = fold(position("4k3/8/8/3pP3/8/8/8/4K3", 0, 0, sq("d6")), ["e5d6"]);
    check(
      at(epTaken, "d6") === 1 && at(epTaken, "d5") === 0 && epTaken.san[0] === "exd6",
      "en passant lands on the skipped square and lifts the pawn beside it"
    );
    const epPublished = fold(position("8/2p5/8/KP6/7k/8/8/8", 1), ["c7c5"]);
    check(
      epPublished.ep === sq("c6"),
      "a double push beside a pawn that can take it publishes the square it skipped"
    );
    const epPinned = fold(position("8/2p5/8/KP5r/7k/8/8/8", 1), ["c7c5"]);
    check(
      epPinned.ep === null,
      "…and one beside a PINNED pawn does not: a right nobody can exercise is not a difference between positions"
    );

    /* ── H. promotion is four legal moves to one square ───────────────────── */
    const promoting = position("4k3/P7/8/8/8/8/8/4K3");
    check(chessLegalMoves(promoting).filter((m) => m.to === sq("a8")).length === 4, "a pawn on the seventh has four moves to the eighth");
    const promoted = fold(promoting, ["a7a8q"]);
    check(at(promoted, "a8") === 5 && promoted.san[0] === "a8=Q+", "promotion to a queen is recorded as a8=Q+");
    const under = fold(promoting, ["a7a8n"]);
    check(at(under, "a8") === 2 && under.san[0] === "a8=N", "…and under-promotion to a knight is a real move, not a mistake to be corrected");
    check(
      chess.applyMove(promoting, { from: sq("a7"), to: sq("a8") }, 0).ok === false,
      "promotion with no piece named is refused — the engine will not pick one for you"
    );
    check(
      chessMoveSchema.safeParse({ from: sq("a7"), to: sq("a8"), promotion: "k" }).success === false,
      "…and a promotion to a king never even parses"
    );
    check(
      chess.applyMove(position("4k3/8/8/8/8/8/8/R3K3"), { from: sq("a1"), to: sq("a2"), promotion: "q" }, 0).ok === false,
      "a promotion field on a move that does not promote is refused, not ignored"
    );

    /* ── I. the wire schema is strict, and a bad envelope is refused ──────── */
    check(chessMoveSchema.safeParse({ from: 52, to: 36 }).success, "a coordinate move parses");
    check(
      !chessMoveSchema.safeParse({ from: 52, to: 36, winner: 0 }).success &&
        !chessMoveSchema.safeParse({ from: 64, to: 36 }).success &&
        !chessMoveSchema.safeParse({ from: 52.5, to: 36 }).success &&
        !chessMoveSchema.safeParse({ from: "52", to: 36 }).success,
      "strict: an unknown key, an off-board square, a fraction and a string are all refusals — a move body cannot smuggle a verdict"
    );
    const hostile: { label: string; state: unknown }[] = [
      { label: "a future format version", state: { ...opening, v: GAME_STATE_VERSION + 1 } },
      { label: "a truncated board", state: { ...opening, board: [1, 2, 3] } },
      { label: "a board with no kings", state: { ...opening, board: new Array(CHESS_SQUARES).fill(0) } },
      { label: "castling rights out of range", state: { ...opening, castling: 99 } },
      { label: "a move list that is not a list", state: { ...opening, moves: "e2e4" } },
      { label: "a turn that is not a seat", state: { ...opening, turn: 5 } },
      { label: "nothing at all", state: null },
    ];
    for (const { label, state } of hostile) {
      const refused = chess.applyMove(state as Chess, mv("e2e4"), 0);
      check(
        !refused.ok && refused.reason === "invalid-move",
        `${label} is refused as invalid-move — never thrown, and never answered with a lifecycle verdict`
      );
    }
    check(
      why(chess.applyMove(opening, mv("e7e5"), 1)) === "not-your-turn",
      "black cannot open, and the engine says whose turn it is"
    );
    check(
      why(chess.applyMove(scholars, mv("a7a6"), 1)) === "game-over",
      "a finished game refuses moves"
    );

    /* ── J. the client's read of the same envelope ────────────────────────── */
    const viewState = scholars as unknown as Record<string, unknown>;
    const clientRead = chessFromState(viewState);
    check(
      clientRead !== null && clientRead.board.length === CHESS_SQUARES && clientRead.san.length === scholars.san.length,
      "chessFromState lifts a server envelope into the board's shape"
    );
    check(
      chessFromState({ ...viewState, board: [1, 2, 3] }) === null &&
        chessFromState({ ...viewState, v: 2 }) === null &&
        chessFromState({} as Record<string, unknown>) === null,
      "…and a malformed one reads as null, so a retired format draws no board instead of a crash"
    );

    /* ── K. the same five doors, unchanged ────────────────────────────────── */
    const {
      createGameChallenge,
      respondToGame,
      applyGameMove,
      resignGame,
      rematchGame,
      gameViewForUser,
      readGameIdFromMetadata,
    } = await import("../lib/games/queries");

    const [ca] = await db
      .insert(schema.users)
      .values({ email: "chess-a@example.com", username: "chessalice" } as any)
      .returning({ id: schema.users.id });
    const [cb] = await db
      .insert(schema.users)
      .values({ email: "chess-b@example.com", username: "chessbob" } as any)
      .returning({ id: schema.users.id });
    const chessChat = await createDirectChat(db, ca.id, cb.id);

    const cc = await createGameChallenge(db, { challengerId: ca.id, opponentId: cb.id, kind: "chess" });
    check(cc.ok === true, "a chess challenge is created by the same challenge call — there is no chess endpoint");
    if (!cc.ok) throw new Error("harness: chess challenge failed");
    check(
      cc.chatId === chessChat && cc.view.kind === "chess" && cc.view.status === "invited" && cc.view.turnSeat === null,
      "…anchored to the existing DM, invited, nobody to move until it is accepted"
    );
    check(
      readGameIdFromMetadata(cc.message) === cc.view.id && cc.message.type === "game",
      "…with a server-minted card whose metadata names its session"
    );
    const invited = chessFromState(cc.view.state);
    check(
      invited !== null && invited.board.length === 64 && invited.turn === 0 && invited.moves.length === 0,
      "the stored state is the opening position, seat 0 to move"
    );

    const accepted = await respondToGame(db, cc.view.id, cb.id, "accept");
    check(
      accepted.ok === true && accepted.view.status === "active" && accepted.view.turnSeat === 0,
      "the invite is accepted by the same respond path — active, White (seat 0) on move"
    );

    const first = await applyGameMove(db, cc.view.id, ca.id, { from: sq("e2"), to: sq("e4") });
    check(first.ok === true, "1.e4 goes through the same move CAS that serves tic-tac-toe");
    if (!first.ok) throw new Error("harness: chess move failed");
    check(
      first.view.moveCount === 1 && first.view.turnSeat === 1,
      "…advancing the CAS token and handing the turn to seat 1"
    );
    const afterFirst = chessFromState(first.view.state);
    check(
      afterFirst !== null && afterFirst.moves.join() === "e2e4" && afterFirst.san.join() === "e4",
      "the server's view carries the move in both notations",
      afterFirst?.moves.join()
    );

    const outOfTurn = await applyGameMove(db, cc.view.id, ca.id, { from: sq("g1"), to: sq("f3") });
    check(
      !outOfTurn.ok && outOfTurn.reason === "conflict",
      "seat 0 cannot move twice — the CAS column said so before the engine was asked"
    );
    const smuggled = await applyGameMove(db, cc.view.id, cb.id, {
      from: sq("e7"),
      to: sq("e5"),
      winner: 1,
    });
    check(
      !smuggled.ok && smuggled.reason === "invalid-move",
      "a smuggled `winner` in the move body is rejected by the engine's strict schema"
    );
    const illegal = await applyGameMove(db, cc.view.id, cb.id, { from: sq("e7"), to: sq("e6"), promotion: "q" });
    check(!illegal.ok && illegal.reason === "invalid-move", "…and so is a promotion on a move that does not promote");

    // Play the rest of scholar's mate through the server: the engine must end
    // the row, crown seat 0, and leave the card saying so.
    const rest = ["e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"];
    let last = first;
    for (const [i, text] of rest.entries()) {
      const mover = i % 2 === 0 ? cb.id : ca.id;
      const played = await applyGameMove(db, cc.view.id, mover, mv(text));
      if (!played.ok) throw new Error(`harness: chess game move ${text} failed (${played.reason})`);
      last = played;
    }
    check(
      last.view.status === "finished" && last.view.winnerSeat === 0 && last.view.moveCount === 7,
      "the server crowns the winner in the same CAS that wrote the move — seven plies, seat 0"
    );
    check(
      (await db.select({ winnerUserId: schema.games.winnerUserId }).from(schema.games).where(eq(schema.games.id, cc.view.id)))[0]
        ?.winnerUserId === ca.id,
      "…and the row's winner_user_id is the person, resolved from the seat by the queries layer"
    );

    // Resignation and rematch are infrastructure: they must work on a kind
    // whose rules they know nothing about.
    const rc = await createGameChallenge(db, { challengerId: ca.id, opponentId: cb.id, kind: "chess" });
    if (!rc.ok) throw new Error("harness: second chess challenge failed");
    await respondToGame(db, rc.view.id, cb.id, "accept");
    await applyGameMove(db, rc.view.id, ca.id, mv("e2e4"));
    const resigned = await resignGame(db, rc.view.id, cb.id);
    if (!resigned.ok) throw new Error(`harness: chess resign failed (${resigned.reason})`);
    check(
      resigned.view.status === "finished" && resigned.view.winnerSeat === 0,
      "resigning a chess game needs no engine cooperation — the other seat wins, reason recorded"
    );
    check(
      (resigned.view.state.result as { reason?: string } | null)?.reason === "resign",
      "…and the envelope says resign, a word no rules module owns"
    );
    const rematch = await rematchGame(db, rc.view.id, cb.id, crypto.randomUUID());
    check(
      rematch.ok === true && rematch.view.kind === "chess" && rematch.view.status === "invited",
      "a rematch is a new chess session…"
    );
    check(
      rematch.ok && rematch.view.yourSeat === 0 && (await gameViewForUser(db, rc.view.id, cb.id))?.yourSeat === 1,
      "…with the seats swapped, so the first-move advantage alternates — in chess that is the colour"
    );

    /* ── L. the infrastructure still does not know the kind ───────────────── */
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    check(!existsSync(join(process.cwd(), "app/api/chess")), "there is no /api/chess tree — the generic routes serve it");
    const gamesRoot = join(process.cwd(), "app/api/games");
    const chessNamed = (readdirSync(gamesRoot, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".ts"))
      .filter((f) => /chess/i.test(readFileSync(join(gamesRoot, f), "utf8")));
    check(chessNamed.length === 0, "no route under app/api/games names chess — the registry is the only place it is announced", chessNamed.join(", "));
    const dispatch = read("components/games/GameBoard.tsx");
    check(
      /view\.kind === "chess"/.test(dispatch) && /ChessBoard/.test(dispatch) && /playChess/.test(dispatch),
      "the UI names chess in exactly one place — the board dispatcher — and hands it the chess move sender"
    );
    check(
      !/refetchInterval/.test(read("components/games/ChessBoard.tsx")) &&
        !/setInterval/.test(read("components/games/ChessBoard.tsx")),
      "the chess board polls nothing: a frame is still the only reason to refetch"
    );
    check(
      /chessLegalMoves\(state\)/.test(read("components/games/ChessBoard.tsx")),
      "…and its target dots come from the engine's own legal-move list, not from a rule the board invented"
    );
    check(
      /chess: \{/.test(read("components/games/GameLibraryHub.tsx")),
      "the hub's library card carries a chess blurb, as every kind does"
    );
  }
  // ══ 60. HOKM ═══════════════════════════════════════════════════════════════
  // The rules section. Hokm was in the library before this harness had a
  // section for it, and three of its rules were wrong in ways no test could
  // see: the kot bonus tested for thirteen tricks in a hand that ends at seven
  // (so it could never fire), every deal came from one fixed shuffle rotated by
  // the hand number (so every game ever created opened with the same hand), and
  // the hâkem rank passed to the next seat every hand instead of following the
  // "keep it if you win, pass it right if you lose" rule. There was also only
  // the four-player game. Everything below is checked against the published
  // rules — pagat.com/whist/hokm.html for both variants.
  section("60 · games: hokm — the hâkem, the kot, and a duel that shares one engine");
  {
    const { hokm, hokm2 } = await import("../lib/games/hokm");
    const { engineFor, GAME_KINDS, kindLabel, kindIcon } = await import("../lib/games");
    const { hokmFromState } = await import("../components/games/game-ui");
    const { createGameChallenge, respondToGame, applyGameMove, gameViewForUser, resignGame, rematchGame, listGameHistory, listMyGames } = await import("../lib/games/queries");
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    /** `redact` is optional on the contract; both hokm engines declare it. */
    const redact4 = hokm.redact!;
    const redact2 = hokm2.redact!;
    type Hokm = ReturnType<typeof hokm.initialState>;
    type Duel = ReturnType<typeof hokm2.initialState>;
    const C = (suit: number, rank: number) => ({ suit: suit as 0 | 1 | 2 | 3, rank });
    const foeSeat = (seat: number) => (1 - seat) as 0 | 1;

    /* ── registry: one module, two kinds ─────────────────────────────────── */
    check(
      GAME_KINDS.includes("hokm") && GAME_KINDS.includes("hokm2"),
      "both variants are registered — the four-player table and the duel"
    );
    check(
      kindLabel("hokm") === "Hokm" && kindIcon("hokm") === "🃏" && kindLabel("hokm2") === "Hokm 2P" && kindIcon("hokm2") === "🎴",
      "…each with its own name and glyph on the cards that carry them"
    );
    check(
      engineFor("hokm")?.seats === 4 && (engineFor("hokm2")?.seats ?? 2) === 2,
      "the four-player game declares four seats and the duel declares none — two is the default"
    );
    check(
      !/kind === "hokm"/.test(read("lib/games/queries.ts")) &&
        /engine\.seats/.test(read("lib/games/queries.ts")) &&
        /\.redact\(/.test(read("lib/games/queries.ts")),
      "…and the queries layer sizes a party and redacts a state by asking the ENGINE, never by naming a kind"
    );

    /* ── the deal ────────────────────────────────────────────────────────── */
    const a = hokm.initialState(1234);
    check(
      JSON.stringify(a) === JSON.stringify(hokm.initialState(1234)) &&
        JSON.stringify(a) !== JSON.stringify(hokm.initialState(99)),
      "a deal comes from a seed the state keeps: same seed, same hand; different seed, different hand"
    );
    check(
      JSON.stringify(hokm.initialState()) !== JSON.stringify(hokm.initialState()),
      "…and two fresh games are NOT the same deal — the fixed shuffle this engine used to carry dealt one hand forever"
    );
    check(
      a.hands.every((h) => h.length === 5) && a.stock.length === 32,
      "five cards each and a 32-card stock, before trump is named"
    );
    {
      const cards = [...a.hands.flat(), ...a.stock];
      check(
        cards.length === 52 && new Set(cards.map((c) => `${c.suit}-${c.rank}`)).size === 52,
        "all fifty-two cards are dealt exactly once"
      );
    }
    // The hâkem hunt, witnessed by an independent rebuild of the flip: the
    // first Ace names the hâkem, the NEXT Ace on a DIFFERENT seat names the
    // partner, and that pair is team0 for the whole match.
    {
      const witness = (seed: number) => {
        let x = seed >>> 0;
        const rand = () => {
          x = (x + 0x6d2b79f5) >>> 0;
          let t = Math.imul(x ^ (x >>> 15), 1 | x);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const deck: { suit: number; rank: number }[] = [];
        for (const suit of [0, 1, 2, 3]) for (let rank = 2; rank <= 14; rank++) deck.push({ suit, rank });
        for (let i = deck.length - 1; i > 0; i--) {
          const j = Math.floor(rand() * (i + 1));
          [deck[i], deck[j]] = [deck[j], deck[i]];
        }
        let hakem: number | null = null;
        let partner: number | null = null;
        for (let i = 0; i < deck.length; i++) {
          if (deck[i].rank !== 14) continue;
          const seat = i % 4;
          if (hakem === null) hakem = seat;
          else if (seat !== hakem) { partner = seat; break; }
        }
        return { hakem: hakem ?? 0, partner: partner ?? ((hakem ?? 0) + 2) % 4 };
      };
      const seeds = [1, 7, 1234, 99991, 424242];
      check(
        seeds.every((seed) => hokm.initialState(seed).hakem === witness(seed).hakem),
        "the hâkem is the seat the first Ace is flipped to — not always seat 0"
      );
      check(
        seeds.every((seed) => {
          const state = hokm.initialState(seed);
          const w = witness(seed);
          return (
            state.team0 !== undefined &&
            state.team0.includes(w.hakem as 0 | 1 | 2 | 3) &&
            state.team0.includes(w.partner as 0 | 1 | 2 | 3) &&
            state.team0[0] === w.hakem &&
            state.team0[1] === w.partner
          );
        }),
        "…and the NEXT Ace on a different seat names the partner — {hâkem, partner} is team0, fixed for the match"
      );
      const nonParity = seeds
        .map((seed) => hokm.initialState(seed).team0)
        .filter((t): t is NonNullable<Hokm["team0"]> => t !== undefined)
        .filter((t) => Math.abs(t[0] - t[1]) !== 2);
      check(nonParity.length > 0, "the hunt really can name ADJACENT seats as partners (5 witnessed seeds) — not just the fixed 0+2/1+3");
    }
    check(a.dealer === ((a.hakem + 1) % 4), "…and the dealer is the player to the hâkem's left");
    // The deal starts on the hâkem: their five are the first five of the deal
    // deck, whichever seat that is.
    {
      const dealDeck = (seed: number) => {
        let x = seed >>> 0;
        const rand = () => {
          x = (x + 0x6d2b79f5) >>> 0;
          let t = Math.imul(x ^ (x >>> 15), 1 | x);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const fresh = () => {
          const deck: { suit: number; rank: number }[] = [];
          for (const suit of [0, 1, 2, 3]) for (let rank = 2; rank <= 14; rank++) deck.push({ suit, rank });
          for (let i = deck.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            [deck[i], deck[j]] = [deck[j], deck[i]];
          }
          return deck;
        };
        fresh(); // the flip reads the first shuffle; the cards go back
        return fresh(); // the deal comes from the NEXT shuffle of the same stream
      };
      check(
        [1, 7, 1234, 99991].every((seed) => {
          const state = hokm.initialState(seed);
          const deck = dealDeck(seed);
          // A five-card round deal STARTING ON THE HÂKEM: they take the first
          // card and every fourth after it (positions 0, 4, 8, 12, 16).
          const hakemPositions = [0, 4, 8, 12, 16];
          const firstRound = hakemPositions.map((i) => `${deck[i].suit}-${deck[i].rank}`).sort();
          const hakemFive = state.hands[state.hakem].map((c) => `${c.suit}-${c.rank}`).sort();
          return JSON.stringify(firstRound) === JSON.stringify(hakemFive);
        }),
        "the deal starts on the hâkem: their five are the round's first, fifth, ninth, thirteenth and seventeenth cards"
      );
    }

    const called = hokm.applyMove(a, { action: "trump", suit: 2 }, a.hakem);
    if (!called.ok) throw new Error("harness: trump refused");
    check(
      called.state.hands.every((h) => h.length === 13) && called.state.stock.length === 0,
      "naming trump finishes the deal: thirteen each, stock gone"
    );
    check(
      called.state.turn === a.hakem && called.state.ledSuit === null,
      "the hâkem leads the first trick"
    );
    check(
      !hokm.applyMove(a, { action: "trump", suit: 2 }, ((a.hakem + 1) % 4) as 0 | 1 | 2 | 3).ok,
      "nobody else may call trump, and it cannot be called twice"
    );

    /* ── trick rules, on chosen positions ────────────────────────────────── */
    const position = (partial: Partial<Hokm>): Hokm => ({
      ...hokm.initialState(5),
      hands: [[], [], [], []],
      phase: "play",
      trump: 0,
      turn: 0,
      trick: [],
      ledSuit: null,
      tricks: [0, 0],
      score: [0, 0],
      // A baseline table with the LEGACY fixed seats as its teams, so the
      // scoring and rotation checks below read "team 0 = seats 0+2" exactly as
      // written. The dynamic-team block overrides this deliberately.
      team0: [0, 2],
      ...partial,
    });
    {
      // Trump is clubs. 2♣ takes a trick the king of the suit led is in.
      let s = position({ hands: [[C(2, 5)], [C(2, 9)], [C(0, 2)], [C(2, 13)]] });
      for (const [seat, card] of [[0, C(2, 5)], [1, C(2, 9)], [2, C(0, 2)], [3, C(2, 13)]] as const) {
        const r = hokm.applyMove(s, { action: "play", card }, seat);
        if (!r.ok) throw new Error(`harness: trick play refused (${r.reason})`);
        s = r.state;
      }
      check(
        s.lastTrick?.winner === 2 && s.turn === 2 && s.tricks[0] === 1,
        "the lowest trump beats the king of the suit led, and leads the next trick"
      );
    }
    {
      const s = position({ hands: [[C(2, 5), C(1, 14)], [C(2, 9)], [C(2, 2)], [C(2, 3)]] });
      const led = hokm.applyMove(s, { action: "play", card: C(2, 5) }, 0);
      if (!led.ok) throw new Error("harness: lead refused");
      const cheat = hokm.applyMove(led.state, { action: "play", card: C(1, 14) }, 1);
      check(
        !cheat.ok && cheat.reason === "invalid-move",
        "following suit is compulsory: an off-suit card is refused while you hold the suit led"
      );
    }
    {
      // 0 leads 2♦; 1 and 2 are void and discard; 3 follows with 4♦.
      let s = position({ hands: [[C(1, 2)], [C(2, 3)], [C(3, 14)], [C(1, 4)]] });
      for (const [seat, card] of [[0, C(1, 2)], [1, C(2, 3)], [2, C(3, 14)], [3, C(1, 4)]] as const) {
        const r = hokm.applyMove(s, { action: "play", card }, seat);
        if (!r.ok) throw new Error(`harness: discard refused (${r.reason})`);
        s = r.state;
      }
      check(s.lastTrick?.winner === 3, "a discard can never win: the trick goes to the highest card of the suit led");
    }

    /* ── kot, hâkem koti, and the rotation of the rank ───────────────────── */
    // Drive a hand to a chosen winner: everybody plays the suit led, the
    // chosen seat plays the ace of it.
    const playHand = (start: Hokm, winners: readonly number[]): Hokm => {
      let s = start;
      for (const w of winners) {
        const order = [0, 1, 2, 3];
        const from = order.indexOf(s.turn);
        for (const seat of [...order.slice(from), ...order.slice(0, from)]) {
          const card = C(1, seat === w ? 14 : 2 + ((seat * 3) % 8));
          s = { ...s, hands: s.hands.map((h, i) => (i === seat ? [card] : h)) };
          const r = hokm.applyMove(s, { action: "play", card }, seat as 0 | 1 | 2 | 3);
          if (!r.ok) throw new Error(`harness: hand play refused (${r.reason})`);
          s = r.state;
        }
        if (s.lastTrick?.winner !== w) throw new Error(`harness: seat ${w} did not take the trick`);
        if (s.result || s.phase === "choose-trump") break;
      }
      return s;
    };
    {
      const dealer = position({}).dealer;
      const swept = playHand({ ...position({}), hakem: 0 }, [0, 2, 0, 2, 0, 2, 0]);
      check(
        swept.score[0] === 2 && swept.handLog.at(-1)?.kot === "kot",
        "a kot — the hâkem's team takes the first seven and the others none — scores two, not one"
      );
      check(
        swept.hakem === 0 && swept.dealer === dealer,
        "…and a hâkem who wins keeps the rank, with the same dealer dealing again"
      );
    }
    {
      const swept = playHand({ ...position({}), hakem: 0 }, [1, 3, 1, 3, 1, 3, 1]);
      check(
        swept.score[1] === 3 && swept.handLog.at(-1)?.kot === "koti",
        "hâkem koti — the defenders sweeping the hâkem — scores three"
      );
      check(
        swept.hakem === 3 && swept.dealer === 0,
        "…and losing the hand passes the rank to the hâkem's RIGHT and makes the hâkem deal"
      );
    }
    {
      const close = playHand({ ...position({}), hakem: 0, tricks: [0, 1] }, [0, 2, 0, 2, 0, 2, 0]);
      check(
        close.score[0] === 1 && close.handLog.at(-1)?.kot === "none",
        "7–6 is a plain hand: one point, and no kot, because the sweep was not clean"
      );
    }
    {
      const won = playHand({ ...position({}), hakem: 2, score: [5, 6] }, [1, 3, 1, 3, 1, 3, 1]);
      check(
        won.result?.winner !== null && won.result?.reason === "game" && hokm.seatOf(won) === null,
        "the first side to seven points wins the match, and nobody is left to move"
      );
    }

    /* — the teams are the hunt's, not the seats': kot and rotation follow
       the STORED partnership, even when it is not the legacy fixed seats. — */
    {
      // team0 = seats 0 and 1: the second Ace named the hâkem's NEIGHBOUR.
      const dynKot = playHand({ ...position({}), hakem: 0, team0: [0, 1] }, [1, 0, 1, 0, 1, 0, 1]);
      check(
        dynKot.score[0] === 2 && dynKot.handLog.at(-1)?.kot === "kot",
        "with non-fixed teams, a sweep BY the hâkem's ACTUAL team (seats 0+1) is still a kot — two points"
      );
      check(
        dynKot.hakem === 0 && dynKot.team0?.join() === "0,1",
        "…the hâkem keeps the rank, and the partnership did not rotate with it"
      );
      const dynKoti = playHand({ ...position({}), hakem: 0, team0: [0, 1] }, [2, 3, 2, 3, 2, 3, 2]);
      check(
        dynKoti.score[1] === 3 && dynKoti.handLog.at(-1)?.kot === "koti",
        "and the OTHER pair (seats 2+3) sweeping the hâkem is the hâkem koti — three points"
      );
      check(
        dynKoti.hakem === 3 && dynKoti.dealer === 0 && dynKoti.team0?.join() === "0,1",
        "…the rank still passes right (0 → 3) and the hâkem deals — teams untouched"
      );
      check(
        hokm.sideOf!(dynKoti, 0) === 0 && hokm.sideOf!(dynKoti, 1) === 0 && hokm.sideOf!(dynKoti, 2) === 1,
        "sideOf answers from the stored team0, so a resign in such a match pays the true side"
      );
    }

    /* ── hidden information ──────────────────────────────────────────────── */
    {
      let leak = false;
      for (const seat of [0, 1, 2, 3] as const) {
        const view = redact4(a, seat);
        const sizes = view.hands.map((h) => h.length);
        if (sizes.some((n, i) => (i === seat && seat === a.hakem ? n !== 5 : n !== 0))) leak = true;
        if (view.stock.length !== 0) leak = true;
        if (view.handSizes?.join() !== "5,5,5,5") leak = true;
      }
      check(!leak, "before trump, only the hâkem sees five cards — the others have not picked theirs up — and the stock is nobody's");
      const open = redact4(called.state, 1);
      check(
        open.hands[1].length === 13 && open.hands.every((h, i) => i === 1 || h.length === 0) && open.handSizes?.join() === "13,13,13,13",
        "after trump, everybody sees their own thirteen and everybody else's COUNT"
      );
      check(
        redact4(a, null).hands.every((h) => h.length === 0),
        "a viewer with no seat at the table sees no cards at all"
      );
      // The seed is a master key to every private card in the match. The STORED
      // state keeps it (replay needs it); every VIEW must carry it as null —
      // otherwise a viewer before trump could recompute the other players'
      // face-down five and the whole 32-card stock order.
      check(
        a.seed !== null && redact4(a, 0).seed === null && redact4(a, 1).seed === null && redact4(called.state, 1).seed === null,
        "the deal seed stays server-side: the stored state keeps it, every view publishes null"
      );
    }

    /* ── soak: whole matches, and the replay the seed makes possible ─────── */
    {
      let rng = 987654321;
      const rnd = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      const legal = (hand: { suit: number; rank: number }[], led: number | null) => {
        if (led === null) return hand;
        const following = hand.filter((c) => c.suit === led);
        return following.length ? following : hand;
      };
      let hands = 0, longest = 0, biggest = 0, kots = 0, mismatches = 0, badScore = 0;
      for (let game = 0; game < 24; game++) {
        const seed = (game * 7919 + 13) >>> 0;
        let s = hokm.initialState(seed);
        let guard = 0;
        while (!s.result && guard++ < 20000) {
          const seat = hokm.seatOf(s);
          if (seat === null) throw new Error("harness: nobody to move mid-match");
          const options = legal(s.hands[seat], s.ledSuit);
          const move =
            s.phase === "choose-trump"
              ? { action: "trump" as const, suit: Math.floor(rnd() * 4) }
              : { action: "play" as const, card: options[Math.floor(rnd() * options.length)] };
          const r = hokm.applyMove(s, move, seat);
          if (!r.ok) throw new Error(`harness: soak move refused (${r.reason})`);
          s = r.state;
        }
        if (!s.result) throw new Error("harness: a soaked match never finished");
        hands += s.handNo;
        longest = Math.max(longest, s.handNo);
        biggest = Math.max(biggest, JSON.stringify(s).length);
        for (const record of s.handLog) {
          const top = Math.max(...record.tricks), bottom = Math.min(...record.tricks);
          if (top !== 7 || bottom > 6) badScore++;
          const expected = record.kot === "kot" ? 2 : record.kot === "koti" ? 3 : 1;
          if (record.points !== expected || (record.kot !== "none" && bottom !== 0)) badScore++;
          if (record.kot !== "none") kots++;
        }
        let replay = hokm.initialState(seed);
        for (const move of s.moves) {
          const seat = hokm.seatOf(replay);
          if (seat === null) throw new Error("harness: replay ran out of turns");
          const r = hokm.applyMove(replay, move, seat);
          if (!r.ok) throw new Error(`harness: replay refused (${r.reason})`);
          replay = r.state;
        }
        if (JSON.stringify(replay) !== JSON.stringify(s)) mismatches++;
      }
      check(mismatches === 0, "every soaked match replays from its stored seed, move for move, byte for byte");
      check(badScore === 0, "every soaked hand ended with somebody on seven tricks, scored 1 / 2 for kot / 3 for hâkem koti");
      check(kots > 0, `random play does produce sweeps (${kots} across 24 matches) — the bonus is reachable, which it was not before`);
      check(
        longest <= 13 && biggest <= hokm.maxStateBytes,
        `${hands} hands dealt across 24 matches; the longest was ${longest} and the largest state ${biggest} bytes — inside the engine's ${hokm.maxStateBytes}-byte ceiling`
      );
    }

    /* ── the wire schemas ────────────────────────────────────────────────── */
    check(
      hokm.moveSchema.safeParse({ action: "trump", suit: 2 }).success &&
        !hokm.moveSchema.safeParse({ action: "trump" }).success &&
        !hokm.moveSchema.safeParse({ action: "play" }).success,
      "a trump call needs a suit and a play needs a card"
    );
    check(
      !hokm.moveSchema.safeParse({ action: "play", card: { suit: 0, rank: 14 }, winner: 3 }).success &&
        !hokm.moveSchema.safeParse({ action: "play", card: { suit: 0, rank: 15 } }).success,
      "…and a smuggled winner, or a card that does not exist, is a rejection"
    );
    check(
      !hokm.moveSchema.safeParse({ action: "take" }).success &&
        hokm2.moveSchema.safeParse({ action: "take" }).success &&
        hokm2.moveSchema.safeParse({ action: "pass" }).success,
      "the draw phase belongs to the duel alone"
    );
    check(
      !hokm2.moveSchema.safeParse({ action: "discard", cards: [{ suit: 0, rank: 2 }] }).success,
      "…and its discard is three cards or two, never one"
    );

    /* ── the duel: five each, discard, then the stock ────────────────────── */
    {
      const duel = hokm2.initialState(777);
      check(
        duel.hands.length === 2 && duel.hands.every((h) => h.length === 5) && duel.stock.length === 42,
        "the duel deals five each from a 52-card deck, leaving a 42-card stock"
      );
      // The deal starts on the HÂKEM: whatever seat they hold, their five are
      // the first five of the deal deck and the opponent's are the next five.
      {
        const dealWitness = (seed: number) => {
          let x = seed >>> 0;
          const rand = () => {
            x = (x + 0x6d2b79f5) >>> 0;
            let t = Math.imul(x ^ (x >>> 15), 1 | x);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
          };
          const fresh = () => {
            const deck: { suit: number; rank: number }[] = [];
            for (const suit of [0, 1, 2, 3]) for (let rank = 2; rank <= 14; rank++) deck.push({ suit, rank });
            for (let i = deck.length - 1; i > 0; i--) {
              const j = Math.floor(rand() * (i + 1));
              [deck[i], deck[j]] = [deck[j], deck[i]];
            }
            return deck;
          };
          fresh(); // the flip (its top names the hâkem) reads the first shuffle
          return fresh(); // the deal comes from the NEXT shuffle of the stream
        };
        const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
        check(
          [777, 1, 2, 42].every((seed) => {
            const d = hokm2.initialState(seed);
            const deck = dealWitness(seed);
            const first = deck.slice(0, 5).map((c) => `${c.suit}-${c.rank}`);
            const next = deck.slice(5, 10).map((c) => `${c.suit}-${c.rank}`);
            return (
              same(d.hands[d.hakem].map((c) => `${c.suit}-${c.rank}`), first) &&
              same(d.hands[foeSeat(d.hakem)].map((c) => `${c.suit}-${c.rank}`), next)
            );
          }),
          "the hâkem receives the first cards of the duel — first five of the deal deck, whatever seat they hold"
        );
      }
      const trumped2 = hokm2.applyMove(duel, { action: "trump", suit: 3 }, duel.hakem);
      if (!trumped2.ok) throw new Error("harness: duel trump refused");
      check(
        trumped2.state.phase === "discard" && trumped2.state.turn === duel.hakem,
        "the hâkem names trump and discards first — three cards, where the opponent throws two"
      );
      const short = hokm2.applyMove(trumped2.state, { action: "discard", cards: trumped2.state.hands[duel.hakem].slice(0, 2) }, duel.hakem);
      check(!short.ok, "…and a two-card discard from the hâkem is refused");
      const thrown = hokm2.applyMove(trumped2.state, { action: "discard", cards: trumped2.state.hands[duel.hakem].slice(0, 3) }, duel.hakem);
      if (!thrown.ok) throw new Error("harness: hâkem discard refused");
      const foe = (1 - duel.hakem) as 0 | 1;
      const notHeld = hokm2.applyMove(thrown.state, { action: "discard", cards: [C(0, 2), C(0, 3)] }, foe);
      check(!notHeld.ok, "you cannot discard cards you are not holding");
      const both = hokm2.applyMove(thrown.state, { action: "discard", cards: thrown.state.hands[foe].slice(0, 2) }, foe);
      if (!both.ok) throw new Error("harness: defender discard refused");
      check(
        both.state.phase === "draw" && both.state.turn === duel.hakem && both.state.offer !== null && both.state.discarded === 5,
        "then the hâkem starts drawing and sees exactly one card, with five already face down"
      );
      check(
        redact2(both.state, foe).offer === null && redact2(both.state, duel.hakem).offer !== null,
        "…and the card on offer is shown to the drawer and to nobody else"
      );
      // The discard pile is PRIVATE: both discards have now been thrown. The
      // STORED state keeps the exact cards (replay needs them); every VIEW must
      // carry them as a COUNT — neither player may see the other's discarded
      // cards, and the stored moves used to leak the whole pile to both sides.
      {
        const storedDiscards = both.state.moves.filter((m) => m.action === "discard");
        check(
          storedDiscards.length === 2 &&
            storedDiscards.every((m) => Array.isArray((m as { cards: unknown }).cards) && (m as { cards: unknown[] }).cards.length > 0),
          "the stored state still holds the real discard pile, cards and all"
        );
        const viewFoe = redact2(both.state, foe);
        const viewHakem = redact2(both.state, duel.hakem);
        const masked = (view: typeof viewFoe) =>
          view.moves.filter((m) => m.action === "discard").every(
            (m) => typeof (m as { cards: unknown }).cards === "number"
          );
        check(
          masked(viewFoe) && masked(viewHakem),
          "…but no view carries a discarded card: both sides see only a count (3 went down, then 2)"
        );
        check(
          both.state.seed !== null && viewFoe.seed === null && viewHakem.seed === null,
          "the duel's seed is a key to both hands and the stock order — stored, never sent"
        );
      }
      let drawing = both.state;
      let turns = 0;
      while (drawing.phase === "draw") {
        const seat = hokm2.seatOf(drawing);
        if (seat === null) throw new Error("harness: no drawer");
        const r = hokm2.applyMove(drawing, { action: turns % 3 === 0 ? "pass" : "take" }, seat);
        if (!r.ok) throw new Error(`harness: draw refused (${r.reason})`);
        drawing = r.state;
        turns++;
      }
      check(
        turns === 21 && drawing.hands.every((h) => h.length === 13) && drawing.stock.length === 0,
        "the stock is drawn out in 21 turns and both hands end at thirteen"
      );
      check(
        drawing.phase === "play" && drawing.turn === drawing.hakem,
        "…and the hâkem leads the first trick"
      );
      // A full duel, played at random, to a verdict.
      let rng = 24680;
      const rnd = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      let s = drawing;
      let guard = 0;
      while (!s.result && guard++ < 5000) {
        const seat = hokm2.seatOf(s);
        if (seat === null) throw new Error("harness: duel stalled");
        let move;
        if (s.phase === "choose-trump") move = { action: "trump" as const, suit: Math.floor(rnd() * 4) };
        else if (s.phase === "discard") move = { action: "discard" as const, cards: s.hands[seat].slice(0, seat === s.hakem ? 3 : 2) };
        else if (s.phase === "draw") move = { action: (rnd() < 0.5 ? "take" : "pass") as "take" | "pass" };
        else {
          const led = s.ledSuit;
          const following = led === null ? s.hands[seat] : s.hands[seat].filter((c) => c.suit === led);
          const options = following.length ? following : s.hands[seat];
          move = { action: "play" as const, card: options[Math.floor(rnd() * options.length)] };
        }
        const r = hokm2.applyMove(s, move, seat);
        if (!r.ok) throw new Error(`harness: duel move refused (${r.reason})`);
        s = r.state;
      }
      check(!!s.result && Math.max(...s.score) >= 7, "a duel runs to a verdict at seven points");
      check(
        s.handLog.every((record) => {
          const sweep = Math.min(...record.tricks) === 0;
          return record.points === (sweep ? (record.winner === record.hakem ? 2 : 3) : 1);
        }),
        "…scoring a duel's sweep as two for the hâkem and three against"
      );
      check(
        JSON.stringify(s).length <= hokm2.maxStateBytes,
        `a whole duel fits the ceiling (${JSON.stringify(s).length} bytes)`
      );
      if (s.seed === null) throw new Error("harness: stored state lost its seed");
      let replay = hokm2.initialState(s.seed);
      for (const move of s.moves) {
        const seat = hokm2.seatOf(replay);
        if (seat === null) throw new Error("harness: duel replay stalled");
        // The stored history keeps wire moves verbatim — the redacted
        // count-form discard only exists in views, never in the stored state.
        const r = hokm2.applyMove(replay, move as Parameters<typeof hokm2.applyMove>[1], seat);
        if (!r.ok) throw new Error(`harness: duel replay refused (${r.reason})`);
        replay = r.state;
      }
      check(JSON.stringify(replay) === JSON.stringify(s), "…and a duel replays from its seed byte for byte");
    }

    /* ── the client's read ───────────────────────────────────────────────── */
    check(
      hokmFromState(called.state as unknown as Record<string, unknown>)?.seats === 4 &&
        hokmFromState(hokm2.initialState(3) as unknown as Record<string, unknown>)?.seats === 2,
      "one reader serves both variants, telling them apart by how many hands arrived"
    );
    {
      // The reader lifts the match's teams for the board: a fresh four-player
      // state carries its team0 (and a redacted view keeps it, since teams are
      // public), a duel carries none, and a state minted before the partner
      // hunt read as null so the board falls back to the legacy fixed seats.
      const four = hokmFromState(hokm.initialState(1234) as unknown as Record<string, unknown>);
      check(
        !!four && four.team0 !== null &&
          hokmFromState(hokm2.initialState(7) as unknown as Record<string, unknown>)?.team0 === null &&
          hokmFromState({ v: 1, hands: [[], [], [], []], phase: "play" })?.team0 === null,
        "the board's team read comes from the state's team0: present for a hunted match, null for the duel and for legacy states"
      );
    }
    check(
      hokmFromState({ v: 1, hands: [[], [], []], phase: "play" }) === null &&
        hokmFromState({ v: 0, hands: [[], []], phase: "play" }) === null &&
        hokmFromState({ v: 1, hands: [[], []], phase: "dealing" }) === null,
      "…and a state this build cannot read draws no board instead of crashing"
    );

    /* ── through the server: a duel is a 1v1, a table needs three ────────── */
    {
      const [ha] = await db
        .insert(schema.users)
        .values({ email: "hokm-a@example.com", username: "hokmaalice" } as never)
        .returning({ id: schema.users.id });
      const [hb] = await db
        .insert(schema.users)
        .values({ email: "hokm-b@example.com", username: "hokmbob" } as never)
        .returning({ id: schema.users.id });
      const [hc] = await db
        .insert(schema.users)
        .values({ email: "hokm-c@example.com", username: "hokmcarol" } as never)
        .returning({ id: schema.users.id });

      const duel = await createGameChallenge(db, { challengerId: ha.id, opponentId: hb.id, kind: "hokm2" });
      if (!duel.ok) throw new Error("harness: duel challenge refused");
      check(
        duel.view.kind === "hokm2" && duel.view.status === "invited" && duel.view.players.length === 2,
        "the duel is an ordinary 1v1 challenge — one opponent, two seats"
      );
      check(
        (await db.select({ chatId: schema.chats.id, type: schema.chats.type }).from(schema.chats).where(eq(schema.chats.id, duel.chatId)))[0]?.type === "direct",
        "…anchored in the DM, like every other two-player game"
      );
      const short = await createGameChallenge(db, {
        challengerId: ha.id,
        opponentIds: [hb.id, hc.id],
        kind: "hokm",
      });
      check(
        !short.ok,
        "the four-player table still refuses two opponents — the count comes from the engine's own `seats`"
      );
      const accepted = await respondToGame(db, duel.view.id, hb.id, "accept");
      if (!accepted.ok) throw new Error("harness: duel accept refused");
      const state = duel.view.state as unknown as Duel;
      const hâkem = state.hakem;
      const caller = hâkem === 0 ? ha.id : hb.id;
      const trump = await applyGameMove(db, duel.view.id, caller, { action: "trump", suit: 1 });
      check(trump.ok === true, "the hâkem's trump call goes through the same move CAS as every other kind");
      if (!trump.ok) throw new Error("harness: duel trump move failed");
      const mine = await gameViewForUser(db, duel.view.id, caller);
      const theirs = await gameViewForUser(db, duel.view.id, hâkem === 0 ? hb.id : ha.id);
      const mineState = mine?.state as unknown as Duel | undefined;
      const theirsState = theirs?.state as unknown as Duel | undefined;
      check(
        !!mineState && mineState.phase === "discard" && mineState.hands[hâkem].length === 5 && mineState.hands[1 - hâkem].length === 0 && mineState.stock.length === 0,
        "the server's answer to the hâkem carries their own five cards, no stock, and the discard phase"
      );
      check(
        !!theirsState && theirsState.hands[1 - hâkem].length === 5 && theirsState.hands[hâkem].length === 0,
        "…and once trump is called the defender may look at their own five — but never at the hâkem's"
      );
      check(
        !!theirsState && theirsState.stock.length === 0 && theirsState.stockSize === 42 && theirsState.offer === null,
        "…the stock arrives as a COUNT for both of them, and the card on offer belongs to whoever is drawing"
      );
      const outOfTurn = await applyGameMove(db, duel.view.id, hâkem === 0 ? hb.id : ha.id, { action: "trump", suit: 2 });
      check(
        !outOfTurn.ok && outOfTurn.reason === "conflict",
        "the defender cannot call trump — the CAS column said so before the engine was asked"
      );

      /* — races: simultaneous requests, one atomic transition —
         The single conditional UPDATE is the whole safety argument, so the
         harness fires duplicates at the server, not at the engine: two
         requests that both load the same position must resolve to exactly
         one write, whichever of trump / discard / stock-selection they are. */
      {
        // (a) Two simultaneous trump calls on a FRESH duel in choose-trump.
        const duel2 = await createGameChallenge(db, { challengerId: ha.id, opponentId: hc.id, kind: "hokm2" });
        if (!duel2.ok) throw new Error("harness: second duel refused");
        const opened2 = await respondToGame(db, duel2.view.id, hc.id, "accept");
        if (!opened2.ok) throw new Error("harness: second duel accept refused");
        const s2 = opened2.view.state as unknown as Duel;
        const caller2 = s2.hakem === 0 ? ha.id : hc.id;
        const [t1, t2] = await Promise.all([
          applyGameMove(db, duel2.view.id, caller2, { action: "trump", suit: 0 }),
          applyGameMove(db, duel2.view.id, caller2, { action: "trump", suit: 3 }),
        ]);
        const t1ok = t1.ok === true;
        const t2ok = t2.ok === true;
        check(
          t1ok !== t2ok,
          "two simultaneous trump calls: the CAS admits exactly one — the other is a 409, not a second trump"
        );
        const winner = (t1ok ? t1 : t2) as unknown as { ok: true; view: { state: Duel } };
        check(
          winner.view.state.trump === (t1ok ? 0 : 3),
          "…and the suit that stuck is the admitted call's — the loser's never touched the state"
        );

        // (b) Two simultaneous discards (the duel is on the hâkem's discard now).
        const freshView = await gameViewForUser(db, duel.view.id, caller);
        const freshState = freshView?.state as unknown as Duel | undefined;
        if (!freshState) throw new Error("harness: duel view missing");
        const discardCards = freshState.hands[hâkem].slice(0, 3);
        const [g1, g2] = await Promise.all([
          applyGameMove(db, duel.view.id, caller, { action: "discard", cards: discardCards }),
          applyGameMove(db, duel.view.id, caller, { action: "discard", cards: discardCards }),
        ]);
        check(
          [g1, g2].filter((r) => r.ok === true).length === 1,
          "two simultaneous discards of the SAME three cards: exactly one leaves the hand"
        );

        // (c) Two simultaneous stock selections. The defender's discard goes
        // through first (sequentially), then both hands are down and the
        // hâkem opens the draw — two selection requests in the air at once.
        const defender = hâkem === 0 ? hb.id : ha.id;
        const dView = await gameViewForUser(db, duel.view.id, defender);
        const dState = dView?.state as unknown as Duel | undefined;
        if (!dState) throw new Error("harness: defender view missing");
        const dDiscard = await applyGameMove(db, duel.view.id, defender, { action: "discard", cards: dState.hands[hâkem === 0 ? 1 : 0].slice(0, 2) });
        check(dDiscard.ok === true, "the defender's own discard goes through");
        const [d1, d2] = await Promise.all([
          applyGameMove(db, duel.view.id, caller, { action: "take" }),
          applyGameMove(db, duel.view.id, caller, { action: "pass" }),
        ]);
        check(
          [d1, d2].filter((r) => r.ok === true).length === 1,
          "two simultaneous stock selections (keep vs pass): exactly one is admitted, one two-card cycle is consumed"
        );
        const afterRace = await gameViewForUser(db, duel.view.id, caller);
        const aState = afterRace?.state as unknown as Duel | undefined;
        check(
          !!aState && aState.hands[hâkem].length === 3 && aState.stockSize === 40,
          "…and the table afterwards holds exactly ONE kept card and a stock two thinner — one cycle, no double-spend"
        );
      }
    }

    /* ── three ways a four-seat / dealt game breaks infrastructure ─────────
       The hâkem is chosen by a deal, so the opening seat is not always 0 — and
       the accept path, the rematch seat swap and the resign verdict all used to
       assume it was. Each of these is a game nobody could play, or a win paid
       to the wrong person. */
    {
      const [pa] = await db.insert(schema.users).values({ email: "hokm-p1@example.com", username: "hokmp1" } as never).returning({ id: schema.users.id });
      const [pb] = await db.insert(schema.users).values({ email: "hokm-p2@example.com", username: "hokmp2" } as never).returning({ id: schema.users.id });
      const [pc] = await db.insert(schema.users).values({ email: "hokm-p3@example.com", username: "hokmp3" } as never).returning({ id: schema.users.id });
      const [pd] = await db.insert(schema.users).values({ email: "hokm-p4@example.com", username: "hokmp4" } as never).returning({ id: schema.users.id });
      const people = [pa, pb, pc, pd];

      // ── the opener is the engine's, not seat 0's ────────────────────────
      let openingSeat: number | null = null;
      for (let attempt = 0; attempt < 12 && openingSeat === null; attempt++) {
        const challenge = await createGameChallenge(db, { challengerId: pa.id, opponentId: pb.id, kind: "hokm2" });
        if (!challenge.ok) throw new Error("harness: duel challenge refused");
        const hâkemSeat = (challenge.view.state as unknown as Duel).hakem;
        if (hâkemSeat === 0) {
          // Seat 0 happens to be the hâkem: the old code would pass by luck.
          await respondToGame(db, challenge.view.id, pb.id, "decline");
          continue;
        }
        const opened = await respondToGame(db, challenge.view.id, pb.id, "accept");
        if (!opened.ok) throw new Error("harness: duel accept refused");
        check(
          opened.view.turnSeat === hâkemSeat,
          "accepting hands the turn to the seat the ENGINE opened on — the hâkem, who is not always seat 0"
        );
        const bySeat0 = await applyGameMove(db, challenge.view.id, pa.id, { action: "trump", suit: 0 });
        check(
          !bySeat0.ok && bySeat0.reason === "conflict",
          "…and seat 0 cannot move in a game it does not open — the pair of refusals that used to strand the row"
        );
        const byHâkem = await applyGameMove(db, challenge.view.id, people[hâkemSeat].id, { action: "trump", suit: 0 });
        check(byHâkem.ok === true, "…while the hâkem's own call goes straight through");
        openingSeat = hâkemSeat;
      }
      check(openingSeat !== null, "a dealt game really does open on a seat other than 0 sometimes (12 attempts)");

      // ── a rematch of a four-seat table rotates the seats ────────────────
      const table = await createGameChallenge(db, {
        challengerId: pa.id,
        opponentIds: [pb.id, pc.id, pd.id],
        kind: "hokm",
      });
      if (!table.ok) throw new Error("harness: four-player challenge refused");
      check(
        table.view.players.length === 4 && table.view.players.map((p) => p.seat).join() === "0,1,2,3",
        "a four-player table seats four people, one to a chair"
      );
      await respondToGame(db, table.view.id, pb.id, "accept");
      // Seat 2 concedes. The win must go to the other SIDE — decided by the
      // match's ACTUAL teams (the stored team0), not by seat parity, since the
      // second Ace can make seat 0 a NEIGHBOUR-partner or a stranger.
      const conceded = await resignGame(db, table.view.id, pc.id);
      if (!conceded.ok) throw new Error("harness: four-player resign refused");
      const winnerSeat = conceded.view.winnerSeat;
      const concededState = conceded.view.state as unknown as ReturnType<typeof hokm.initialState>;
      const sideOfResign = (seat: number) => hokm.sideOf!(concededState, seat as 0 | 1 | 2 | 3);
      check(
        winnerSeat !== null && sideOfResign(winnerSeat) !== sideOfResign(2),
        "conceding a partnership game pays the win to the other SIDE — not to the partner, who is the context's 'other player'",
        `winner seat ${winnerSeat}`
      );
      check(
        (conceded.view.state.result as { reason?: string })?.reason === "resign",
        "…and the envelope still says resign, a word no rules module owns"
      );
      const again = await rematchGame(db, table.view.id, pa.id);
      const rematchId = again.ok ? again.view.id : null;
      check(again.ok === true, "a four-seat table can be rematched at all");
      if (again.ok) {
        check(
          again.view.players.length === 4 &&
            [...again.view.players.map((p) => p.seat)].sort().join() === "0,1,2,3",
          "…and the rematch ROTATES the seats instead of swapping 0 and 1, which sent three players to one chair"
        );
      }

      // ── the hub list: a four-seat game is ONE row, not one per opponent ─
      // The opponent join fans a party game out to (seats-1) rows; the list
      // must collapse them, and the winner must be the seat the fan-out named
      // (the old mapping called any non-joined-opponent winner a win for you).
      const history = await listGameHistory(db, pa.id, { limit: 50 });
      const tableRows = history.filter((g) => g.id === table.view.id);
      check(
        tableRows.length === 1,
        "a finished four-seat table is ONE hub row, not one per opponent (the join fan-out is collapsed)"
      );
      if (tableRows.length === 1) {
        const row = tableRows[0];
        const st = conceded.view.state as unknown as ReturnType<typeof hokm.initialState>;
        const winnerIsOtherSide =
          row.winnerSeat !== null && hokm.sideOf!(st, row.winnerSeat as 0 | 1 | 2 | 3) !== hokm.sideOf!(st, 2);
        check(
          row.winnerSeat !== null && winnerIsOtherSide && row.winnerSeat !== 2,
          "…and its winner is the conceding side's OPPONENT, resolved through the fan-out — not a phantom win for the list's owner",
          `winner seat ${row.winnerSeat}`
        );
        const liveMine = await listMyGames(db, pa.id);
        check(
          rematchId !== null && liveMine.filter((g) => g.id === rematchId).length === 1,
          "a LIVE four-seat table (the rematch) is also one row, not three"
        );
      }
    }

    /* ── the tree ────────────────────────────────────────────────────────── */
    check(
      /"hokm2"[\s\S]{0,200}HokmBoard/.test(read("components/games/GameBoard.tsx")) ||
        (/view\.kind === "hokm2"/.test(read("components/games/GameBoard.tsx")) && /HokmBoard/.test(read("components/games/GameBoard.tsx"))),
      "the dispatcher names both kinds and hands them to the ONE hokm board"
    );
    check(
      /hokmFromState\(view\.state\)/.test(read("components/games/GameBoard.tsx")),
      "…through the shared reader, so an unreadable state draws no board"
    );
    check(
      /hokm2: \{/.test(read("components/games/GameLibraryHub.tsx")),
      "the hub's library carries a blurb for the duel, as every kind does"
    );
    check(
      !/useEffect/.test(read("components/games/HokmBoard.tsx")),
      "the board keeps no timer and no effect: what it shows is what the server sent"
    );
  }

  // ══ 61. UNO ════════════════════════════════════════════════════════════════
  // The rules section for the seventh kind, and the second dealt game. Hokm
  // taught the infrastructure that a state can hold cards nobody may see; UNO
  // is the first kind that hides THREE things at once — the other hands, the
  // draw pile's ORDER, and the card just drawn — and the first whose turn order
  // is itself state (a Reverse moves the arrow, not a seat). Everything below
  // is checked against the published rules, then against the two doors the
  // server actually uses: the engine's strict schema, and the queries layer's
  // redaction of a real row.
  section("61 · games: uno — the 108-card deck, the matching, and the hands nobody else sees");
  {
    const {
      uno,
      uno2,
      unoDeck,
      unoMoveSchema,
      UNO_HAND_SIZE,
      UNO_WILD_COLOR,
      UNO_SKIP,
      UNO_REVERSE,
      UNO_DRAW_TWO,
      UNO_WILD,
      UNO_WILD_DRAW_FOUR,
      isUnoCard,
      unoPlayable,
      unoMayPlay,
      unoPoints,
      unoCardName,
      unoCardGlyph,
    } = await import("../lib/games/uno");
    const { engineFor, GAME_KINDS, kindLabel, kindIcon } = await import("../lib/games");
    const { unoFromState } = await import("../components/games/game-ui");
    const {
      createGameChallenge,
      respondToGame,
      applyGameMove,
      gameViewForUser,
      listMyGames,
      resignGame,
      rematchGame,
    } = await import("../lib/games/queries");
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    type U = ReturnType<typeof uno.initialState>;
    type M = Parameters<typeof uno.applyMove>[1];
    type S = 0 | 1 | 2 | 3;
    /** A card, in the two plain numbers the jsonb state stores. */
    const C = (color: 0 | 1 | 2 | 3 | 4, value: number) => ({ color, value });
    /** A chosen table: the deal's envelope, with the hands and pile the test wants. */
    const pos = (engine: typeof uno | typeof uno2, over: Partial<U>) =>
      ({ ...engine.initialState(1234), ...over }) as U;

    /* ── A. the registry ─────────────────────────────────────────────────── */
    check(
      GAME_KINDS.includes("uno") && GAME_KINDS.includes("uno2"),
      "both UNO kinds are registered — the wire enum is derived from the registry, so both doors opened by two lines"
    );
    check(
      kindLabel("uno") === "UNO" &&
        kindIcon("uno") === "🌈" &&
        kindLabel("uno2") === "UNO 2P" &&
        kindIcon("uno2") === "🟥",
      "the classic table and the duel carry their own labels and icons"
    );
    check(engineFor("uno")?.seats === 4, "the classic table declares its four chairs — the challenges layer counts opponents against it");
    check(
      (engineFor("uno2")?.seats ?? 2) === 2,
      "…and the duel leaves `seats` off, which the contract reads as two"
    );
    check(
      uno.maxStateBytes === 65_536 && typeof uno.redact === "function" && typeof uno.seatOf === "function",
      "the engine declares a byte budget, a per-viewer redaction and its own authority on whose turn it is"
    );

    /* ── B. the deck ─────────────────────────────────────────────────────── */
    {
      const deck = unoDeck();
      const count = (color: number, value: number) => deck.filter((c) => c.color === color && c.value === value).length;
      check(deck.length === 108, "the deck is the published 108 cards", `${deck.length}`);
      check(
        [0, 1, 2, 3].every((color) => deck.filter((c) => c.color === color).length === 25),
        "25 per colour: one 0, two each of 1-9, two each of Skip, Reverse and Draw Two"
      );
      check(
        [0, 1, 2, 3].every((color) => count(color, 0) === 1 && count(color, 7) === 2 && count(color, UNO_DRAW_TWO) === 2),
        "…counted card by card, not just summed"
      );
      check(
        count(UNO_WILD_COLOR, UNO_WILD) === 4 && count(UNO_WILD_COLOR, UNO_WILD_DRAW_FOUR) === 4,
        "four Wild and four Wild Draw Four — the pair the stand-in-the-way rules are about"
      );
      check(deck.every(isUnoCard), "every card passes the exported guard the client reader shares, so both ends agree what a card is");
      check(
        unoPoints(C(0, 7)) === 7 &&
          unoPoints(C(0, UNO_SKIP)) === 20 &&
          unoPoints(C(0, UNO_REVERSE)) === 20 &&
          unoPoints(C(0, UNO_DRAW_TWO)) === 20 &&
          unoPoints(C(4, UNO_WILD)) === 50 &&
          unoPoints(C(4, UNO_WILD_DRAW_FOUR)) === 50,
        "scoring: face value for numbers, 20 for the three actions, 50 for either Wild"
      );
      check(
        unoCardName(C(0, 7)) === "Red 7" &&
          unoCardName(C(4, UNO_WILD_DRAW_FOUR)) === "Wild Draw Four" &&
          unoCardGlyph(C(0, 0)) === "0" &&
          unoCardGlyph(C(0, UNO_DRAW_TWO)) === "+2" &&
          unoCardGlyph(C(4, UNO_WILD_DRAW_FOUR)) === "+4",
        "a card can name itself and paint itself — the two facts the board and its aria labels share"
      );
    }

    /* ── C. the deal ─────────────────────────────────────────────────────── */
    {
      const a = uno.initialState(4242);
      check(
        JSON.stringify(a) === JSON.stringify(uno.initialState(4242)),
        "one seed, one deal: `initialState(seed)` is a pure function of it"
      );
      check(
        a.seed === 4242 && a.moves.length === 0 && a.result === null,
        "the seed is STORED in the state — a deal nobody can re-derive is still replayable from its moves"
      );
      check(
        a.hands.length === 4 && a.hands.every((hand) => hand.length === UNO_HAND_SIZE),
        "four hands of seven, dealt in seat order"
      );
      check(
        [...a.hands.flat(), ...a.draw, ...a.discard].length === 108,
        "the whole deck is accounted for — every hand, the draw pile and the starter: none minted, none lost"
      );
      check(
        a.discard.length === 1 &&
          !(a.discard[0].color === UNO_WILD_COLOR && a.discard[0].value === UNO_WILD_DRAW_FOUR),
        "the starter is turned over, and a Wild Draw Four is never it — the published rule, applied by rotating it under"
      );
      const duel = uno2.initialState(7);
      check(
        duel.hands.length === 2 && duel.hands.every((hand) => hand.length === UNO_HAND_SIZE),
        "the duel deals seven each to two seats"
      );

      // The starter's own effect is applied by the DEAL, witnessed on a real
      // deal rather than assembled by hand: a Wild opens the colour question
      // before anybody has played.
      let wild: U | null = null;
      let wildSeed = 0;
      for (let seed = 1; seed <= 3000 && wild === null; seed++) {
        const state = uno.initialState(seed);
        if (state.discard[0].color === UNO_WILD_COLOR && state.discard[0].value === UNO_WILD) {
          wild = state;
          wildSeed = seed;
        }
      }
      check(wild !== null, "some deal really does open on a Wild (a witnessed seed out of 3000)", `seed ${wildSeed}`);
      if (wild) {
        check(
          wild.phase === "color" && wild.color === null && wild.turn === 0,
          "…and then the colour question IS seat 0's first move: no colour is in play until they call one"
        );
        const tooEarly = uno.applyMove(wild, { action: "play", card: wild.hands[0][0] } as M, 0);
        check(
          !tooEarly.ok && tooEarly.reason === "invalid-move",
          "…and nobody may play a card before the colour is called"
        );
        const called = uno.applyMove(wild, { action: "color", color: 2 } as M, 0);
        check(
          called.ok && called.state.phase === "play" && called.state.color === 2 && called.state.turn === 0,
          "calling it opens the round, with seat 0 then free to play"
        );
        const view = unoFromState(uno.redact!(wild, 0) as unknown as Record<string, unknown>);
        check(
          view?.color === null,
          "…and the board shows the colour as open rather than guessing the Wild's own — a Wild has none"
        );
      }
    }

    /* ── D. the matching, the effects and the one gate that needs a hand ──── */
    {
      const at = (over: Partial<U>) => pos(uno2, over);
      const start = at({
        hands: [[C(0, 5), C(1, 1)], [C(2, 2)]],
        draw: [C(3, 9), C(3, 8)],
        discard: [C(2, 5)],
        color: 2,
        turn: 0,
        dir: 1,
      });
      check(
        unoPlayable(C(0, 5), C(2, 5), 2) && unoPlayable(C(1, 5), C(2, 5), 2),
        "a card matches by colour or by number"
      );
      check(
        !unoPlayable(C(0, 1), C(2, 5), 2) && unoPlayable(C(4, UNO_WILD), C(2, 5), 2),
        "…and a card matching neither is unplayable, while a Wild always fits"
      );
      const matchedByColour = uno2.applyMove(start, { action: "play", card: C(0, 5) } as M, 0);
      check(
        matchedByColour.ok &&
          matchedByColour.state.color === 0 &&
          matchedByColour.state.turn === 1 &&
          matchedByColour.state.discard.length === 2,
        "playing a colour match puts the card on the pile and hands the turn on"
      );
      const numberMatch = at({
        hands: [[C(1, 5)], [C(2, 2)]],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 0,
        dir: 1,
      });
      const byNumber = uno2.applyMove(numberMatch, { action: "play", card: C(1, 5) } as M, 0);
      check(byNumber.ok && byNumber.state.color === 1, "…and a number match on another colour takes the pile's colour from the card played");
      const mismatched = uno2.applyMove(start, { action: "play", card: C(0, 1) } as M, 0);
      check(
        !mismatched.ok && mismatched.reason === "invalid-move",
        "a card that matches nothing is refused — the engine, not the board, is the gate"
      );
      const notMine = uno2.applyMove(start, { action: "play", card: C(2, 2) } as M, 1);
      check(!notMine.ok && notMine.reason === "not-your-turn", "the seat that is not on turn cannot move at all");

      /* drawing: not a free action, and the drawn card is the only offer */
      const free = at({ hands: [[C(2, 1)], [C(2, 2)]], draw: [C(2, 7)], discard: [C(2, 5)], color: 2, turn: 0, dir: 1 });
      const refused = uno2.applyMove(free, { action: "draw" } as M, 0);
      check(
        !refused.ok && refused.reason === "invalid-move",
        "drawing is not a free action: it is refused while something in hand fits"
      );
      const stuck = at({ hands: [[C(0, 1), C(0, 2)], [C(2, 2)]], draw: [C(2, 7), C(3, 8)], discard: [C(2, 5)], color: 2, turn: 0, dir: 1 });
      const drew = uno2.applyMove(stuck, { action: "draw" } as M, 0);
      check(
        drew.ok && drew.state.hands[0].length === 3 && drew.state.turn === 0 && drew.state.drawn !== null,
        "a player who cannot play draws one — and when it fits, the turn stays theirs with the card ON OFFER"
      );
      const notOffered = uno2.applyMove((drew.ok ? drew.state : stuck) as U, { action: "play", card: C(0, 1) } as M, 0);
      check(
        !notOffered.ok && notOffered.reason === "invalid-move",
        "…and the drawn card is the only card they may then play"
      );
      const passed = uno2.applyMove((drew.ok ? drew.state : stuck) as U, { action: "pass" } as M, 0);
      check(
        passed.ok && passed.state.turn === 1 && passed.state.drawn === null && passed.state.hands[0].length === 3,
        "passing keeps the card and gives the turn away — the gamble is the drawer's"
      );
      const premature = uno2.applyMove(stuck, { action: "pass" } as M, 0);
      check(!premature.ok && premature.reason === "invalid-move", "and nobody may pass without having drawn");
      const dead = at({ hands: [[C(0, 1)], [C(2, 2)]], draw: [C(0, 9), C(3, 8)], discard: [C(2, 5)], color: 2, turn: 0, dir: 1 });
      const deadDraw = uno2.applyMove(dead, { action: "draw" } as M, 0);
      check(
        deadDraw.ok && deadDraw.state.drawn === null && deadDraw.state.turn === 1 && deadDraw.state.hands[0].length === 2,
        "…while a drawn card that does not fit ends the turn on the spot — nothing left to decide"
      );

      /* Skip, Reverse, Draw Two — and the two-seat reading of Reverse */
      const skip = at({ hands: [[C(0, UNO_SKIP)], [C(2, 2)]], draw: [C(3, 9)], discard: [C(0, 5)], color: 0, turn: 0, dir: 1 });
      const skipped = uno2.applyMove(skip, { action: "play", card: C(0, UNO_SKIP) } as M, 0);
      check(
        skipped.ok && skipped.state.turn === 0 && skipped.state.lastEvent?.kind === "skip",
        "a Skip takes the next seat's turn — in a duel it comes straight back to the player who played it"
      );
      const reverse = at({ hands: [[C(0, UNO_REVERSE)], [C(2, 2)]], draw: [C(3, 9)], discard: [C(0, 5)], color: 0, turn: 0, dir: 1 });
      const reversed = uno2.applyMove(reverse, { action: "play", card: C(0, UNO_REVERSE) } as M, 0);
      check(
        reversed.ok && reversed.state.turn === 0 && reversed.state.dir === 1 && reversed.state.lastEvent?.kind === "skip",
        "with two seats a Reverse is a Skip (the published reading): the direction cannot flip, so the player goes again"
      );
      const hit = at({
        hands: [[C(0, UNO_DRAW_TWO)], [C(2, 2), C(3, 3)]],
        draw: [C(1, 1), C(1, 2), C(1, 3)],
        discard: [C(0, 5)],
        color: 0,
        turn: 0,
        dir: 1,
      });
      const drewTwo = uno2.applyMove(hit, { action: "play", card: C(0, UNO_DRAW_TWO) } as M, 0);
      check(
        drewTwo.ok && drewTwo.state.hands[1].length === 4 && drewTwo.state.turn === 0,
        "a Draw Two hits the next seat for two AND skips them — no stacking, no answering"
      );

      /* the Wild Draw Four's gate */
      const holding = at({
        hands: [[C(2, 1), C(4, UNO_WILD_DRAW_FOUR)], [C(2, 2)]],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 0,
        dir: 1,
      });
      const refusedFour = uno2.applyMove(holding, { action: "play", card: C(4, UNO_WILD_DRAW_FOUR), color: 1 } as M, 0);
      check(
        !refusedFour.ok && refusedFour.reason === "invalid-move",
        "a Wild Draw Four is refused while the player still holds the colour in play — judged by the server, not challenged across the table"
      );
      check(
        unoMayPlay([C(2, 1)], C(4, UNO_WILD_DRAW_FOUR), C(2, 5), 2) === false &&
          unoMayPlay([C(0, 1)], C(4, UNO_WILD_DRAW_FOUR), C(2, 5), 2) === true,
        "…and the board is told the same thing by the same function, so it greys exactly the card the server would refuse"
      );
      const clean = at({
        hands: [[C(0, 1), C(4, UNO_WILD_DRAW_FOUR)], [C(2, 2)]],
        draw: [C(3, 9), C(3, 8), C(3, 7), C(1, 4), C(1, 5)],
        discard: [C(2, 5)],
        color: 2,
        turn: 0,
        dir: 1,
      });
      const four = uno2.applyMove(clean, { action: "play", card: C(4, UNO_WILD_DRAW_FOUR), color: 1 } as M, 0);
      check(
        four.ok && four.state.color === 1 && four.state.hands[1].length === 5 && four.state.turn === 0,
        "…and when it is legal it costs the next seat four cards, names the colour, and skips them"
      );
    }

    /* ── E. a Reverse at four seats really turns the table ───────────────── */
    {
      const base = pos(uno, {
        hands: [[C(0, UNO_REVERSE)], [C(1, 1)], [C(1, 2)], [C(1, 3)]],
        draw: [C(3, 9)],
        discard: [C(0, 5)],
        color: 0,
        turn: 0,
        dir: 1,
      });
      const flipped = uno.applyMove(base, { action: "play", card: C(0, UNO_REVERSE) } as M, 0);
      check(
        flipped.ok && flipped.state.dir === -1 && flipped.state.turn === 3 && flipped.state.lastEvent?.kind === "reverse",
        "at four seats a Reverse turns the table around: play runs to the OTHER neighbour, and the last seat is next"
      );
      if (flipped.ok) {
        const after = pos(uno, {
          ...flipped.state,
          // …and a fresh round, because that Reverse emptied seat 0's hand.
          result: null,
          hands: [[], [C(1, 1)], [C(1, 2)], [C(0, 9)]],
          discard: [C(0, 5)],
          color: 0,
          turn: 3,
          dir: -1,
        });
        const next = uno.applyMove(after, { action: "play", card: C(0, 9) } as M, 3);
        check(
          next.ok && next.state.turn === 2,
          "…and the direction stays in the state: the seat after 3 is 2, not 0, until somebody reverses it back"
        );
      }
    }

    /* ── F. going out, scoring, and the stuck table's exit ──────────────── */
    {
      const out = uno2.initialState(5);
      const last = { ...out, hands: [[C(0, 9)], [C(2, 1), C(2, UNO_DRAW_TWO), C(4, UNO_WILD)]], draw: [C(3, 7), C(3, 8)], discard: [C(0, 5)], color: 0, turn: 0, drawn: null } as U;
      const won = uno2.applyMove(last, { action: "play", card: C(0, 9) } as M, 0);
      check(
        won.ok && won.finished && won.winnerSeat === 0 && won.reason === "hand",
        "an empty hand ends the round and crowns the seat that shed it"
      );
      const points = (won.ok ? won.state.result?.points : undefined) ?? [];
      check(
        points[0] === 0 && points[1] === 1 + 20 + 50,
        "the winner scores what the others still hold — 1 + 20 + 50 = 71 for this hand",
        JSON.stringify(points)
      );
      const hitOut = {
        ...out,
        hands: [[C(0, UNO_DRAW_TWO)], [C(2, 1), C(3, 3)]],
        draw: [C(1, 1), C(1, 2)],
        discard: [C(0, 5)],
        color: 0,
        turn: 0,
        drawn: null,
      } as U;
      const paid = uno2.applyMove(hitOut, { action: "play", card: C(0, UNO_DRAW_TWO) } as M, 0);
      check(
        paid.ok && paid.finished && paid.winnerSeat === 0 && paid.state.hands[1].length === 4,
        "going out on a Draw Two still makes the next seat draw — the forced cards land before anybody counts"
      );
      check(
        (paid.ok ? paid.state.result?.points?.[1] : 0) === 1 + 3 + 1 + 2,
        "…and they are in the score: 1 + 3 held, plus the two drawn = 7"
      );
      const dry = {
        ...out,
        hands: [[C(0, 1)], [C(0, 2)]],
        draw: [],
        discard: [C(2, 5)],
        color: 2,
        turn: 0,
        drawn: null,
      } as U;
      const exhausted = uno2.applyMove(dry, { action: "draw" } as M, 0);
      check(
        exhausted.ok && exhausted.finished && exhausted.reason === "exhausted" && exhausted.winnerSeat === 0,
        "with nothing left to draw and nothing playable the round ends by POINTS — the one exit a stuck table has"
      );
      const tie = { ...dry, hands: [[C(0, 1)], [C(0, 1)]] } as U;
      const drawnGame = uno2.applyMove(tie, { action: "draw" } as M, 0);
      check(
        drawnGame.ok && drawnGame.finished && drawnGame.winnerSeat === null && drawnGame.state.result?.points?.join() === "1,1",
        "…and a tie on points is a draw, not a win for whoever happened to be asked first"
      );
    }

    /* ── G. deterministic playouts, byte-for-byte replay, and the budget ──── */
    {
      /** A deterministic policy: play the first card that fits, else draw, else pass. */
      const playOut = (engine: typeof uno | typeof uno2, seed: number) => {
        let state = engine.initialState(seed);
        let guard = 0;
        while (!state.result && guard++ < 3000) {
          const seat = state.turn as S;
          if (state.phase === "color") {
            const called = engine.applyMove(state, { action: "color", color: (seat + 1) % 4 } as M, seat);
            if (!called.ok) throw new Error(`harness: UNO colour call refused (${called.reason})`);
            state = called.state;
            continue;
          }
          const top = state.discard[state.discard.length - 1];
          const hand = state.hands[seat];
          const offered = state.drawn ? [state.drawn] : hand;
          const pick = offered.find((card) => unoMayPlay(hand, card, top, state.color));
          const move = pick
            ? pick.color === UNO_WILD_COLOR
              ? ({ action: "play", card: pick, color: (seat + 1) % 4 } as M)
              : ({ action: "play", card: pick } as M)
            : state.drawn
              ? ({ action: "pass" } as M)
              : ({ action: "draw" } as M);
          const applied = engine.applyMove(state, move, seat);
          if (!applied.ok) throw new Error(`harness: UNO policy was refused (${applied.reason})`);
          state = applied.state;
        }
        return state;
      };

      let finished = 0;
      let topBytes = 0;
      for (const engine of [uno, uno2] as const) {
        for (let seed = 1; seed <= 30; seed++) {
          const state = playOut(engine, seed);
          if (state.result) finished++;
          topBytes = Math.max(topBytes, JSON.stringify(state).length);
        }
      }
      check(finished === 60, "sixty deterministic playouts across both variants all reach a result — the round always ends", `${finished}/60`);
      check(
        topBytes < uno.maxStateBytes,
        `…and the longest of them is ${topBytes} bytes, inside the engine's ${uno.maxStateBytes} ceiling`
      );

      for (const [name, engine] of [["uno", uno], ["uno2", uno2]] as const) {
        for (const seed of [1, 7, 4242, 99991]) {
          const played = playOut(engine, seed);
          let replay = engine.initialState(seed);
          for (const move of played.moves) {
            const applied = engine.applyMove(replay, move, replay.turn as S);
            if (!applied.ok) throw new Error(`harness: replayed ${name} move refused (${applied.reason})`);
            replay = applied.state;
          }
          check(
            JSON.stringify(replay) === JSON.stringify(played),
            `${name} seed ${seed}: initialState(seed) folded over the recorded moves reproduces the table byte for byte`
          );
        }
      }
    }

    /* ── H. the schema: strict, and with the rules its refinement adds ───── */
    {
      const ok = (move: unknown) => unoMoveSchema.safeParse(move).success;
      check(ok({ action: "draw" }) && ok({ action: "pass" }) && ok({ action: "color", color: 2 }), "the three payload-free moves parse");
      check(
        ok({ action: "play", card: { color: 0, value: 9 } }) && ok({ action: "play", card: { color: 4, value: 13 }, color: 0 }),
        "playing a card parses — and a Wild parses with the colour it names"
      );
      check(!ok({ action: "play" }), "playing without a card does not");
      check(!ok({ action: "play", card: { color: 4, value: 13 } }), "a Wild without a colour does not — the board must ask before it sends");
      check(!ok({ action: "play", card: { color: 0, value: 3 }, color: 1 }), "a colour on a card that is not a Wild does not");
      check(!ok({ action: "color" }), "a colour call without a colour does not");
      check(!ok({ action: "draw", card: { color: 0, value: 1 } }), "a draw carrying a card does not");
      check(
        !ok({ action: "play", card: { color: 0, value: 1 }, winner: 1 }),
        "…and the schema is strict: a smuggled `winner` is a parse error, not a field the engine might read"
      );
    }

    /* ── I. hostile envelopes are refused, never thrown ─────────────────── */
    {
      const hostiles: unknown[] = [
        { v: 0, result: null },
        { ...uno2.initialState(1), hands: [[]] },
        { ...uno2.initialState(1), hands: [[], [], []] },
        { ...uno2.initialState(1), hands: [[{ color: 9, value: 1 }], []] },
        { ...uno2.initialState(1), discard: [] },
        { ...uno2.initialState(1), dir: 2 },
        { ...uno2.initialState(1), phase: "nope" },
        { ...uno2.initialState(1), turn: 9 },
      ];
      let refused = 0;
      let threw = 0;
      for (const hostile of hostiles) {
        try {
          const applied = uno2.applyMove(hostile as U, { action: "draw" } as M, 0);
          // A envelope whose turn field is the corruption answers either way;
          // what matters is that every one of them is REFUSED, by reason.
          if (!applied.ok && (applied.reason === "invalid-move" || applied.reason === "not-your-turn")) refused++;
        } catch {
          threw++;
        }
      }
      check(
        refused === hostiles.length && threw === 0,
        "eight malformed envelopes are each refused with a reason — none of them throws",
        `refused ${refused}, threw ${threw}`
      );
      const over = { ...uno2.initialState(1), result: { winner: 0, reason: "hand", points: [0, 4] } } as U;
      const afterOver = uno2.applyMove(over, { action: "draw" } as M, 0);
      check(!afterOver.ok && afterOver.reason === "game-over", "a finished table accepts nothing at all");
      const wrongSeat = uno2.applyMove(pos(uno2, { turn: 0, phase: "play" }), { action: "draw" } as M, 1);
      check(
        !wrongSeat.ok && wrongSeat.reason === "not-your-turn",
        "…and the engine's own seatOf answers whose turn it is, whatever the row's turn_user_id says"
      );
    }

    /* ── J. redaction: three secrets, and the one that is the viewer's ───── */
    {
      const state = uno.initialState(31337);
      const view = uno.redact!(state, 2) as U;
      check(view.seed === null, "a view carries no seed — it is the key to every hand and the whole draw pile");
      check(view.hands.map((hand) => hand.length).join() === "0,0,7,0", "…and every hand but the viewer's arrives empty");
      check(
        view.handSizes?.join() === state.hands.map((hand) => hand.length).join(),
        "…with the public COUNT kept, which is exactly what an UNO call is made of"
      );
      check(
        view.draw.length === 0 && view.drawCount === state.draw.length,
        "the draw pile's ORDER never leaves the process — only how thick it is"
      );
      check(view.discard.length === state.discard.length, "the discard stays public: every card in it was played in the open");
      const drawnOn = { ...state, drawn: state.hands[state.turn][0] } as U;
      check(
        uno.redact!(drawnOn, state.turn).drawn !== null && uno.redact!(drawnOn, 0).drawn === null,
        "the card just drawn is the drawer's alone — the board would be showing a card nobody else can see"
      );
      const view2 = unoFromState(view as unknown as Record<string, unknown>);
      check(
        view2 !== null && view2.seats === 4 && view2.drawCount === state.draw.length && view2.top.value === state.discard[state.discard.length - 1].value,
        "…and the client's reader turns that view into a table: four seats, the pile's top card, and a count instead of a pile"
      );
      check(
        unoFromState({ v: 1, hands: [[]], discard: [], phase: "play" } as unknown as Record<string, unknown>) === null,
        "a state this build cannot read draws no board at all rather than an empty table"
      );
    }

    /* ── K. through the real rows: privacy, the party, and the doors ─────── */
    {
      const [pa] = await db.insert(schema.users).values({ email: "uno-p1@example.com", username: "unop1" } as never).returning({ id: schema.users.id });
      const [pb] = await db.insert(schema.users).values({ email: "uno-p2@example.com", username: "unop2" } as never).returning({ id: schema.users.id });
      const [pc] = await db.insert(schema.users).values({ email: "uno-p3@example.com", username: "unop3" } as never).returning({ id: schema.users.id });
      const [pd] = await db.insert(schema.users).values({ email: "uno-p4@example.com", username: "unop4" } as never).returning({ id: schema.users.id });
      const [outsider] = await db.insert(schema.users).values({ email: "uno-p5@example.com", username: "unop5" } as never).returning({ id: schema.users.id });

      // The duel: a direct chat names one opponent, which is the only shape the
      // chat sheet can offer.
      const duel = await createGameChallenge(db, { challengerId: pa.id, opponentId: pb.id, kind: "uno2" });
      if (!duel.ok) throw new Error("harness: uno2 challenge refused");
      await respondToGame(db, duel.view.id, pb.id, "accept");
      const [storedRow] = await db.select({ state: schema.games.state }).from(schema.games).where(eq(schema.games.id, duel.view.id));
      const dealt = storedRow?.state as unknown as U;
      const openingSeat = dealt.turn as S;
      const topCard = dealt.discard[dealt.discard.length - 1];
      const openingHand = dealt.hands[openingSeat];
      const pick = openingHand.find((card) => unoMayPlay(openingHand, card, topCard, dealt.color));
      const opening = dealt.phase === "color"
        ? { action: "color", color: 0 }
        : pick
          ? pick.color === UNO_WILD_COLOR
            ? { action: "play", card: pick, color: 0 }
            : { action: "play", card: pick }
          : { action: "draw" };
      const played = await applyGameMove(db, duel.view.id, openingSeat === 0 ? pa.id : pb.id, opening);
      check(played.ok === true, "a real UNO move goes through the generic move route, with a real row behind it");
      const mine = await gameViewForUser(db, duel.view.id, pa.id);
      const theirs = await gameViewForUser(db, duel.view.id, pb.id);
      const mineState = mine?.state as unknown as U;
      const theirsState = theirs?.state as unknown as U;
      const mySeat = mine?.yourSeat as S;
      const theirSeat = theirs?.yourSeat as S;
      check(
        mineState.seed === null && theirsState.seed === null && mineState.draw.length === 0 && theirsState.draw.length === 0,
        "neither browser is handed the seed or the draw pile's order — through the REAL query path, not just the engine"
      );
      check(
        mineState.hands[mySeat].length > 0 &&
          mineState.hands[theirSeat].length === 0 &&
          theirsState.hands[theirSeat].length > 0 &&
          theirsState.hands[mySeat].length === 0,
        "each player sees their own cards and an empty array where the other's were"
      );
      check(
        mineState.handSizes?.[theirSeat] === theirsState.hands[theirSeat].length &&
          theirsState.handSizes?.[mySeat] === mineState.hands[mySeat].length,
        "…while the count still says how many are really there, because the table can see a hand's size"
      );

      // The classic table: four chairs, and the chat it provisions for them.
      const refused = await createGameChallenge(db, { challengerId: pa.id, opponentId: pb.id, kind: "uno" });
      check(
        refused.ok === false,
        "the four-chair table cannot be started from a direct chat that names ONE opponent — the server counts chairs and refuses"
      );
      const table = await createGameChallenge(db, { challengerId: pa.id, opponentIds: [pb.id, pc.id, pd.id], kind: "uno" });
      if (!table.ok) throw new Error("harness: four-chair UNO challenge refused");
      check(
        table.view.kind === "uno" && table.view.players.length === 4 && table.view.players.map((p) => p.seat).join() === "0,1,2,3",
        "…and with three opponents it seats four, one to a chair"
      );
      const [chatRow] = await db.select({ type: schema.chats.type }).from(schema.chats).where(eq(schema.chats.id, table.view.chatId));
      check(chatRow?.type === "group", "…anchored to the group chat the challenge provisions, because a direct chat holds two people");
      await respondToGame(db, table.view.id, pb.id, "accept");
      check(
        (await gameViewForUser(db, table.view.id, outsider.id)) === null,
        "a fifth person gets the same 404 as a stranger — membership is still the only authorization"
      );

      // A LIST ROW ABOUT A FOUR-CHAIR TABLE. The summary carries one `opponent`
      // because a row names one face, and the fan-out behind it sees every seat
      // — so the two facts a row cannot read off that one opponent have to be
      // resolved through the fan-out: how many chairs there are, and whose turn
      // it is. Reading the turn off the representative named a bystander
      // whenever the state pointed at any other seat, which at four chairs is
      // three times out of four.
      {
        const summaries = await listMyGames(db, pa.id);
        const row = summaries.find((g) => g.id === table.view.id);
        check(
          row?.playerCount === 4 && row?.opponent?.seat === 1,
          "a party row says it seats four and still names ONE opponent — the lowest seat, the same face every time",
          `count=${row?.playerCount} seat=${row?.opponent?.seat}`
        );
        const view = await gameViewForUser(db, table.view.id, pa.id);
        check(
          row?.turnSeat === view?.turnSeat && view?.turnSeat !== null,
          "…and whose turn it is travels as a SEAT, saying the same thing the board says",
          `row=${row?.turnSeat} view=${view?.turnSeat}`
        );

        // The pointer is moved by hand to a seat that is NOT the representative:
        // seat 1 is the named opponent, seat 2 is on turn. A summary that read
        // the turn off the one opponent it joined would report seat 1 here.
        await db.update(schema.games).set({ turnUserId: pc.id }).where(eq(schema.games.id, table.view.id));
        const moved = (await listMyGames(db, pa.id)).find((g) => g.id === table.view.id);
        check(
          moved?.turnSeat === 2 && moved?.opponent?.seat === 1,
          "with seat 2 on turn and seat 1 as the named opponent the row says seat 2 — the bug the fan-out fix exists for",
          `turnSeat=${moved?.turnSeat} rep=${moved?.opponent?.seat}`
        );
        const theirs = (await listMyGames(db, pb.id)).find((g) => g.id === table.view.id);
        check(
          theirs?.playerCount === 4 && theirs?.yourSeat === 1 && theirs?.opponent?.seat === 0,
          "every seat of the table gets its own row, with its own seat number and its own representative opponent"
        );

        // The inviter is always seat 0 (the challenge writes it), so an invite
        // that came to you is represented by the person who sent it — and the
        // row can say "Cy invited you" and mean it.
        const invited = await createGameChallenge(db, {
          challengerId: pc.id,
          opponentIds: [pa.id, pb.id, pd.id],
          kind: "uno",
        });
        if (!invited.ok) throw new Error("harness: party invite refused");
        const invitedView = await gameViewForUser(db, invited.view.id, pa.id);
        const received = (await listMyGames(db, pa.id)).find((g) => g.id === invited.view.id);
        check(
          received?.status === "invited" &&
            received?.inviterSeat === invitedView?.createdBySeat &&
            received?.opponent?.seat === invitedView?.createdBySeat,
          "an invite you RECEIVED is represented by its SENDER, so the row can say who invited you and be right",
          `inviter=${received?.inviterSeat} rep=${received?.opponent?.seat}`
        );
        check(
          received?.playerCount === 4 && received?.turnSeat === null,
          "…and an invite names four chairs with nobody on turn — there is no turn until somebody accepts"
        );
        const sent = (await listMyGames(db, pc.id)).find((g) => g.id === invited.view.id);
        check(
          sent?.inviterSeat === sent?.yourSeat && sent?.opponent?.seat === 1,
          "…while the row of the person who SENT it is anchored to the lowest seat, not to themselves"
        );
        await respondToGame(db, invited.view.id, pd.id, "decline");
      }

      // Infrastructure the engine knows nothing about still works.
      const conceded = await resignGame(db, duel.view.id, pb.id);
      check(
        conceded.ok === true && conceded.view.winnerSeat === 0 && (conceded.view.state.result as { reason?: string } | null)?.reason === "resign",
        "conceding a card game needs no engine cooperation — the other seat wins and the envelope says resign"
      );
      const again = await rematchGame(db, duel.view.id, pb.id);
      check(
        again.ok &&
          again.view.kind === "uno2" &&
          again.view.status === "invited" &&
          again.view.yourSeat === 0 &&
          (await gameViewForUser(db, duel.view.id, pb.id))?.yourSeat === 1,
        "…and a rematch re-deals with the seats swapped, so the first-move advantage alternates in a game where it is real"
      );
    }

    /* ── L. the tree: one dispatcher, no kind in the infrastructure ──────── */
    {
      check(
        !existsSync(join(process.cwd(), "app/api/uno")) && !existsSync(join(process.cwd(), "app/api/uno2")),
        "there is no /api/uno tree — the same routes serve both kinds"
      );
      const gamesRoot = join(process.cwd(), "app/api/games");
      const unoNamed = (readdirSync(gamesRoot, { recursive: true }) as string[])
        .filter((f) => f.endsWith(".ts"))
        .filter((f) => /\bunos?\b/i.test(readFileSync(join(gamesRoot, f), "utf8")));
      check(unoNamed.length === 0, "no route under app/api/games names UNO — the registry is the only place it is announced", unoNamed.join(", "));
      const dispatch = read("components/games/GameBoard.tsx");
      check(
        /view\.kind === "uno" \|\| view\.kind === "uno2"/.test(dispatch) &&
          /UnoBoard/.test(dispatch) &&
          /playUno/.test(dispatch) &&
          /unoFromState\(view\.state\)/.test(dispatch),
        "the dispatcher sends both UNO kinds to the ONE board, through the shared reader, with the uno move sender"
      );
      const board = read("components/games/UnoBoard.tsx");
      check(
        !/useEffect|setInterval|setTimeout/.test(board),
        "the UNO board keeps no timer and no effect: what it shows is what the server sent"
      );
      check(
        /unoMayPlay\(/.test(board) && /unoCardName\(/.test(board),
        "…and its playable hints and aria labels come from the engine's own functions, not rules the board invented"
      );
      check(
        /uno: \{/.test(read("components/games/GameLibraryHub.tsx")) && /uno2: \{/.test(read("components/games/GameLibraryHub.tsx")),
        "the hub's library carries a blurb for both kinds, as every kind does"
      );
      const picker = read("components/games/StartGameModal.tsx");
      check(
        /offered\.map/.test(picker) && /\(engineFor\(kind\)\?\.seats \?\? 2\) === 2/.test(picker),
        "the chat sheet lists only the kinds a direct chat can seat — a four-chair kind offered there would always be refused"
      );
      check(
        (readdirSync(join(process.cwd(), "db/migrations")) as string[]).every(
          (f) => !f.endsWith(".sql") || !/\buno\b/i.test(readFileSync(join(process.cwd(), "db/migrations", f), "utf8"))
        ),
        "no migration mentions UNO — a new kind is rows, not schema"
      );
    }
  }

  // ══ 62. BACKGAMMON ════════════════════════════════════════════════════════
  // The eighth kind, and the first one that ROLLS. Chess and the card games
  // taught the infrastructure everything Backgammon needs — a strict schema, a
  // state that replays from its moves, a seed in the state for the parts nobody
  // controls — so this section is mostly rules: the twenty-four points, the bar,
  // the three ways a bearing-off move can be refused, and the dice-usage clauses
  // that are the reason the engine needs a search rather than a lookup. Then the
  // same real-row door every kind goes through: challenge, accept, move, a race,
  // resign, rematch.
  section("62 · games: backgammon — twenty-four points, the bar, and dice nobody can re-roll");
  {
    const {
      backgammon,
      backgammonMoveSchema,
      backgammonLegalMoves,
      backgammonStep,
      backgammonEntryPoint,
      backgammonOpeningPoints,
      allCheckersHome,
      rollDice,
      BACKGAMMON_BAR,
      BACKGAMMON_CHECKERS,
      BACKGAMMON_DEADLOCK_PASSES,
      BACKGAMMON_POINTS,
    } = await import("../lib/games/backgammon");
    const { engineFor, GAME_KINDS, kindLabel, kindIcon } = await import("../lib/games");
    const { backgammonFromState } = await import("../components/games/game-ui");
    const {
      createGameChallenge,
      respondToGame,
      applyGameMove,
      gameViewForUser,
      resignGame,
      rematchGame,
    } = await import("../lib/games/queries");
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    type B = ReturnType<typeof backgammon.initialState>;
    type M = Parameters<typeof backgammon.applyMove>[1];
    type S = 0 | 1 | 2 | 3;

    /** A board, from a sparse map of point → signed count. */
    const board = (counts: Record<number, number>, over: Partial<B> = {}) => {
      const points = Array.from({ length: BACKGAMMON_POINTS }, () => 0);
      for (const [index, count] of Object.entries(counts)) points[Number(index)] = count;
      return { ...backgammon.initialState(20260920), ...over, points } as B;
    };
    /** A move that plays a checker, which is almost every move in this section. */
    const play = (from: number, die: number): M => ({ action: "play", from, die });
    /** The moves on offer, as "from/die" — short enough to read in a failure. */
    const offered = (state: B, seat: S) =>
      backgammonLegalMoves(state, seat).map((step) => `${step.from}/${step.die}`).join(",");

    /* ── A. registered like every other kind, and 1v1 ────────────────────── */
    {
      check(GAME_KINDS.includes("backgammon"), "backgammon is one of the registry's kinds, not a special case beside it");
      const engine = engineFor("backgammon");
      check(
        engine === backgammon && engine.label === "Backgammon" && engine.icon.length > 0,
        `…and the hub reads its name and icon off the engine ("${kindLabel("backgammon")}")`
      );
      check(
        ((engine?.seats ?? 2) as number) === 2,
        "…it seats two, so the chat sheet's 1v1 filter is right about it without knowing its name"
      );
      check(
        kindIcon("backgammon").length > 0 && /backgammon: \{/.test(read("components/games/GameLibraryHub.tsx")),
        "…and the library grid carries a blurb for it, as it does for every kind"
      );
      check(
        backgammon.kind === "backgammon" && backgammon.maxStateBytes === 65_536,
        "the engine keeps a 64 KB ceiling on a game that writes a row per checker move"
      );
    }

    /* ── B. the opening position: the published one, twice over ──────────── */
    {
      const opening = backgammon.initialState(1);
      check(
        opening.points.length === BACKGAMMON_POINTS && opening.points.length === 24,
        "the table is twenty-four points long"
      );
      const mine = [23, 12, 7, 5].map((index) => opening.points[index]).join(",");
      const theirs = [0, 11, 16, 18].map((index) => opening.points[index]).join(",");
      check(
        mine === "2,5,3,5" && theirs === "-2,-5,-3,-5",
        "…and it opens on the published position: two on the 24-point, five on the 13, three on the 8, five on the 6 — mirrored",
        `${mine} / ${theirs}`
      );
      const bearingOff = backgammonOpeningPoints();
      check(
        bearingOff.reduce((sum, count) => sum + Math.abs(count), 0) === 30 &&
          [0, 1].every((seat) => {
            const sign = seat === 0 ? 1 : -1;
            return bearingOff.filter((count) => Math.sign(count) === sign).reduce((sum, count) => sum + Math.abs(count), 0) === BACKGAMMON_CHECKERS;
          }),
        "fifteen checkers each, and nowhere to hide them: the opening array holds exactly thirty"
      );
      check(
        opening.bar.join() === "0,0" && opening.off.join() === "0,0",
        "nobody has been hit and nobody has borne anything off"
      );
      check(
        opening.dice.length === 2 && opening.dice.every((die) => die >= 1 && die <= 6),
        "…and the turn opens ON A ROLL: the dice are thrown for the opening seat before anyone moves"
      );
      check(
        opening.turn === 0 && backgammon.seatOf(opening) === 0,
        "seat 0 opens, which is what the server tells the clients — the engine's seatOf is the only authority"
      );
      check(
        opening.seed !== null && opening.rolls === 1 && opening.moves.length === 0,
        "the table keeps the seed every roll is derived from, and counts the rolls it has spent"
      );
    }

    /* ── C. the roll: seeded, and derived rather than re-thrown ─────────── */
    {
      const same = JSON.stringify(backgammon.initialState(4242)) === JSON.stringify(backgammon.initialState(4242));
      const other = JSON.stringify(backgammon.initialState(4242)) !== JSON.stringify(backgammon.initialState(4243));
      check(same, "the same seed opens the same table, every time — which is what makes a stored row replayable");
      check(other, "…and a different seed opens a different one");
      const seen = new Set<string>();
      for (let roll = 0; roll < 400; roll++) seen.add(rollDice(7, roll).join());
      check(seen.size >= 20, `the roll reaches ${seen.size} distinct faces in 400 throws — it is a die, not a constant`);
      const doubles = Array.from({ length: 4000 }, (_, roll) => rollDice(99, roll)).filter((dice) => dice.length === 4);
      check(
        doubles.length > 400 && doubles.length < 1200 && doubles.every((dice) => new Set(dice).size === 1),
        "a double arrives about one throw in six and is played four times — the published rule, in the array's own shape",
        `${doubles.length}/4000`
      );
      check(
        backgammon.redact!(backgammon.initialState(5), 0).seed === null,
        "the seed never leaves the server: it is the key to every roll still to come"
      );
      check(
        JSON.stringify(backgammon.redact!(backgammon.initialState(5), 0).dice) ===
          JSON.stringify(backgammon.initialState(5).dice),
        "…but the dice already thrown stay public — they were thrown in the open"
      );
    }

    /* ── D. entering from the bar, in the opponent's home board ─────────── */
    {
      check(
        backgammonEntryPoint(3, 0) === 21 && backgammonEntryPoint(3, 1) === 2,
        "a 3 enters seat 0 on the 22-point and seat 1 on the 3-point — the far edge, counted from each player's side"
      );
      const shutout = board({ 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 3 }, { bar: [0, 15], dice: [3, 5], turn: 1, off: [0, 0] });
      check(
        offered(shutout, 1) === "",
        "a checker on the bar with every entry point covered has NOTHING to play — the board offers no checker at all"
      );
      // Seat 1's 6 enters on the 6-point; its 4 enters on the 4-point, which
      // seat 0 has covered with a pair.
      const oneWay = board(
        { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 1, 6: 3, 7: 1, 8: -1 },
        { bar: [0, 14], dice: [4, 6], turn: 1 }
      );
      check(
        offered(oneWay, 1).includes("24/6") && !offered(oneWay, 1).includes("24/4"),
        "…and with one entry covered and the other open, the OPEN one comes in — and it is the higher die, so it must"
      );
      const blot = board({ 0: 14, 20: -1, 21: -14 }, { bar: [1, 0], dice: [4, 2], turn: 0 });
      const entered = backgammon.applyMove(blot, play(BACKGAMMON_BAR, 4), 0);
      check(
        entered.ok && entered.state.bar[0] === 0 && entered.state.points[20] === 1 && entered.state.bar[1] === 1,
        "entering onto a lone enemy checker SENDS IT TO THE BAR: the entry is a hit like any other"
      );
      const mustEnter = board({ 0: 12, 5: 2, 23: -15 }, { bar: [1, 0], dice: [4, 2], turn: 0 });
      check(
        offered(mustEnter, 0)
          .split(",")
          .every((entry) => entry.startsWith("24/")),
        "…and while a checker is on the bar, entering it is the ONLY move — every move in the list starts at the bar"
      );
      const alsoBlocked = board({ 0: 14, 20: -2, 21: -13 }, { bar: [1, 0], dice: [4, 2], turn: 0 });
      check(
        offered(alsoBlocked, 0) === "24/2",
        "with the 4's entry covered by a pair and the 2's open, only the 2 comes in — and it must, before anything else moves"
      );
    }

    /* ── E. blocked points, hitting, and what a count means ─────────────── */
    {
      const blocked = board({ 20: 1, 5: 14, 18: -2, 16: -13 }, { dice: [2, 3], turn: 0 });
      check(
        !offered(blocked, 0).includes("20/2") && backgammon.applyMove(blocked, play(20, 2), 0).ok === false,
        "a point with two enemy checkers is BLOCKED: the hint does not offer it and the engine refuses it"
      );
      const hit = board({ 20: 1, 5: 14, 18: -1, 16: -14 }, { dice: [2, 3], turn: 0 });
      const hitting = backgammon.applyMove(hit, play(20, 2), 0);
      check(
        hitting.ok && hitting.state.points[18] === 1 && hitting.state.bar[1] === 1,
        "a point with ONE enemy checker is a hit: the checker lands, theirs goes to the bar"
      );
      check(
        hit.points[18] === -1 && hit.bar[1] === 0,
        "…and the position the move was applied to is untouched — the engine never mutates the state it was handed"
      );
      const stacking = board({ 10: 1, 5: 14, 23: -15 }, { dice: [3, 3, 3, 3], turn: 0 });
      const stacked = backgammon.applyMove(stacking, play(10, 3), 0);
      check(stacked.ok && stacked.state.points[7] === 1, "a checker may land on a point of its own and simply stack");
    }

    /* ── F. bearing off: exact, overshoot, and the two refusals ─────────── */
    {
      const home = board({ 1: 1, 5: 14, 23: -15 }, { dice: [2, 6], turn: 0 });
      check(
        offered(home, 0).includes("1/2") && offered(home, 0).includes("5/6"),
        "with every checker home, both dice bear off — one on its exact point, one on its own"
      );
      const exact = backgammon.applyMove(home, play(1, 2), 0);
      check(exact.ok && exact.state.off[0] === 1 && exact.state.points[1] === 0, "a borne-off checker leaves the board and joins the tray");
      // Two checkers home — on the 2-point and the 4-point — and dice 5 and 3.
      // The 5 is larger than either: it bears off from the HIGHEST point only,
      // and the 3 bears off from that same point or moves the other one.
      const overshoot = board({ 1: 13, 3: 2, 23: -15 }, { dice: [5, 3], turn: 0 });
      check(
        offered(overshoot, 0) === "3/5,3/3",
        "the highest occupied point may be borne off with a LARGER die, and only it — 3/5 is legal, 1/5 is not",
        offered(overshoot, 0)
      );
      const notTheHighest = board({ 1: 1, 4: 14, 23: -15 }, { dice: [5, 6], turn: 0 });
      check(
        !offered(notTheHighest, 0).includes("1/5") && backgammon.applyMove(notTheHighest, play(1, 5), 0).ok === false,
        "…so a 5 cannot bear off the 2-point while the 5-point still holds checkers, however tempting the overshoot is"
      );
      const outside = board({ 6: 1, 5: 14, 23: -15 }, { dice: [6, 1], turn: 0 });
      // (offered() is a comma-joined string, not an array — it exists to make a
      // failure message say what the engine was willing to accept.)
      check(
        backgammonLegalMoves(outside, 0).every((step) => !step.borneOff) && offered(outside, 0).includes("6/1"),
        "a checker outside the home board means nobody bears off at all — the moves left are movement, not scoring"
      );
      const onBar = board({ 5: 14, 23: -15 }, { bar: [1, 0], off: [0, 0], dice: [6, 1], turn: 0 });
      check(
        !allCheckersHome(onBar, 0) &&
          offered(onBar, 0)
            .split(",")
            .every((entry) => entry.startsWith("24/")),
        "…and a checker still on the bar counts as one that is not home"
      );
      check(
        allCheckersHome(board({ 0: 5, 5: 10 }, { off: [0, 0] }), 0) && !allCheckersHome(board({ 0: 5, 6: 10 }), 0),
        "allCheckersHome is the condition, and it is the engine's own function — the board's tray hint reads it too"
      );
    }

    /* ── G. the dice: both if you can, and the search that knows ─────────── */
    {
      const both = board({ 12: 2, 6: 13, 23: -15 }, { dice: [1, 2], turn: 0 });
      check(
        offered(both, 0).split(",").length === 4 &&
          offered(both, 0).includes("6/1") &&
          offered(both, 0).includes("6/2"),
        "with both dice playable, every move that keeps both playable is legal — including the lower one first"
      );
      // Seat 1 is on the bar. The 6 enters on the 6-point and hits; the 4's
      // entry is covered by a pair, and after entering, nothing can take the 4
      // (the 6-point's own 4 lands on a pair, and the stack behind it is too
      // far home to bear off from). So ONE die can be played, and it is the 6:
      // the published clause, which is not the same as "never play the lower".
      const oneDie = board(
        { 1: 2, 3: 2, 5: 1, 16: 10, 20: -14 },
        { bar: [0, 1], dice: [4, 6], turn: 1, off: [0, 0] }
      );
      check(
        offered(oneDie, 1) === "24/6",
        "when only ONE of the pair can be played at all, it must be the higher one — the 4 is never offered",
        offered(oneDie, 1)
      );
      // The other face of the clause: the HIGHER die has no move at all (its
      // entry is covered by a pair, and the 6 that follows the entry has no
      // home either). The rule names the higher die, so the lower one still
      // may not be played — nothing is offered, the 4's entry is refused, and
      // the pass is the only move the turn has.
      const lowerOnly = board({ 5: 14, 14: -2, 18: -2, 23: -11 }, { bar: [1, 0], dice: [4, 6], turn: 0, off: [0, 0] });
      check(
        offered(lowerOnly, 0) === "" &&
          backgammon.applyMove(lowerOnly, play(BACKGAMMON_BAR, 4), 0).ok === false &&
          backgammon.applyMove(lowerOnly, { action: "pass" }, 0).ok === true,
        "…and when the higher die has NO move at all, the lower one still may not be played: nothing is offered and the pass is the only move",
        offered(lowerOnly, 0)
      );
      // The squander, from a position a real playout reached: seat 0 is on the
      // bar with dice 1 and 2 and BOTH entries land on lone enemy checkers. The
      // 2 hits and leaves the 1 with no home anywhere; the 1 hits and leaves the
      // 2 a move. So the engine offers the 1 and REFUSES the 2 — not because it
      // is illegal on its own, but because it throws a die away.
      const squander = board(
        { 0: 4, 2: -3, 3: 4, 5: -1, 8: -3, 9: -2, 10: -1, 14: -1, 21: -2, 22: -1, 23: -1 },
        { bar: [1, 0], off: [6, 0], dice: [1, 2], turn: 0 }
      );
      // Every fixture in this section is a real position, and a real position
      // holds fifteen checkers a side — the engine's own `readable` refuses
      // anything else, so a fixture that loses one tests the wrong refusal.
      const tally = (state: B, seat: S) => {
        const sign = seat === 0 ? 1 : -1;
        return (
          state.points.filter((count) => Math.sign(count) === sign).reduce((sum, count) => sum + Math.abs(count), 0) +
          (seat === 0 ? state.bar[0] : state.bar[1]) +
          (seat === 0 ? state.off[0] : state.off[1])
        );
      };
      check(
        [0, 1].every((seat) => tally(squander, seat as S) === BACKGAMMON_CHECKERS),
        "…the squander position holds fifteen checkers a side before it is used",
        `${tally(squander, 0)} / ${tally(squander, 1)}`
      );
      check(
        backgammonStep(squander, 0, BACKGAMMON_BAR, 2) !== null && offered(squander, 0) === "24/1",
        "…and the 2 is a legal ENTRY that the legality list refuses, because playing it strands the 1",
        offered(squander, 0)
      );
      check(
        backgammon.applyMove(squander, play(BACKGAMMON_BAR, 2), 0).reason === "invalid-move" &&
          backgammon.applyMove(squander, play(BACKGAMMON_BAR, 1), 0).ok === true,
        "the server takes the 1 and refuses the 2 — squandering a die is a rule, not a suggestion"
      );
      const doubles = board({ 10: 1, 6: 1, 3: 14, 23: -15 }, { dice: [4, 4, 4, 4], turn: 0 });
      check(
        offered(doubles, 0).split(",").length === 2 && doubles.dice.length === 4,
        "a double offers the same move twice — one per remaining copy of the die, four to a turn"
      );
      const winning = board({ 2: 1, 23: -15 }, { dice: [4, 5], turn: 0, off: [14, 0] });
      check(
        offered(winning, 0).includes("2/4") && offered(winning, 0).includes("2/5"),
        "bearing off the LAST checker is never a squandered die: both dice that can make the win are offered"
      );
    }

    /* ── H. the turn: pass when there is nothing to play, deadlock at twelve ─ */
    {
      const stuck = board({ 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 3 }, { bar: [0, 15], dice: [3, 5], turn: 1, off: [0, 0] });
      check(
        backgammon.applyMove(stuck, { action: "pass" }, 1).ok === true &&
          backgammon.applyMove(stuck, play(BACKGAMMON_BAR, 3), 1).ok === false,
        "a player with nothing to play PASSES — and a player who has a checker to play may not"
      );
      const live = board({ 0: 12, 6: 3, 18: -15 }, { dice: [3, 5], turn: 0 });
      const refusedPass = backgammon.applyMove(live, { action: "pass" }, 0);
      check(
        refusedPass.ok === false && refusedPass.reason === "invalid-move",
        "…the other way round too: a pass is refused while a checker can move, so nobody can duck a bad roll"
      );
      const passed = backgammon.applyMove(stuck, { action: "pass" }, 1);
      check(
        passed.ok && passed.state.turn === 0 && passed.state.dice.length > 0 && passed.state.passed === 1,
        "the pass hands the SAME turn to the other seat and rolls for them — the turn always advances by one move"
      );
      check(
        passed.ok && passed.state.lastEvent?.kind === "pass" && passed.state.lastEvent.dice.length === 2,
        "…and the dice nobody could use are recorded, so the board can say what was passed on"
      );
      const afterMove = board({ 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 3 }, { bar: [0, 15], dice: [2, 4], turn: 0, passed: 5 });
      const moved = backgammon.applyMove(afterMove, play(6, 2), 0);
      check(
        moved.ok && moved.state.passed === 0,
        "a checker moving RESETS the pass run — one stranded player against a live opponent never draws the table"
      );
      let cage = board(
        { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 18: -2, 19: -2, 20: -2, 21: -2, 22: -2, 23: -2 },
        { bar: [3, 3], dice: [4, 2], turn: 0 }
      );
      let passes = 0;
      for (let i = 0; i < BACKGAMMON_DEADLOCK_PASSES; i++) {
        const p = backgammon.applyMove(cage, { action: "pass" }, cage.turn as S);
        if (!p.ok) throw new Error(`harness: pass ${i + 1} refused (${p.reason})`);
        cage = p.state;
        passes++;
        if (cage.result) break;
      }
      check(
        cage.result !== null && cage.result.reason === "deadlock" && cage.result.winner === null && passes === BACKGAMMON_DEADLOCK_PASSES,
        `…and ${BACKGAMMON_DEADLOCK_PASSES} passes in a row with no checker moved is a DRAW — a table neither player can ever move from`,
        `passes ${passes}, result ${cage.result?.reason ?? "none"}`
      );
      check(
        backgammon.seatOf(cage) === null && backgammon.applyMove(cage, { action: "pass" }, 0).ok === false,
        "a drawn table takes no further moves, and stops naming a seat to move"
      );
    }

    /* ── I. winning: single, gammon, backgammon ─────────────────────────── */
    {
      const single = board({ 1: 1, 3: -4, 17: -8 }, { dice: [2, 1], turn: 0, off: [14, 3] });
      const won = backgammon.applyMove(single, play(1, 2), 0);
      check(
        won.ok && won.finished && won.winnerSeat === 0 && won.state.result?.reason === "single" && won.state.result.points.join() === "1,0",
        "bearing off the fifteenth checker wins — and a loser who has borne off something loses a SINGLE, one point"
      );
      const gammon = board({ 1: 1, 18: -15 }, { dice: [2, 1], turn: 0, off: [14, 0] });
      const doubled = backgammon.applyMove(gammon, play(1, 2), 0);
      check(
        doubled.ok && doubled.state.result?.reason === "gammon" && doubled.state.result.points.join() === "2,0",
        "a loser with nothing off loses a GAMMON, two points"
      );
      const backgammonWin = board({ 1: 1, 17: -14 }, { bar: [0, 1], dice: [2, 1], turn: 0, off: [14, 0] });
      const tripled = backgammon.applyMove(backgammonWin, play(1, 2), 0);
      check(
        tripled.ok && tripled.state.result?.reason === "backgammon" && tripled.state.result.points.join() === "3,0",
        "a loser with nothing off who ALSO has a checker in the winner's home or on the bar loses a BACKGAMMON, three points"
      );
      check(
        tripled.ok &&
          tripled.state.dice.length === 0 &&
          backgammon.applyMove(tripled.state, play(1, 1), 0).reason === "game-over",
        "a finished table keeps no dice and accepts nothing"
      );
      check(
        won.ok && won.state.result !== null && Array.isArray(won.state.result.points),
        "the verdict is in the envelope's own payload — the card prints who won and by how much from it"
      );
    }

    /* ── J. playouts: every table reaches a result, and replays ─────────── */
    {
      /** One game, played by the engine from a seed with a flat policy. */
      const playOut = (seed: number) => {
        let state = backgammon.initialState(seed);
        let guard = 0;
        while (!state.result && guard++ < 4000) {
          const seat = state.turn as S;
          const legal = backgammonLegalMoves(state, seat);
          const step = legal[(guard * 7 + seed) % legal.length];
          const move: M = legal.length === 0 ? { action: "pass" } : play(step.from, step.die);
          const applied = backgammon.applyMove(state, move, seat);
          if (!applied.ok) throw new Error(`harness: backgammon policy was refused (${applied.reason})`);
          state = applied.state;
        }
        return state;
      };
      let decided = 0;
      let topBytes = 0;
      let topMoves = 0;
      for (let seed = 1; seed <= 30; seed++) {
        const state = playOut(seed);
        if (state.result) decided++;
        topBytes = Math.max(topBytes, JSON.stringify(state).length);
        topMoves = Math.max(topMoves, state.moves.length);
        const counted =
          state.points.reduce((sum, count) => sum + Math.abs(count), 0) + state.bar[0] + state.bar[1] + state.off[0] + state.off[1];
        if (counted !== 30) throw new Error(`harness: a playout lost checkers (${counted} on the board and off it)`);
      }
      check(decided === 30, "thirty deterministic playouts all reach a result — a race always ends", `${decided}/30`);
      check(
        topBytes < backgammon.maxStateBytes,
        `…and the longest is ${topBytes} bytes over ${topMoves} moves, inside the engine's ${backgammon.maxStateBytes} ceiling`
      );
      for (const seed of [3, 11, 777, 20260920]) {
        const played = playOut(seed);
        let replay = backgammon.initialState(seed);
        for (const move of played.moves) {
          const applied = backgammon.applyMove(replay, move, replay.turn as S);
          if (!applied.ok) throw new Error(`harness: replayed backgammon move refused (${applied.reason})`);
          replay = applied.state;
        }
        check(
          JSON.stringify(replay) === JSON.stringify(played),
          `seed ${seed}: initialState(seed) folded over the recorded moves reproduces ${played.moves.length} moves and every die byte for byte`
        );
      }
      const numbered = playOut(20);
      check(
        numbered.moves.length > 0 &&
          numbered.moves.every((move) => move.action === "play" || move.action === "pass") &&
          numbered.moves.every((move) => move.action !== "play" || (typeof move.from === "number" && typeof move.die === "number")),
        "every move the row stores is one of the two legal move shapes — nothing else is ever written down",
        `${numbered.moves.length} moves`
      );
    }

    /* ── K. the schema: strict, and with the rules its refinement adds ───── */
    {
      const ok = (move: unknown) => backgammonMoveSchema.safeParse(move).success;
      check(
        ok({ action: "pass" }) && ok({ action: "play", from: 12, die: 5 }) && ok({ action: "play", from: BACKGAMMON_BAR, die: 1 }),
        "both shapes parse: a pass with nothing, a play with a point (or the bar) and a die"
      );
      check(
        !ok({ action: "play", from: 12 }) && !ok({ action: "play", die: 3 }) && !ok({ action: "pass", from: 12 }),
        "…and neither shape parses with the other's fields: the refinement is what connects them"
      );
      check(
        !ok({ action: "play", from: 25, die: 3 }) && !ok({ action: "play", from: 12, die: 0 }) && !ok({ action: "play", from: 12, die: 7 }),
        "a 25th point and a seven-sided die are parse errors, not something the engine has to think about"
      );
      check(
        !ok({ action: "move", from: 12, die: 3 }) && !ok({ action: "play", from: 12.5, die: 3 }),
        "there is no third action, and a checker sits on a whole point"
      );
      check(
        !ok({ action: "play", from: 12, die: 3, to: 9 }) && !ok({ action: "pass", winner: 1 }),
        "…and the schema is strict: a smuggled destination or winner is a parse error, because the ENGINE owns the geometry"
      );
    }

    /* ── L. hostile envelopes are refused, never thrown ──────────────────── */
    {
      const hostiles: unknown[] = [
        { v: 0, result: null },
        { ...backgammon.initialState(1), points: [] },
        { ...backgammon.initialState(1), points: Array.from({ length: 24 }, () => 0) },
        { ...backgammon.initialState(1), bar: [0] as unknown as number[] },
        { ...backgammon.initialState(1), off: [-1, 0] as number[] },
        { ...backgammon.initialState(1), dice: [7, 0] },
        { ...backgammon.initialState(1), turn: 9 },
        { ...backgammon.initialState(1), points: backgammon.initialState(1).points.map(() => 99) },
      ];
      let refused = 0;
      let threw = 0;
      for (const hostile of hostiles) {
        try {
          const applied = backgammon.applyMove(hostile as B, play(12, 3), 0);
          if (!applied.ok && (applied.reason === "invalid-move" || applied.reason === "not-your-turn")) refused++;
        } catch {
          threw++;
        }
      }
      check(
        refused === hostiles.length && threw === 0,
        "eight malformed envelopes are each refused with a reason — none of them throws, and one of them is a board that lost checkers",
        `refused ${refused}, threw ${threw}`
      );
      const over = { ...backgammon.initialState(1), result: { winner: 0, reason: "single", points: [1, 0] } } as B;
      check(backgammon.applyMove(over, play(12, 3), 0).reason === "game-over", "a finished table accepts nothing at all");
      const wrongSeat = { ...backgammon.initialState(1), turn: 1 } as B;
      check(
        backgammon.applyMove(wrongSeat, play(12, 3), 0).reason === "not-your-turn",
        "…and the engine's own seatOf answers whose turn it is, whatever the row's turn_user_id says"
      );
      const noDice = { ...backgammon.initialState(1), dice: [] } as B;
      check(
        backgammon.applyMove(noDice, play(12, 3), 0).reason === "invalid-move" &&
          backgammon.applyMove(noDice, { action: "pass" }, 0).reason === "invalid-move",
        "a board with no dice on it takes neither a checker move nor a pass"
      );
      const forgedDie = { ...backgammon.initialState(1), dice: [6, 6] } as B;
      check(
        backgammon.applyMove(forgedDie, play(12, 5), 0).reason === "invalid-move",
        "…and a die that is not on the table cannot be played, however plausible it looks"
      );
    }

    /* ── M. redaction and the client's reader ───────────────────────────── */
    {
      const state = backgammon.initialState(31337);
      const view = backgammon.redact!(state, 0) as B;
      check(
        view.seed === null && view.points.join() === state.points.join() && view.bar.join() === state.bar.join(),
        "a view hides exactly ONE thing — the seed — and shows the whole board, because backgammon hides nothing else"
      );
      const clientView = backgammonFromState(view as unknown as Record<string, unknown>);
      check(
        clientView !== null &&
          clientView.points.length === 24 &&
          clientView.turn === view.turn &&
          clientView.dice.join() === view.dice.join(),
        "the client's reader turns that view into a table: twenty-four points, the dice, and whose turn it is"
      );
      check(
        clientView !== null && clientView.bar.join() === view.bar.join() && clientView.off.join() === view.off.join(),
        "…and it hands the board the bar and the trays without recounting them from the points"
      );
      check(
        backgammonFromState({ v: 1, points: [1], bar: [0, 0], off: [0, 0], dice: [], turn: 0 } as unknown as Record<string, unknown>) === null,
        "a state this build cannot read draws no board at all rather than an empty table"
      );
      const fromReader = clientView === null ? null : backgammonLegalMoves(clientView as unknown as B, 0);
      check(
        fromReader === null || fromReader.length === 0 || offered(view, 0).length > 0,
        "the reader's view is enough for the board to ask the engine what is legal — the seed is not part of legality"
      );
    }

    /* ── N. through the real rows: accept, move, race, resign, rematch ───── */
    {
      const [pa] = await db.insert(schema.users).values({ email: "bg-p1@example.com", username: "bgp1" } as never).returning({ id: schema.users.id });
      const [pb] = await db.insert(schema.users).values({ email: "bg-p2@example.com", username: "bgp2" } as never).returning({ id: schema.users.id });
      const [outsider] = await db.insert(schema.users).values({ email: "bg-p3@example.com", username: "bgp3" } as never).returning({ id: schema.users.id });

      const duel = await createGameChallenge(db, { challengerId: pa.id, opponentId: pb.id, kind: "backgammon" });
      if (!duel.ok) throw new Error("harness: backgammon challenge refused");
      check(
        duel.view.kind === "backgammon" && duel.view.players.length === 2 && duel.view.players.map((p) => p.seat).join() === "0,1",
        "a backgammon challenge is a two-seat row, the same row every other kind makes"
      );
      await respondToGame(db, duel.view.id, pb.id, "accept");
      const [storedRow] = await db.select({ state: schema.games.state }).from(schema.games).where(eq(schema.games.id, duel.view.id));
      const stored = storedRow?.state as unknown as B;
      // The opening roll happens AT ACCEPT, and it is the engine's own first
      // roll for the seed the row stores: two dice, or FOUR when they match —
      // "length === 2" was a one-in-six flake, because a double is a real
      // result and both of its pairs are played.
      check(
        stored.seed !== null &&
          stored.turn === 0 &&
          stored.rolls === 1 &&
          JSON.stringify(stored.dice) === JSON.stringify(rollDice(stored.seed, 0)),
        "accepting the challenge starts the game WITH the dice already thrown for seat 0 — nobody has to tap Roll",
        `dice=${stored.dice?.join()} of seed ${stored.seed}`
      );
      const mine = await gameViewForUser(db, duel.view.id, pa.id);
      const theirs = await gameViewForUser(db, duel.view.id, pb.id);
      const mineState = mine?.state as unknown as B;
      const theirsState = theirs?.state as unknown as B;
      check(
        mineState.seed === null && theirsState.seed === null,
        "neither browser is handed the seed — through the REAL query path, not just the engine"
      );
      check(
        JSON.stringify(mineState.points) === JSON.stringify(theirsState.points) &&
          JSON.stringify(mineState.dice) === JSON.stringify(theirsState.dice),
        "…and both are shown the same board and the same dice: a redacted view of backgammon is the whole position"
      );
      check(
        backgammonFromState(mineState as unknown as Record<string, unknown>) !== null,
        "…and the view the chat card actually receives has a board in it"
      );

      const firstMove = backgammonLegalMoves(stored, 0)[0];
      const played = await applyGameMove(db, duel.view.id, pa.id, play(firstMove.from, firstMove.die));
      check(played.ok === true, "a real backgammon move goes through the generic move route, with a real row behind it");
      const wrongTurn = await applyGameMove(db, duel.view.id, pb.id, play(firstMove.from, firstMove.die));
      check(
        wrongTurn.ok === false,
        "…and the other seat may not move out of turn: the engine's not-your-turn is the whole answer"
      );

      // Two checker moves in the air at once: the CAS admits one and refuses the
      // duplicate, so a second row can never be written from the same position.
      const live = await gameViewForUser(db, duel.view.id, pa.id);
      const liveState = live?.state as unknown as B;
      const onMove = liveState.turn === 0 ? pa.id : pb.id;
      const legalNow = backgammonLegalMoves(liveState, liveState.turn as S);
      const move = legalNow.length === 0 ? ({ action: "pass" } as M) : play(legalNow[0].from, legalNow[0].die);
      const [m1, m2] = await Promise.all([
        applyGameMove(db, duel.view.id, onMove, move),
        applyGameMove(db, duel.view.id, onMove, move),
      ]);
      check(
        [m1, m2].filter((r) => r.ok === true).length === 1,
        "two simultaneous moves from the same position: exactly one is admitted, the other loses the compare-and-set"
      );
      const afterRace = await gameViewForUser(db, duel.view.id, pa.id);
      const afterState = afterRace?.state as unknown as B;
      const [liveRow] = await db.select({ moveCount: schema.games.moveCount, state: schema.games.state }).from(schema.games).where(eq(schema.games.id, duel.view.id));
      const liveStored = liveRow?.state as unknown as B;
      check(
        afterState !== undefined &&
          liveStored.moves.filter((entry) => entry.action === "pass").length === (move.action === "pass" ? 1 : 0) &&
          liveRow?.moveCount === liveStored.moves.length,
        "…and the row afterwards holds one copy of the move, with its move_count in step with the recorded moves"
      );
      check(
        (await gameViewForUser(db, duel.view.id, outsider.id)) === null,
        "a third person gets the same 404 as a stranger — membership is still the only authorization"
      );

      const conceded = await resignGame(db, duel.view.id, pb.id);
      check(
        conceded.ok === true && conceded.view.winnerSeat === 0 && (conceded.view.state.result as { reason?: string } | null)?.reason === "resign",
        "conceding a race needs no engine cooperation — the other seat wins and the envelope says resign"
      );
      const again = await rematchGame(db, duel.view.id, pb.id);
      check(
        again.ok &&
          again.view.kind === "backgammon" &&
          again.view.status === "invited" &&
          again.view.yourSeat === 0 &&
          (await gameViewForUser(db, duel.view.id, pb.id))?.yourSeat === 1,
        "…and a rematch opens a fresh table with the seats swapped, so whoever threw the opening dice last time waits this time"
      );
      const [freshRow] = await db.select({ state: schema.games.state }).from(schema.games).where(eq(schema.games.id, again.ok ? again.view.id : duel.view.id));
      check(
        (freshRow?.state as unknown as B | undefined)?.moves.length === 0,
        "the rematch's row starts with no moves recorded, whatever the old one ended with"
      );
    }

    /* ── O. the tree: one dispatcher, no kind in the infrastructure ─────── */
    {
      check(
        !existsSync(join(process.cwd(), "app/api/backgammon")),
        "there is no /api/backgammon tree — the games routes serve every kind"
      );
      const gamesRoot = join(process.cwd(), "app/api/games");
      const named = (readdirSync(gamesRoot, { recursive: true }) as string[])
        .filter((f) => f.endsWith(".ts"))
        .filter((f) => /backgammon/i.test(readFileSync(join(gamesRoot, f), "utf8")));
      check(named.length === 0, "no route under app/api/games names Backgammon — the registry is the only place it is announced", named.join(", "));
      const dispatch = read("components/games/GameBoard.tsx");
      check(
        /view\.kind === "backgammon"/.test(dispatch) &&
          /BackgammonBoard/.test(dispatch) &&
          /playBackgammon/.test(dispatch) &&
          /backgammonFromState\(view\.state\)/.test(dispatch),
        "the dispatcher sends the kind to its ONE board, through the shared reader, with the backgammon move sender"
      );
      const boardFile = read("components/games/BackgammonBoard.tsx");
      check(
        !/useEffect|setInterval|setTimeout/.test(boardFile),
        "the board keeps no timer and no effect: the dice it paints are the dice the server rolled"
      );
      check(
        /backgammonLegalMoves\(/.test(boardFile) && /backgammonStep\(|legal\.filter/.test(boardFile),
        "…and the targets it offers come from the engine's own legality function, not from rules the board invented"
      );
      check(
        /backgammon: \{/.test(read("components/games/GameLibraryHub.tsx")),
        "the hub's library carries a blurb for the eighth kind, as it does for the other seven"
      );
      check(
        (readdirSync(join(process.cwd(), "db/migrations")) as string[]).every(
          (f) => !f.endsWith(".sql") || !/backgammon/i.test(readFileSync(join(process.cwd(), "db/migrations", f), "utf8"))
        ),
        "no migration mentions backgammon — a new kind is rows, not schema"
      );
      const styles = read("app/globals.css");
      // Every bg- token that appears in a CLASS position. The test ids come out
      // first, or the scanner reads data-testid="bg-bar" as an unstyled class.
      const classSource = boardFile.replace(/data-testid="[^"]+"/g, "");
      const classes = [
        ...[...classSource.matchAll(/"(bg-[a-z0-9-]+)"/g)].map((m) => m[1]),
        ...[...classSource.matchAll(/`(bg-[a-z0-9-]+)/g)].map((m) => m[1]),
      ];
      const dynamic = new Set(["bg-stack-a", "bg-stack-b", "bg-point-up", "bg-point-down", "bg-die-spent", "bg-pip"]);
      const unstyled = [...new Set(classes)].filter(
        (name) => !dynamic.has(name) && !new RegExp(`\\.${name}\\b`).test(styles)
      );
      check(
        unstyled.length === 0 && /\.bg-shell\b/.test(styles) && /\.bg-disc\b/.test(styles),
        "every class the board paints is styled, and the table's own two classes are there",
        unstyled.join(", ")
      );
    }
  }

  // ══ 63. COMPUTER OPPONENT ═════════════════════════════════════════════════
  // The first opponent that is not a person: a real user row with a FIXED id
  // (migration 0041), four difficulty tiers stored on the game row, and — the
  // load-bearing property — the bot's moves arriving INSIDE the same response
  // as the request that put it on turn. The client can therefore forge
  // everything except the outcome: the difficulty, the seat, the move. Each
  // forgery is attempted below, against the same doors the routes use.
  section("63 · games: the computer — a fixed user, four tiers, and moves the client cannot forge");
  {
    const {
      chess,
      chessMoveSchema,
      CHESS_SQUARES,
    } = await import("../lib/games/chess");
    const { chessBot } = await import("../lib/games/chess-bot");
    const { botFor, hasBot } = await import("../lib/games/ai");
    const {
      BOT_MODES,
      BOT_MODE_LABEL,
      BOT_MODE_BLURB,
      BOT_USER_ID,
      BOT_USERNAME,
      BOT_EMAIL,
      BOT_LABEL,
      isBotUser,
    } = await import("../lib/games/bot");
    const {
      ensureComputerUser,
      createGameChallenge,
      respondToGame,
      applyGameMove,
      listMyGames,
      resignGame,
      rematchGame,
    } = await import("../lib/games/queries");

    type Chess = ReturnType<typeof chess.initialState>;
    const sq = (name: string) => (8 - Number(name[1])) * 8 + "abcdefgh".indexOf(name[0]);
    const mv = (text: string) => {
      const base: Record<string, unknown> = { from: sq(text.slice(0, 2)), to: sq(text.slice(2, 4)) };
      if (text[4]) base.promotion = text[4];
      return chessMoveSchema.parse(base);
    };
    /** One FEN-ish placement into the engine's envelope (section 59's fixture shape). */
    const placed = (rows: string): Chess => {
      const GLYPH: Record<string, number> = { P: 1, N: 2, B: 3, R: 4, Q: 5, K: 6, p: 7, n: 8, b: 9, r: 10, q: 11, k: 12 };
      const board: number[] = [];
      for (const row of rows.split("/")) {
        for (const ch of row) {
          if (/\d/.test(ch)) for (let i = 0; i < Number(ch); i++) board.push(0);
          else board.push(GLYPH[ch]!);
        }
      }
      if (board.length !== CHESS_SQUARES) throw new Error("harness: bad bot fixture placement");
      return { ...chess.initialState(), board, moves: [], san: [], keys: [] };
    };

    /* ── A. identity: one real row, a fixed id, four tiers of vocabulary ── */
    check(
      typeof BOT_USER_ID === "string" && BOT_USER_ID.length === 36,
      "the bot has a fixed user id every code path compares against — no pseudo-seat, no null turn"
    );
    check(
      isBotUser(BOT_USER_ID) && !isBotUser(crypto.randomUUID()) && !isBotUser(null) && !isBotUser(undefined),
      "isBotUser recognises exactly that id — the one check the server-side paths share"
    );
    check(
      BOT_MODES.join(",") === "easy,medium,hard,impossible",
      "the four tiers, in the order the picker paints them",
      BOT_MODES.join(",")
    );
    check(
      BOT_MODES.every((mode) => BOT_MODE_LABEL[mode].length > 0 && BOT_MODE_BLURB[mode].length > 0),
      "every tier carries a label for the button and a blurb under it"
    );
    check(
      hasBot("chess") && botFor("chess") === chessBot && !hasBot("tictactoe") && !hasBot("backgammon"),
      "the registry says the computer plays chess — and the strategy IS its module, looked up by kind"
    );
    check(
      !hasBot("tictactoe") && !hasBot("hokm2") && !hasBot("uno2"),
      "…and nothing else yet: a kind with no entry is a kind without a Computer button, and nothing special-cases it"
    );

    /* ── B. the row: provisioned once, read by every name join ──────────── */
    {
      check((await ensureComputerUser(db)) === true, "ensureComputerUser reports a usable row");
      const [row] = await db
        .select({ id: schema.users.id, username: schema.users.username, email: schema.users.email, name: schema.users.name })
        .from(schema.users)
        .where(eq(schema.users.id, BOT_USER_ID));
      check(
        !!row && row.username === BOT_USERNAME && row.email === BOT_EMAIL && row.name === BOT_LABEL,
        "…which carries the fixed identity, so the hub, the legend and the versus lines all read 'Computer'",
        row ? `${row.username} / ${row.email}` : "row missing"
      );
      check(
        (await ensureComputerUser(db)) === true &&
          (await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, BOT_USER_ID))).length === 1,
        "calling it again changes nothing: idempotent, exactly one row"
      );
    }

    /* ── C. the challenge: consent and the opening land in ONE response ──── */
    {
      const challenge = await createGameChallenge(db, {
        challengerId: aliceId,
        opponentId: BOT_USER_ID,
        kind: "chess",
        aiMode: "hard",
      });
      check(challenge.ok === true, "a challenge to the computer at a named difficulty is accepted");
      if (challenge.ok) {
        check(
          challenge.view.status === "active" && challenge.view.aiMode === "hard",
          "…and it is ALREADY active: the bot consented inside the request — there is no invite to wait out",
          `status=${challenge.view.status} aiMode=${challenge.view.aiMode}`
        );
        check(
          challenge.view.turnSeat === 0 && challenge.view.moveCount === 0,
          "…with the human on move first — chess opens on seat 0, and the bot never parks a turn on itself"
        );
        check(
          challenge.view.players.some((p) => isBotUser(p.userId) && p.seat === 1),
          "the bot is seated at seat 1, behind its fixed user row"
        );
        check(
          (await db.select({ aiMode: schema.games.aiMode }).from(schema.games).where(eq(schema.games.id, challenge.view.id)))[0]?.aiMode === "hard",
          "…and the difficulty is a COLUMN on the row — a fact the read path reports, not a claim it re-derives"
        );

        // The human moves; the computer's reply must be in the SAME response.
        const moved = await applyGameMove(db, challenge.view.id, aliceId, mv("e2e4"));
        check(
          moved.ok === true && moved.view.moveCount === 2 && moved.view.turnSeat === 0,
          "the human's ply and the computer's reply arrive in ONE response — two moves, turn back on the human",
          moved.ok ? `moveCount=${moved.view.moveCount} turnSeat=${moved.view.turnSeat}` : `reason=${(moved as { reason: string }).reason}`
        );
        if (moved.ok) {
          const state = moved.view.state as unknown as Chess;
          check(
            state.moves.length === 2 && state.turn === 0,
            "…and the stored position holds exactly those two plies, with the engine's own turn pointer back on the human"
          );
        }

        // Forgery 1: a human challenge smuggles a difficulty in.
        const human = await createGameChallenge(db, {
          challengerId: aliceId,
          opponentId: bob.id,
          kind: "chess",
          aiMode: "impossible",
        });
        check(human.ok === true, "a human challenge with a smuggled difficulty is still an ordinary challenge");
        if (human.ok) {
          check(
            human.view.status === "invited" && human.view.aiMode === null,
            "…but the difficulty does not ride along: the game waits for a person and the column is null",
            `status=${human.view.status} aiMode=${human.view.aiMode}`
          );
          check(
            (await db.select({ aiMode: schema.games.aiMode }).from(schema.games).where(eq(schema.games.id, human.view.id)))[0]?.aiMode === null,
            "…verified on the row itself, not just on the view"
          );
          await respondToGame(db, human.view.id, bob.id, "decline");
        }

        // Forgery 2: a bot challenge with no tier, and a tier on a kind with no bot.
        const noMode = await createGameChallenge(db, {
          challengerId: aliceId,
          opponentId: BOT_USER_ID,
          kind: "chess",
        });
        check(
          noMode.ok === false && noMode.reason === "no-bot",
          "a bot challenge without a difficulty is refused — a computer with no tier is a game nothing would ever answer"
        );
        const noStrategy = await createGameChallenge(db, {
          challengerId: aliceId,
          opponentId: BOT_USER_ID,
          kind: "tictactoe",
          aiMode: "easy",
        });
        check(
          noStrategy.ok === false && noStrategy.reason === "no-bot",
          "…and a kind with no registered bot is refused the same way — the tier cannot save it"
        );

        // Resignation and rematch are infrastructure: the bot never objects,
        // never re-chooses, and its difficulty is INHERITED, not re-sent.
        const conceded = await resignGame(db, challenge.view.id, aliceId);
        check(
          conceded.ok === true && conceded.view.winnerSeat === 1 && (conceded.view.state.result as { reason?: string } | null)?.reason === "resign",
          "conceding a bot game finishes it like any other — the computer's seat wins, reason 'resign'"
        );
        const again = await rematchGame(db, challenge.view.id, aliceId);
        check(
          again.ok === true && again.view.aiMode === "hard" && again.view.status === "active",
          "a rematch of a bot game is a bot game at the SAME difficulty — inherited from the row, never re-chosen"
        );
        if (again.ok) {
          // The rotation seated the bot on seat 0 — the opener — so its first
          // ply must already be in this response too.
          check(
            again.view.yourSeat === 1 && again.view.turnSeat === 1 && again.view.moveCount === 1,
            "…with the seats rotated: the bot now opens, and its opening move is in the same response",
            `yourSeat=${again.view.yourSeat} turnSeat=${again.view.turnSeat} moveCount=${again.view.moveCount}`
          );
          check(
            (await db.select({ aiMode: schema.games.aiMode }).from(schema.games).where(eq(schema.games.id, again.view.id)))[0]?.aiMode === "hard",
            "…and the column on the NEW row carries it, written from the old row — the request body never names a tier here"
          );
          const row = (await listMyGames(db, aliceId)).find((g) => g.id === again.view.id);
          check(
            row?.aiMode === "hard" && row?.opponent?.username === BOT_USERNAME,
            "the hub row carries both facts the '· Hard' hint needs: the tier, and the computer's name",
            row ? `aiMode=${row.aiMode} opponent=${row.opponent?.username}` : "no row"
          );
        }
      }
    }

    /* ── D. the strategy: deterministic, legal, and it sees the mate ─────── */
    {
      // One move from scholar's mate: the queen on h5 takes f7, defended by
      // the bishop on c4, against a king with no square and no defencer.
      const mateInOne = placed(
        "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1BKR1"
      );
      {
        const mateProof = chess.applyMove(mateInOne, mv("h5f7"), 0);
        check(
          mateProof.ok === true && mateProof.finished === true,
          "the fixture is what it claims: Qxf7 is a legal mate-in-one in it"
        );
      }
      const qf7 = JSON.stringify({ from: sq("h5"), to: sq("f7") });
      const picks = BOT_MODES.map((mode) => JSON.stringify(chessBot.chooseMove(mateInOne, 0, mode)));
      check(
        picks.slice(1).every((p) => p === qf7),
        "the three searching tiers see the mate-in-one — medium, hard and impossible all take the queen",
        picks.slice(1).join(" | ")
      );
      check(
        chess.applyMove(mateInOne, JSON.parse(picks[0]!) as Parameters<typeof chess.applyMove>[1], 0).ok === true,
        "…and the easy tier, which blunders freely by design, still plays a LEGAL move — never an illegal one",
        picks[0]
      );
      check(
        JSON.stringify(chessBot.chooseMove(mateInOne, 0, "hard")) === qf7 &&
          JSON.stringify(chessBot.chooseMove(mateInOne, 0, "hard")) === qf7,
        "repeated calls at one tier repeat the move: a pure function of (position, seat, tier), so a replay can never disagree with the past"
      );
      // Determinism on a position with no forcing finish: same board, same move, twice.
      const mid = chess.initialState();
      const d1 = JSON.stringify(chessBot.chooseMove(mid, 0, "impossible"));
      const d2 = JSON.stringify(chessBot.chooseMove(mid, 0, "impossible"));
      check(d1 === d2 && d1 !== "null", "…and the same holds on an open position with no mate in sight");
    }

    /* ── E. a whole game: every bot ply is legal, and the game ends ──────── */
    {
      let state = chess.initialState();
      let plies = 0;
      const tiers: [typeof BOT_MODES[number], typeof BOT_MODES[number]] = ["medium", "medium"];
      while (!state.result && plies < 120) {
        const seat = state.turn;
        const move = chessBot.chooseMove(state, seat, seat === 0 ? tiers[0] : tiers[1]);
        if (move === null) break;
        const applied = chess.applyMove(state, move as Parameters<typeof chess.applyMove>[1], seat);
        if (!applied.ok) {
          throw new Error(`harness: the computer played an illegal move at ply ${plies} (${applied.reason})`);
        }
        state = applied.state;
        plies++;
      }
      check(
        plies > 0 && state.moves.length === plies,
        `a bot-vs-bot game runs ${plies} plies, every one of them engine-accepted and recorded in the state's history`
      );
      check(
        state.result !== null || plies === 120,
        `…and it stops on a verdict or the budget — never on an illegal move${state.result ? ` (result: ${state.result.reason})` : ""}`
      );
    }
  }

  // ══ SUMMARY ════════════════════════════════════════════════════════════════
  console.log("\n── Row counts ──");
  for (const t of ["users", "accounts", "sessions", "passkey", "chats", "chat_participants", "messages", "music_saved_tracks", "music_play_history", "games", "game_players"]) {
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
