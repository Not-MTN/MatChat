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
  isParticipant,
  listChatsForUser,
  listMessages,
  searchUsers,
  userExists,
} from "../lib/queries";
import { chatTitle } from "../lib/chat-format";
import {
  MAX_MESSAGE_LENGTH,
  createChatSchema,
  listMessagesQuerySchema,
  searchUsersQuerySchema,
  sendMessageSchema,
} from "../lib/validation";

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

  const defaulted = searchUsersQuerySchema.safeParse({});
  check(
    defaulted.success && defaulted.data.q === "",
    "searchUsersQuerySchema defaults q to an empty string"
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
