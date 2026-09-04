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
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "../db/schema";
import type { Db } from "../lib/db";
import {
  MAX_MESSAGES_PER_PAGE,
  createDirectChat,
  createMessage,
  findDirectChat,
  canEditMessage,
  deleteMessage,
  editMessage,
  getMessage,
  getMessageChatId,
  isParticipant,
  markChatRead,
  listMessageRevisions,
  setChatFlags,
  unreadCounts,
  listChatsForUser,
  listMessages,
  listMessagesSince,
  listReactions,
  listReactionsForMessages,
  searchUsers,
  toggleReaction,
  userExists,
} from "../lib/queries";
import {
  EDIT_WINDOW_MS,
  applyReactionToggle,
  canEdit,
  chatTitle,
  isDeleted,
  mergeMessages,
  previewText,
} from "../lib/chat-format";
import {
  MAX_MESSAGE_LENGTH,
  createChatSchema,
  listMessagesQuerySchema,
  chatFlagsSchema,
  editMessageSchema,
  listReactionsQuerySchema,
  searchUsersQuerySchema,
  sendMessageSchema,
  toggleReactionSchema,
} from "../lib/validation";
import { EMOJI_CATEGORIES, QUICK_REACTIONS, isSupportedEmoji, searchEmoji } from "../lib/emoji";
import { clamp, placeAnchored } from "../lib/popover";
import { readBody, readQuery } from "../lib/api";

const MIGRATION = new URL("../db/migrations/0000_youthful_sabra.sql", import.meta.url);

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
  const sql = readFileSync(MIGRATION, "utf8");
  for (const raw of sql.split("--> statement-breakpoint")) {
    const stmt = raw.trim();
    if (stmt) await client.exec(stmt);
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
  console.log("  ✓ schema applied (11 tables)");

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

  // ══ 6. REQUEST VALIDATION ══════════════════════════════════════════════════
  section("6. Request validation (400 instead of a Postgres uuid 500)");

  check(createChatSchema.safeParse({ userId: bob.id }).success, "createChatSchema accepts a valid uuid");
  check(
    !createChatSchema.safeParse({ userId: "abc" }).success,
    "createChatSchema rejects a non-uuid id (would otherwise be a 500)"
  );
  check(!createChatSchema.safeParse({}).success, "createChatSchema rejects a missing id");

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

  // ══ 8. REACTIONS ═══════════════════════════════════════════════════════════
  section("8. Reactions (toggle semantics + batched tallies)");

  check(
    (await getMessageChatId(db, m1.id)) === chatAB,
    "getMessageChatId resolves the owning chat (the authorization hook)"
  );
  check(
    (await getMessageChatId(db, crypto.randomUUID())) === null,
    "getMessageChatId returns null for an unknown message (404, not a crash)"
  );

  const r1 = await toggleReaction(db, m1.id, aliceId, "👍");
  check(
    r1.length === 1 && r1[0].emoji === "👍" && r1[0].count === 1 && r1[0].mine,
    "reacting adds the emoji and marks it as mine",
    JSON.stringify(r1)
  );

  const r2 = await toggleReaction(db, m1.id, bob.id, "👍");
  check(
    r2.length === 1 && r2[0].count === 2,
    "a second person on the same emoji increments the count",
    `count=${r2[0]?.count}`
  );
  check(r2[0].mine, "…and it is 'mine' from bob's point of view");

  const asAlice = await listReactions(db, m1.id, aliceId);
  check(asAlice[0].count === 2 && asAlice[0].mine, "alice still sees it as hers");
  const asCarol = await listReactions(db, m1.id, carol.id);
  check(
    asCarol[0].count === 2 && !asCarol[0].mine,
    "a third party sees the count but mine=false"
  );

  const r3 = await toggleReaction(db, m1.id, aliceId, "👍");
  check(
    r3.length === 1 && r3[0].count === 1 && !r3[0].mine,
    "reacting again removes my reaction (toggle) and decrements",
    JSON.stringify(r3)
  );

  const r4 = await toggleReaction(db, m1.id, bob.id, "👍");
  check(r4.length === 0, "removing the last reaction drops the emoji entirely");

  await toggleReaction(db, m1.id, aliceId, "❤️");
  await toggleReaction(db, m1.id, bob.id, "❤️");
  await toggleReaction(db, m1.id, carol.id, "❤️");
  await toggleReaction(db, m1.id, aliceId, "😂");
  const ranked = await listReactions(db, m1.id, aliceId);
  check(
    ranked.map((r) => `${r.emoji}:${r.count}`).join(",") === "❤️:3,😂:1",
    "tallies come back most-popular-first",
    ranked.map((r) => `${r.emoji}:${r.count}`).join(",")
  );

  await toggleReaction(db, m2.id, bob.id, "🔥");
  counter.reset();
  const batch = await listReactionsForMessages(db, [m1.id, m2.id, m3.id], aliceId);
  check(
    counter.count === 1,
    "a whole thread's reactions cost exactly 1 query (no N+1 per bubble)",
    `queries=${counter.count}`
  );
  check(
    batch[m1.id]?.length === 2 && batch[m2.id]?.length === 1 && !batch[m3.id],
    "batched tallies are grouped by message id, unreacted messages omitted"
  );
  check(
    (await listReactionsForMessages(db, [], aliceId)) &&
      Object.keys(await listReactionsForMessages(db, [], aliceId)).length === 0,
    "an empty id list short-circuits to {} without querying"
  );

  // The client mirrors the server rule optimistically; if they disagree, chips
  // visibly flicker when the response lands. Assert they agree exactly.
  const optimistic = applyReactionToggle(
    [
      { emoji: "❤️", count: 3, mine: true },
      { emoji: "😂", count: 1, mine: true },
    ],
    "❤️"
  );
  check(
    optimistic.find((r) => r.emoji === "❤️")?.count === 2 &&
      optimistic.find((r) => r.emoji === "❤️")?.mine === false,
    "applyReactionToggle mirrors the server's remove path"
  );
  check(
    applyReactionToggle([], "🔥")[0]?.count === 1,
    "applyReactionToggle mirrors the server's first-reaction path"
  );
  check(
    applyReactionToggle([{ emoji: "🔥", count: 1, mine: true }], "🔥").length === 0,
    "applyReactionToggle drops a chip when I was the only reactor"
  );
  check(
    applyReactionToggle([{ emoji: "🔥", count: 2, mine: false }], "🔥")[0].count === 3,
    "applyReactionToggle joins someone else's reaction"
  );

  // ══ 9. EMOJI CATALOGUE ═════════════════════════════════════════════════════
  section("9. Emoji catalogue (renders on every device)");

  const allEmoji = EMOJI_CATEGORIES.flatMap((c) => c.emojis.map((x) => x.char));
  check(EMOJI_CATEGORIES.length >= 8, `emoji are grouped into categories`, `n=${EMOJI_CATEGORIES.length}`);
  check(
    EMOJI_CATEGORIES.every((c) => c.emojis.length > 0 && !!c.label && !!c.icon),
    "every category has a label, a tab icon and at least one emoji"
  );
  check(
    new Set(allEmoji).size === allEmoji.length,
    "no emoji is listed twice across categories",
    `unique=${new Set(allEmoji).size}/${allEmoji.length}`
  );
  check(
    EMOJI_CATEGORIES.every((c) => c.emojis.every((x) => x.keywords.trim().length > 0)),
    "every emoji carries search keywords"
  );

  // ZWJ sequences fall apart into their components on platforms that lack the
  // composed glyph, so a single "emoji" silently becomes several.
  check(
    !allEmoji.some((ch) => ch.includes("\u200d")),
    "no ZWJ sequences (they break into pieces on older devices)",
    allEmoji.filter((ch) => ch.includes("\u200d")).join(" ") || "none"
  );
  // Regional indicator pairs (flags) render as two letters where unsupported.
  check(
    !allEmoji.some((ch) => /[\u{1F1E6}-\u{1F1FF}]/u.test(ch)),
    "no flag emoji (they degrade to letter pairs)"
  );
  // Anything above U+1FA00 is Unicode 12+ and shows as tofu on many devices.
  check(
    !allEmoji.some((ch) => [...ch].some((c) => (c.codePointAt(0) ?? 0) >= 0x1fa00)),
    "no post-Unicode-11 glyphs (they render as empty boxes on older fonts)",
    allEmoji.filter((ch) => [...ch].some((c) => (c.codePointAt(0) ?? 0) >= 0x1fa00)).join(" ") ||
      "none"
  );

  check(
    QUICK_REACTIONS.every((ch) => isSupportedEmoji(ch)),
    "every quick reaction is in the catalogue (so the API accepts it)"
  );
  check(QUICK_REACTIONS.length === new Set(QUICK_REACTIONS).size, "quick reactions are unique");

  check(searchEmoji("fire")[0]?.char === "🔥", "search ranks an exact keyword first");
  check(
    searchEmoji("heart").some((x) => x.char === "❤️"),
    "search finds hearts by keyword"
  );
  check(searchEmoji("").length === 0, "an empty search returns nothing");
  check(searchEmoji("zzzzzz").length === 0, "an unmatched search returns nothing");
  check(searchEmoji("smile", 5).length <= 5, "search honours its limit");

  // ══ 10. REACTION VALIDATION ════════════════════════════════════════════════
  section("10. Reaction request validation");

  check(
    toggleReactionSchema.safeParse({ messageId: m1.id, emoji: "👍" }).success,
    "toggleReactionSchema accepts a catalogued emoji"
  );
  check(
    !toggleReactionSchema.safeParse({ messageId: m1.id, emoji: "not an emoji" }).success,
    "toggleReactionSchema rejects arbitrary text (no storing strings as reactions)"
  );
  check(
    !toggleReactionSchema.safeParse({ messageId: "nope", emoji: "👍" }).success,
    "toggleReactionSchema rejects a non-uuid messageId"
  );
  check(
    !toggleReactionSchema.safeParse({ messageId: m1.id, emoji: "🫩" }).success,
    "toggleReactionSchema rejects an emoji outside the curated set"
  );

  const idsQuery = listReactionsQuerySchema.safeParse({ messageIds: `${m1.id},${m2.id}` });
  check(
    idsQuery.success && idsQuery.data.messageIds.length === 2,
    "listReactionsQuerySchema splits a comma-separated id list"
  );
  check(
    !listReactionsQuerySchema.safeParse({ messageIds: `${m1.id},garbage` }).success,
    "listReactionsQuerySchema rejects a batch containing a bad id"
  );
  check(
    !listReactionsQuerySchema.safeParse({ messageIds: "" }).success,
    "listReactionsQuerySchema rejects an empty batch"
  );
  check(
    !listReactionsQuerySchema.safeParse({
      messageIds: Array.from({ length: MAX_MESSAGES_PER_PAGE + 1 }, () => crypto.randomUUID()).join(","),
    }).success,
    "listReactionsQuerySchema caps the batch size"
  );

  // ══ 11. POPOVER GEOMETRY ═══════════════════════════════════════════════════
  // "The bar goes outside of the box" was a geometry bug. These are the rules
  // that keep an anchored panel on screen at every size, so a regression fails
  // here instead of only on a phone.
  section("11. Popover placement (keeps floating panels on screen)");

  const viewport = { width: 390, height: 780 }; // a typical phone
  const bar = { width: 320, height: 48 };

  const nearRight = placeAnchored({
    anchor: { top: 400, left: 300, width: 80, height: 40 },
    content: bar,
    viewport,
  });
  check(
    nearRight.left >= 8 && nearRight.left + bar.width <= viewport.width - 8,
    "a bubble at the right edge does not push the bar off screen",
    `left=${nearRight.left}`
  );

  const nearLeft = placeAnchored({
    anchor: { top: 400, left: 4, width: 80, height: 40 },
    content: bar,
    viewport,
  });
  check(nearLeft.left >= 8, "a bubble at the left edge is clamped too", `left=${nearLeft.left}`);

  const atTop = placeAnchored({
    anchor: { top: 12, left: 100, width: 120, height: 40 },
    content: bar,
    viewport,
    prefer: "top",
  });
  check(
    atTop.placement === "bottom" && atTop.top >= 10,
    "with no room above, the bar flips below the message",
    `placement=${atTop.placement} top=${atTop.top}`
  );

  const atBottom = placeAnchored({
    anchor: { top: 740, left: 100, width: 120, height: 40 },
    content: bar,
    viewport,
    prefer: "bottom",
  });
  check(
    atBottom.placement === "top",
    "with no room below, it flips above",
    `placement=${atBottom.placement}`
  );

  const tall = placeAnchored({
    anchor: { top: 300, left: 100, width: 120, height: 40 },
    content: { width: 340, height: 900 },
    viewport,
  });
  check(
    tall.top >= 8 && tall.left >= 8,
    "a panel taller than the viewport is pinned to the margin, never negative",
    `top=${tall.top}`
  );

  const arrow = placeAnchored({
    anchor: { top: 400, left: 340, width: 40, height: 40 },
    content: bar,
    viewport,
  });
  check(
    arrow.arrowLeft >= 14 && arrow.arrowLeft <= bar.width - 14,
    "the arrow stays inside the panel after it slides sideways",
    `arrowLeft=${arrow.arrowLeft}`
  );

  const wide = placeAnchored({
    anchor: { top: 400, left: 10, width: 40, height: 40 },
    content: { width: 500, height: 48 }, // wider than the phone
    viewport,
  });
  check(wide.left === 8, "a panel wider than the screen sits at the margin", `left=${wide.left}`);

  check(clamp(5, 0, 10) === 5 && clamp(-3, 0, 10) === 0 && clamp(99, 0, 10) === 10, "clamp works");
  check(clamp(5, 10, 0) === 10, "clamp tolerates an inverted range");

  // ══ 12. CHAT LIST PREVIEWS ═════════════════════════════════════════════════
  section("12. Chat list previews");

  const withPreview = await listChatsForUser(db, aliceId);
  const abRow = withPreview.find((c) => c.id === chatAB);
  check(!!abRow?.lastMessage, "each chat carries its newest message for the list preview");
  check(
    abRow?.lastMessage?.content === "legacy",
    "the preview is the newest message, not the oldest",
    String(abRow?.lastMessage?.content)
  );

  counter.reset();
  await listChatsForUser(db, bob.id); // 26 chats
  const manyChats = counter.count;
  counter.reset();
  await listChatsForUser(db, aliceId); // far fewer
  const fewChats = counter.count;
  check(
    manyChats === fewChats && manyChats <= 4,
    "chat list query count is constant in the number of chats (no N+1)",
    `26 chats=${manyChats}, few chats=${fewChats}`
  );

  check(
    previewText({ lastMessage: { content: "hi", senderId: aliceId, createdAt: "" }, peer: null, type: "direct" }, aliceId) ===
      "You: hi",
    "my own messages are prefixed with 'You:'"
  );
  check(
    previewText({ lastMessage: { content: "hi", senderId: bob.id, createdAt: "" }, peer: null, type: "direct" }, aliceId) ===
      "hi",
    "a received message is shown as-is"
  );
  check(
    previewText({ lastMessage: { content: "a\nb\nc", senderId: bob.id, createdAt: "" }, peer: null, type: "direct" }, aliceId) ===
      "a b c",
    "newlines are collapsed so a row cannot grow taller"
  );
  check(
    previewText({ lastMessage: null, peer: null, type: "direct" }, aliceId) === "No messages yet",
    "an empty chat falls back to a placeholder"
  );

  // ══ 13. REPLIES ════════════════════════════════════════════════════════════
  section("13. Replies (quoted messages)");

  const parent = await createMessage(db, chatAB, bob.id, "what time works?");
  const reply = await createMessage(db, chatAB, aliceId, "3pm suits me", parent.id);
  check(reply.replyTo?.id === parent.id, "a reply resolves the message it quotes");
  check(
    reply.replyTo?.content === "what time works?",
    "the quote carries the parent's text",
    String(reply.replyTo?.content)
  );
  check(reply.replyTo?.senderName === "Bobby", "the quote names the original sender");
  check(parent.replyTo === null, "a normal message has no quote");

  const threadWithReply = await listMessages(db, chatAB, MAX_MESSAGES_PER_PAGE);
  check(
    threadWithReply.find((m) => m.id === reply.id)?.replyTo?.id === parent.id,
    "replies survive a thread reload"
  );

  counter.reset();
  await listMessages(db, chatAB, MAX_MESSAGES_PER_PAGE);
  check(
    counter.count === 2,
    "a page of messages + all their quotes costs 2 queries (no per-reply lookup)",
    `queries=${counter.count}`
  );

  // A replyToId from another conversation must not be honoured, or a reply
  // could quote text from a chat the sender cannot read.
  const foreign = await createMessage(db, chatAC, aliceId, "different chat");
  const crossChat = await createMessage(db, chatAB, aliceId, "sneaky", foreign.id);
  check(
    crossChat.replyTo === null,
    "a replyToId pointing at another chat is ignored, not quoted"
  );
  const bogus = await createMessage(db, chatAB, aliceId, "bogus parent", crypto.randomUUID());
  check(bogus.replyTo === null, "an unknown replyToId is ignored rather than erroring");

  // ══ 14. EDIT & DELETE ══════════════════════════════════════════════════════
  section("14. Editing and deleting messages");

  const editable = await createMessage(db, chatAB, aliceId, "teh quick brown fox");
  check((await canEditMessage(db, editable.id, aliceId)).ok, "the author may edit a fresh message");

  const notMine = await canEditMessage(db, editable.id, bob.id);
  check(
    !notMine.ok && notMine.reason === "forbidden",
    "someone else may not edit it (403, distinct from 404)"
  );

  const tooLate = await canEditMessage(
    db,
    editable.id,
    aliceId,
    Date.now() + EDIT_WINDOW_MS + 1000
  );
  check(
    !tooLate.ok && tooLate.reason === "expired",
    "past the edit window the reason is 'expired', so the UI can explain itself"
  );

  const edited = await editMessage(db, editable.id, "the quick brown fox");
  check(edited?.content === "the quick brown fox", "editing rewrites the text");
  check(!!edited?.editedAt, "editing stamps editedAt so the UI can mark it");

  check(
    canEdit({ senderId: aliceId, createdAt: new Date().toISOString(), deletedAt: null }, aliceId),
    "client canEdit agrees: author, fresh → editable"
  );
  check(
    !canEdit(
      { senderId: aliceId, createdAt: new Date(Date.now() - EDIT_WINDOW_MS - 1).toISOString(), deletedAt: null },
      aliceId
    ),
    "client canEdit agrees with the server's expiry boundary"
  );
  check(
    !canEdit({ senderId: aliceId, createdAt: new Date().toISOString(), deletedAt: null }, bob.id),
    "client canEdit agrees: not the author → not editable"
  );

  const doomed = await createMessage(db, chatAB, aliceId, "secret plans");
  const quoteOfDoomed = await createMessage(db, chatAB, bob.id, "sounds good", doomed.id);
  const tombstone = await deleteMessage(db, doomed.id);
  check(!!tombstone?.deletedAt, "deleting stamps deletedAt");
  check(tombstone?.content === null, "a deleted message's text never leaves the server");
  check(isDeleted(tombstone!), "isDeleted recognises the tombstone");

  const stillThere = await getMessage(db, doomed.id);
  check(!!stillThere, "the row survives (soft delete keeps the polling cursor continuous)");

  const reloaded = await listMessages(db, chatAB, MAX_MESSAGES_PER_PAGE);
  const quoteRow = reloaded.find((m) => m.id === quoteOfDoomed.id);
  check(
    quoteRow?.replyTo?.deleted === true && quoteRow?.replyTo?.content === null,
    "a quote of a deleted message reports deleted and drops the old text"
  );

  const afterDelete = await canEditMessage(db, doomed.id, aliceId);
  check(
    !afterDelete.ok && afterDelete.reason === "not_found",
    "a deleted message cannot be edited"
  );

  // ══ 15. REVISION POLLING ═══════════════════════════════════════════════════
  // The forward cursor only walks towards newer messages, so an edit to an
  // older row can never come back through it. This is the mechanism that makes
  // edits and deletes visible without a reload.
  section("15. Revision polling (edits reach clients)");

  const watermark = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 5));

  const oldMessage = threadWithReply[0];
  const cursorNow = { createdAt: reply.createdAt, id: reply.id };
  await editMessage(db, oldMessage.id, "retroactively corrected");
  // Deleted *after* the watermark, so it must show up as a revision. (The
  // earlier tombstone was created before it, and is correctly excluded.)
  const lateDeleted = await createMessage(db, chatAB, aliceId, "will be removed");
  await deleteMessage(db, lateDeleted.id);

  const forwardOnly = await listMessagesSince(db, chatAB, cursorNow);
  check(
    !forwardOnly.some((m) => m.id === oldMessage.id),
    "the forward cursor genuinely cannot see the edit (this is why revisions exist)"
  );

  const revisions = await listMessageRevisions(db, chatAB, watermark);
  check(
    revisions.some((m) => m.id === oldMessage.id && m.content === "retroactively corrected"),
    "listMessageRevisions returns the edited row"
  );
  check(
    revisions.some((m) => m.id === lateDeleted.id && m.deletedAt !== null),
    "listMessageRevisions also returns deletions"
  );
  check(
    !revisions.some((m) => m.id === doomed.id),
    "a change from before the watermark is not re-sent every poll"
  );
  check(
    (await listMessageRevisions(db, chatAB, new Date().toISOString())).length === 0,
    "with nothing changed since the watermark, revisions are empty"
  );

  // mergeMessages must *replace* a revised row, not append a duplicate — the
  // append-only version made edits invisible until reload.
  const before = [oldMessage];
  const merged2 = mergeMessages(before, revisions.filter((m) => m.id === oldMessage.id));
  check(
    merged2.length === 1 && merged2[0].content === "retroactively corrected",
    "mergeMessages replaces a revised row in place rather than duplicating it",
    `n=${merged2.length}`
  );
  check(
    mergeMessages(before, [before[0]]) === before,
    "an unchanged row still returns the same array reference (no re-render churn)"
  );
  const withDelete = mergeMessages([doomed], [tombstone!]);
  check(
    withDelete.length === 1 && withDelete[0].deletedAt !== null,
    "mergeMessages applies a delete to a row it already had"
  );
  const orderKept = mergeMessages(
    [oldMessage, reply],
    [{ ...oldMessage, content: "changed", editedAt: new Date().toISOString() }]
  );
  check(
    orderKept[0].id === oldMessage.id && orderKept[1].id === reply.id,
    "a revision does not reorder the thread"
  );

  // ══ 16. UNREAD COUNTS & CHAT FLAGS ═════════════════════════════════════════
  section("16. Unread counts, pin and mute");

  const freshChat = await createDirectChat(db, aliceId, wild.id);
  await createMessage(db, freshChat, wild.id, "hello?");
  await createMessage(db, freshChat, wild.id, "are you there?");
  await createMessage(db, freshChat, aliceId, "here!");

  const counts = await unreadCounts(db, aliceId);
  check(counts[freshChat] === 2, "unread counts only the other person's messages", `n=${counts[freshChat]}`);

  await markChatRead(db, freshChat, aliceId);
  const afterRead = await unreadCounts(db, aliceId);
  check(afterRead[freshChat] === 0, "marking read clears the count");

  await createMessage(db, freshChat, wild.id, "one more");
  const afterNew = await unreadCounts(db, aliceId);
  check(afterNew[freshChat] === 1, "a message arriving after the read watermark counts again");

  const wildCounts = await unreadCounts(db, wild.id);
  check(
    wildCounts[freshChat] === 1,
    "read state is per participant — alice reading does not read for wild",
    `n=${wildCounts[freshChat]}`
  );

  const deletedUnread = await createMessage(db, freshChat, wild.id, "oops");
  await deleteMessage(db, deletedUnread.id);
  check(
    (await unreadCounts(db, aliceId))[freshChat] === 1,
    "a deleted message does not sit in the unread count forever"
  );

  counter.reset();
  await unreadCounts(db, bob.id);
  check(counter.count === 1, "unread counts for every chat cost 1 query", `queries=${counter.count}`);

  await setChatFlags(db, freshChat, aliceId, { isPinned: true });
  const pinned = await listChatsForUser(db, aliceId);
  check(pinned[0]?.id === freshChat, "a pinned chat sorts to the top of the list");
  check(pinned[0]?.isPinned === true, "the pin flag is returned to the client");

  const wildView = await listChatsForUser(db, wild.id);
  check(
    wildView.find((c) => c.id === freshChat)?.isPinned !== true,
    "pinning is per participant — it does not pin for the other person"
  );

  await setChatFlags(db, freshChat, aliceId, { isMuted: true });
  check(
    (await listChatsForUser(db, aliceId)).find((c) => c.id === freshChat)?.isMuted === true,
    "muting is stored and returned"
  );
  check(
    (await listChatsForUser(db, aliceId)).find((c) => c.id === freshChat)?.unreadCount === 1,
    "a muted chat still tracks unread — it is quiet, not ignored"
  );

  // ══ 17. NEW REQUEST VALIDATION ═════════════════════════════════════════════
  section("17. Reply / edit / flag validation");

  check(
    sendMessageSchema.safeParse({ chatId: chatAB, content: "hi", replyToId: m1.id }).success,
    "sendMessageSchema accepts a reply"
  );
  check(
    sendMessageSchema.safeParse({ chatId: chatAB, content: "hi" }).success,
    "replyToId stays optional"
  );
  check(
    sendMessageSchema.safeParse({ chatId: chatAB, content: "hi", replyToId: null }).success,
    "an explicit null replyToId is accepted"
  );
  check(
    !sendMessageSchema.safeParse({ chatId: chatAB, content: "hi", replyToId: "nope" }).success,
    "a malformed replyToId is rejected"
  );

  check(editMessageSchema.safeParse({ content: "fixed" }).success, "editMessageSchema accepts text");
  check(
    !editMessageSchema.safeParse({ content: "   " }).success,
    "editMessageSchema rejects a whitespace-only edit (use delete instead)"
  );
  check(
    !editMessageSchema.safeParse({ content: "x".repeat(MAX_MESSAGE_LENGTH + 1) }).success,
    "editMessageSchema enforces the length cap"
  );

  check(chatFlagsSchema.safeParse({ isPinned: true }).success, "chatFlagsSchema accepts a pin");
  check(chatFlagsSchema.safeParse({ read: true }).success, "chatFlagsSchema accepts a read marker");
  check(
    !chatFlagsSchema.safeParse({}).success,
    "chatFlagsSchema rejects an empty body rather than silently doing nothing"
  );
  check(
    !chatFlagsSchema.safeParse({ isPinned: "yes" }).success,
    "chatFlagsSchema rejects a non-boolean flag"
  );

  const revisionQuery = listMessagesQuerySchema.safeParse({
    chatId: chatAB,
    after: new Date().toISOString(),
    afterId: m1.id,
    revisionsSince: new Date().toISOString(),
  });
  check(revisionQuery.success, "listMessagesQuerySchema accepts revisionsSince alongside a cursor");
  check(
    !listMessagesQuerySchema.safeParse({ chatId: chatAB, revisionsSince: "nope" }).success,
    "a malformed revisionsSince is rejected"
  );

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
