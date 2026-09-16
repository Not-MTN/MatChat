/* eslint-disable @typescript-eslint/no-explicit-any -- seeding glue needs loose casts */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "@/db/schema";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ticTacToe } from "@/lib/games/tictactoe";
import { GAME_INVITE_TTL_MS } from "@/lib/games/types";
import { describeError, logger } from "@/lib/log";

/**
 * Demo / local database bootstrap.
 *
 * When MATCHAT_DEMO=1 and no DATABASE_URL is set (i.e. running the app without
 * a Neon connection), instrumentation.ts boots a Postgres (PGlite, Postgres
 * compiled to WASM), applies the real drizzle migration, and seeds a few people
 * with profiles + conversations. This makes the UI fully explorable in local
 * development and in this workspace's live preview.
 *
 * ── THE DATABASE IS ON DISK, NOT IN MEMORY ──────────────────────────────────
 * It used to be `new PGlite()`, which meant every restart of the dev server (or
 * of a sandbox preview) threw away every row — including the `sessions` table.
 * A signed-in visitor then came back to the login page, which reads exactly
 * like "my session cookie is broken": the cookie is still in the browser, still
 * valid for another 30 days, and the server simply has no session row to match
 * it to. lib/secrets.ts had the same habit with the signing key, and both had
 * to be fixed before a restart stopped logging people out.
 *
 * The default location is `.data/demo-pg` (git-ignored, like every other
 * runtime artifact in that directory). Set MATCHAT_DEMO_DATA_DIR to move it, or
 * to `memory://` for the old throw-away behaviour — which is also what this
 * module falls back to when the directory cannot be used at all, so a demo
 * database can never stop the app from booting.
 *
 * Production (DATABASE_URL set) is unaffected — the Neon driver is used and
 * this module is never imported.
 */

export function isDemoMode(): boolean {
  return process.env.MATCHAT_DEMO === "1" && !process.env.DATABASE_URL;
}

/** Environment variable that moves (or disables) the demo database directory. */
export const DEMO_DATA_DIR_ENV = "MATCHAT_DEMO_DATA_DIR";

/** Where bootstrapDemo records whether the database it booted is on disk. */
export const DEMO_PERSISTED_KEY = "__MATCHAT_DEMO_DB_PERSISTED__";

/** Where the demo database lives unless told otherwise. Git-ignored. */
const DEFAULT_DEMO_DATA_DIR = path.join(".data", "demo-pg");

/** PGlite's own spelling of "throw it away when the process exits". */
const MEMORY_DATA_DIR = "memory://";

/**
 * The directory the demo database should use.
 *
 * `memory://` (or the word `memory`) opts out of persistence entirely — the
 * behaviour a test suite wants, and the behaviour a developer who likes a clean
 * slate can ask for by name.
 */
export function demoDataDir(explicit?: string): string {
  const raw = (explicit ?? process.env[DEMO_DATA_DIR_ENV] ?? "").trim();
  if (!raw) return path.resolve(process.cwd(), DEFAULT_DEMO_DATA_DIR);
  // `memory://` is PGlite's own spelling, `memory` is the friendly one. Both
  // have to be caught here: left to path.resolve, "memory://" would quietly
  // become a directory called `memory:` next to the app.
  if (raw === "memory" || raw === MEMORY_DATA_DIR) return MEMORY_DATA_DIR;
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
}

/**
 * One process at a time may hold the directory.
 *
 * PGlite is a single-process Postgres: there is no lock file, no shared buffers
 * and no cross-process coordination, so two dev servers pointed at the same
 * directory would each cache their own copy of the pages and quietly shred the
 * data directory. That is not an exotic setup — it is what happens when a
 * preview is restarted while the previous server is still shutting down, or
 * when `npm run dev` is run a second time.
 *
 * So the owner writes its pid here. A boot that finds a *live* pid leaves the
 * directory alone and continues in memory (a demo database is not worth a
 * startup failure), while a stale pid from a killed process is taken over. The
 * file lives inside the data directory, so a fresh directory is unclaimed by
 * construction.
 */
const LOCK_FILE = "matchat-demo.lock";

function lockPath(dataDir: string): string {
  return path.join(dataDir, LOCK_FILE);
}

/** True when a process other than this one is currently holding `dataDir`. */
function directoryIsTaken(dataDir: string): boolean {
  try {
    const pid = Number.parseInt(readFileSync(lockPath(dataDir), "utf8").trim(), 10);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    if (pid === process.pid) return false;
    process.kill(pid, 0); // Signal 0: an existence check, it signals nothing.
    return true;
  } catch {
    // No lock, an unreadable one, or a pid that is gone — all mean "free".
    return false;
  }
}

function claimDirectory(dataDir: string): void {
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(lockPath(dataDir), String(process.pid), "utf8");
  } catch {
    // A read-only tree: persistence is best-effort, never a boot blocker.
  }
}

/**
 * Move an unusable directory out of the way so the next boot starts clean.
 *
 * Only ever called for a directory this process owns (see `claimDirectory`), so
 * it cannot pull the database out from under a running server. The old
 * directory is kept beside the new one as `.broken` so a failure can still be
 * inspected rather than deleted mid-diagnosis.
 */
function quarantineDataDir(dataDir: string): void {
  try {
    const broken = `${dataDir}.broken`;
    rmSync(broken, { recursive: true, force: true });
    renameSync(dataDir, broken);
    logger.warn(
      "the demo database could not be used — it has been set aside and a fresh one will be seeded",
      { code: "demo_db_quarantined", movedTo: path.relative(process.cwd(), broken) }
    );
  } catch (err) {
    logger.warn("the demo database could not be used and could not be set aside", {
      code: "demo_db_quarantine_failed",
      error: describeError(err),
    });
  }
}

const PASSWORD = "demo1234";

/**
 * The seeded account the demo is meant to be signed into. It doubles as the
 * marker `isSeeded()` looks for, so the two can never disagree about whether
 * this database has been through the seed.
 */
const DEMO_EMAIL = "demo@matchat.app";

interface SeedUser {
  email: string;
  username: string;
  name: string;
  displayName?: string;
  bio?: string;
  status?: string;
  pronouns?: string;
  location?: string;
  website?: string;
  online?: boolean;
  lastSeenMinAgo?: number;
  /**
   * Platform role, seeded on the row. Every value here except `matin` is
   * deliberately a *lower* rung than owner, so the demo shows the ladder instead
   * of a room where everybody has every permission: `demo` can manage the music
   * library and read the staff roster but cannot grant (that is the owner's
   * alone), `lina` may touch music only. Sign in as `matin` to see the grant
   * controls, and the tick, from the other side of the counter.
   */
  platformRole?: "member" | "curator" | "admin" | "owner";
  /**
   * Public staff nickname — the credit under catalog work. Seeded for two staff
   * accounts so the attribution is visible the moment the demo boots: the
   * catalog's songs and the "After Hours" playlist are `demo`'s, so they show
   * the alias rather than a display name, while `lina`'s alias is settable from
   * the Staff panel to demo the owner's side of the feature.
   */
  staffNickname?: string;
}

const PEOPLE: SeedUser[] = [
  { email: DEMO_EMAIL, username: "demo", name: "demo", displayName: "Demo User", bio: "Your demo account — say hi and try the redesign!", status: "Building MatChat ✨", pronouns: "they/them", location: "Helsinki, Finland", website: "https://matchat.app", online: true, platformRole: "admin", staffNickname: "The Librarian" },
  { email: "matin@matchat.app", username: "matin", name: "matin", displayName: "Matin", bio: "I build MatChat. Ping me if something is broken.", status: "Shipping 🚀", location: "Frankfurt am Main, Germany", website: "https://matchat.app", online: true, platformRole: "owner" },
  { email: "mira@example.com", username: "mira", name: "mira", displayName: "Mira Patel", bio: "Product designer ✨ Let's make the web feel friendly.", pronouns: "she/her", location: "Lisbon, Portugal", online: true },
  { email: "kenji@example.com", username: "kenji", name: "kenji", displayName: "Kenji Nakamura", bio: "Coffee, code & cameras ☕📷", location: "Tokyo, Japan" },
  { email: "lina@example.com", username: "lina", name: "lina", displayName: "Lina Haddad", bio: "Music lover 🎧 building things on the internet.", pronouns: "she/her", location: "Beirut, Lebanon", lastSeenMinAgo: 2, platformRole: "curator" },
  { email: "theo@example.com", username: "theo", name: "theo", displayName: "Theo Bennett", bio: "Full-stack dev. Always shipping.", pronouns: "he/him", location: "London, UK", lastSeenMinAgo: 45 },
  { email: "nora@example.com", username: "nora", name: "nora", displayName: "Nora Almeida", bio: "Photographer 📸 Learning something new every day.", pronouns: "she/her", location: "São Paulo, Brazil", lastSeenMinAgo: 60 * 26 },
];

/** A demo conversation with its script. */
interface SeedChat {
  with: string; // username of the other person
  fromDemoFirst?: boolean;
  lines: { by: "demo" | "them"; text: string; minutesAgo: number }[];
}

const CHATS: SeedChat[] = [
  {
    with: "matin",
    lines: [
      { by: "them", text: "Permissions are wired up now — you can manage the music library from your account.", minutesAgo: 26 },
      { by: "demo", text: "Nice. The tick next to your name is new too, right?", minutesAgo: 24 },
      { by: "them", text: "Yes — owner only, on purpose. Granting roles stays with me.", minutesAgo: 22 },
    ],
  },
  {
    with: "mira",
    lines: [
      { by: "them", text: "Hey! I just saw the new app design — it looks so clean 👀", minutesAgo: 140 },
      { by: "demo", text: "Thanks! I've been giving the chat UI the Telegram treatment.", minutesAgo: 135 },
      { by: "them", text: "The message bubbles feel way nicer now. Love the presence dots too.", minutesAgo: 134 },
      { by: "demo", text: "Tap my name up top to see the new profile view 😄", minutesAgo: 3 },
    ],
  },
  {
    with: "kenji",
    lines: [
      { by: "demo", text: "Did you get the photos from last weekend?", minutesAgo: 60 * 30 },
      { by: "them", text: "Yep, they turned out great! Editing a few now.", minutesAgo: 60 * 29 },
      { by: "demo", text: "Can't wait to see them.", minutesAgo: 60 * 28 },
    ],
  },
  {
    with: "lina",
    lines: [
      { by: "them", text: "What playlist have you been on lately?", minutesAgo: 60 * 8 },
      { by: "demo", text: "Mostly lo-fi while I redesign — you?", minutesAgo: 60 * 7 },
    ],
  },
  {
    with: "theo",
    lines: [{ by: "them", text: "Shipping v2 tonight. Ping me if anything breaks.", minutesAgo: 60 * 3 }],
  },
  {
    with: "nora",
    lines: [{ by: "demo", text: "Loved your latest photo set!", minutesAgo: 60 * 26 }],
  },
];

/** A drizzle handle over the demo Postgres. */
function connect(dataDir: string) {
  const client = new PGlite(dataDir);
  return drizzle(client, { schema });
}

type DemoDb = ReturnType<typeof connect>;

/**
 * True when the database already holds the demo seed.
 *
 * Migration, then seeding, is only correct on an empty database: the seed
 * inserts rows with fixed identities (the demo account, its six conversations,
 * the four loops of the offline catalog), so running it a second time would
 * either collide or double everything. On a database that is already seeded —
 * the normal case now that the directory survives a restart — this short
 * circuits the whole seeding block and boot costs one query.
 *
 * A missing `users` table (a directory from an older build, before the
 * migrations ran) is reported as "not seeded" rather than thrown: seeding is
 * what repairs that, and the insert below is what would actually fail loudly.
 */
async function isSeeded(raw: DemoDb): Promise<boolean> {
  try {
    const rows = await raw
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, DEMO_EMAIL))
      .limit(1);
    return rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * Open the demo database, migrate it, and seed it if it is empty.
 *
 * Throws on a database that cannot be used at all, which the caller turns into
 * a fallback rather than a boot failure.
 */
async function openAndSeed(dataDir: string): Promise<DemoDb> {
  if (dataDir !== MEMORY_DATA_DIR) claimDirectory(dataDir);
  const raw = connect(dataDir);

  // Replay the real drizzle migrations in order (0000 → 0001 → …) against the
  // demo Postgres, exactly as drizzle-kit would on a fresh Neon database. The
  // migrator records what it has applied, so re-running this on a database that
  // already exists is a no-op rather than a second attempt to create tables.
  await migrate(raw, {
    migrationsFolder: `${process.cwd()}/db/migrations`,
  });

  if (await isSeeded(raw)) return raw;
  await seed(raw);
  return raw;
}

export interface DemoDatabaseOptions {
  /**
   * Where the database keeps its files. Omit it to use MATCHAT_DEMO_DATA_DIR,
   * or `.data/demo-pg`; pass `memory://` (or `memory`) for the old behaviour of
   * throwing every row away when the process exits.
   */
  dataDir?: string;
}

/**
 * Boot the demo database.
 *
 * Persistence is attempted first and abandoned rather than fought over: a
 * directory another live process already holds, or one that cannot be opened,
 * migrated or seeded, degrades to an in-memory database so the app still comes
 * up. The unusable directory is moved aside (see `quarantineDataDir`) so the
 * next boot gets a clean one instead of retrying the same failure forever.
 */
export async function bootstrapDemo(options: DemoDatabaseOptions = {}): Promise<unknown> {
  const requested = demoDataDir(options.dataDir);
  let dataDir = requested;

  if (dataDir !== MEMORY_DATA_DIR && directoryIsTaken(dataDir)) {
    logger.warn(
      "another process is already using the demo database directory — this one will use an in-memory database instead",
      { code: "demo_db_in_use", directory: path.relative(process.cwd(), dataDir) }
    );
    dataDir = MEMORY_DATA_DIR;
  }

  try {
    const db = await openAndSeed(dataDir);
    recordPersistence(dataDir);
    return db;
  } catch (err) {
    if (dataDir === MEMORY_DATA_DIR) throw err;
    logger.warn("the demo database on disk could not be opened — falling back to an in-memory database", {
      code: "demo_db_fallback",
      directory: path.relative(process.cwd(), dataDir),
      error: describeError(err),
    });
    quarantineDataDir(dataDir);
    const db = await openAndSeed(MEMORY_DATA_DIR);
    recordPersistence(MEMORY_DATA_DIR);
    return db;
  }
}

/**
 * Whether the booted database keeps its rows between processes.
 *
 * Recorded on globalThis rather than returned, because the one caller that
 * cares — GET /api/health — must be able to answer "will a restart log my
 * users out?" without importing this module (and with it, PGlite) into a
 * production bundle.
 */
function recordPersistence(dataDir: string): void {
  (globalThis as Record<string, unknown>)[DEMO_PERSISTED_KEY] = dataDir !== MEMORY_DATA_DIR;
}

async function seed(raw: DemoDb): Promise<void> {
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "demo-secret-0123456789abcdefghijklmnopqrstuvwxyz-abcdef",
    database: drizzleAdapter(raw as any, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
      },
    }),
    emailAndPassword: { enabled: true, requireEmailVerification: false },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    advanced: {
      database: { generateId: "uuid" },
      cookiePrefix: "matchat",
      useSecureCookies: false,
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

  const ids = new Map<string, string>(); // username -> user id
  const now = Date.now();

  for (const p of PEOPLE) {
    const res = await auth.api.signUpEmail({
      body: {
        email: p.email,
        password: PASSWORD,
        name: p.displayName || p.username,
        username: p.username,
        displayName: p.displayName ?? null,
        bio: p.bio ?? null,
      } as any,
    });
    const id = res?.user?.id;
    if (!id) throw new Error(`failed to seed user ${p.username}`);
    ids.set(p.username, id);

    await raw
      .update(schema.users)
      .set({
        // The demo's staff roles (see SeedUser.platformRole for who gets what and
        // why). `platform_role` has no in-app write path for ordinary accounts —
        // this seed is one of the two doors that may set it, the other being the
        // operator bootstrap — so a demo that wants to show the ladder has to say
        // so here rather than through a route.
        platformRole: p.platformRole ?? "member",
        staffNickname: p.staffNickname ?? null,
        isOnline: !!p.online,
        lastSeen: p.lastSeenMinAgo
          ? new Date(now - p.lastSeenMinAgo * 60_000)
          : p.online
            ? new Date(now - 30_000)
            : new Date(now - 120_000),
        status: p.status ?? null,
        pronouns: p.pronouns ?? null,
        location: p.location ?? null,
        website: p.website ?? null,
      })
      .where(eq(schema.users.id, id as any));
  }

  // Conversations between the demo user and each contact.
  const demoId = ids.get("demo")!;
  /** username → the demo user's direct chat with them (the games seed needs two). */
  const chatIds = new Map<string, string>();
  for (const chat of CHATS) {
    const otherId = ids.get(chat.with);
    if (!otherId) continue;

    const [chatRow] = await raw
      .insert(schema.chats)
      .values({ type: "direct", createdBy: demoId })
      .returning({ id: schema.chats.id });
    const chatId = chatRow.id;
    chatIds.set(chat.with, chatId);

    await raw.insert(schema.chatParticipants).values([
      { chatId, userId: demoId, role: "member" },
      { chatId, userId: otherId, role: "member" },
    ]);

    let lastTs = 0;
    for (const line of chat.lines) {
      const ts = new Date(now - line.minutesAgo * 60_000);
      lastTs = Math.max(lastTs, ts.getTime());
      const senderId = line.by === "demo" ? demoId : otherId;
      await raw.insert(schema.messages).values({
        chatId,
        senderId,
        content: line.text,
        type: "text",
        createdAt: ts,
      });
    }

    if (lastTs) {
      await raw
        .update(schema.chats)
        .set({ lastMessageAt: new Date(lastTs) })
        .where(eq(schema.chats.id, chatId));
    }
  }

  // Seed a few people into the demo user's saved contacts so the Contacts panel
  // isn't empty on first load. These are explicit address-book bookmarks — they
  // are deliberately a subset of the people the demo account chats with, so the
  // UI shows both "message" (already a chat) and add/remove behaviour.
  const contactOwnerId = ids.get("demo")!;
  for (const savedName of ["mira", "nora", "lina"]) {
    const otherId = ids.get(savedName);
    if (!otherId) continue;
    await raw
      .insert(schema.contacts)
      .values({ ownerUserId: contactOwnerId, contactUserId: otherId })
      .onConflictDoNothing();
  }

  // ── Games seed ─────────────────────────────────────────────────────────────
  // One pending invite and one finished game, so both halves of the hub and
  // both card faces are on screen the moment the demo boots: mira challenged
  // `demo` two minutes ago (Accept/Decline waiting in her chat), and `demo`
  // beat kenji on the diagonal three hours ago (result + Play again in his).
  //
  // The finished state is PLAYED through the real engine rather than written as
  // JSON: seeded rows come out byte-identical to what live games produce, and
  // an illegal seed move throws here instead of rendering a board that could
  // never exist. The jsonb casts are the seed glue's usual loose fare (the
  // file's own header owns that sin); the wire boundary in production code is
  // toWire/fromWire in lib/games/queries.ts.
  {
    const card = (gameId: string) => ({
      type: "game",
      content: null,
      metadata: {
        game: { id: gameId, kind: ticTacToe.kind, label: ticTacToe.label, icon: ticTacToe.icon },
      },
    });

    // 1) Pending: mira → demo. Demo holds seat 1 (the invited side, who may
    //    accept); mira takes seat 0 and would move first.
    const miraId = ids.get("mira")!;
    const miraChat = chatIds.get("mira")!;
    const pendingId = randomUUID();
    const pendingTs = new Date(now - 2 * 60_000);
    const [pendingMsg] = await raw
      .insert(schema.messages)
      .values({ chatId: miraChat, senderId: miraId, createdAt: pendingTs, ...card(pendingId) })
      .returning({ id: schema.messages.id });
    await raw.insert(schema.games).values({
      id: pendingId,
      chatId: miraChat,
      kind: ticTacToe.kind,
      status: "invited",
      state: ticTacToe.initialState() as any,
      moveCount: 0,
      createdBy: miraId,
      turnUserId: null,
      winnerUserId: null,
      challengeMessageId: pendingMsg.id,
      expiresAt: new Date(pendingTs.getTime() + GAME_INVITE_TTL_MS),
      startedAt: null,
      finishedAt: null,
      createdAt: pendingTs,
      updatedAt: pendingTs,
    });
    await raw.insert(schema.gamePlayers).values([
      { gameId: pendingId, userId: miraId, seat: 0 },
      { gameId: pendingId, userId: demoId, seat: 1 },
    ]);
    // The card is now the newest thing in mira's chat (her last line was 3
    // minutes ago), so the chat list previews the challenge.
    await raw
      .update(schema.chats)
      .set({ lastMessageAt: pendingTs })
      .where(eq(schema.chats.id, miraChat));

    // 2) Finished: demo → kenji, three hours back. Demo (seat 0) takes the
    //    long diagonal 0-4-8 against kenji's top row attempt; five moves,
    //    played through applyMove so `result.line` and `moves` are the real
    //    thing.
    const kenjiId = ids.get("kenji")!;
    const kenjiChat = chatIds.get("kenji")!;
    const finishedId = randomUUID();
    let st = ticTacToe.initialState();
    for (const [seat, cell] of [[0, 0], [1, 1], [0, 4], [1, 2], [0, 8]] as [0 | 1, number][]) {
      const played = ticTacToe.applyMove(st, { cell }, seat);
      if (!played.ok) throw new Error(`demo game seed played an illegal move (${cell})`);
      st = played.state;
    }
    const createdTs = new Date(now - 3 * 60 * 60_000);
    const startedTs = new Date(now - 174 * 60_000); // accepted six minutes in
    const finishedTs = new Date(now - 150 * 60_000); // last move 2.5 h ago
    const [finishedMsg] = await raw
      .insert(schema.messages)
      .values({ chatId: kenjiChat, senderId: demoId, createdAt: createdTs, ...card(finishedId) })
      .returning({ id: schema.messages.id });
    await raw.insert(schema.games).values({
      id: finishedId,
      chatId: kenjiChat,
      kind: ticTacToe.kind,
      status: "finished",
      state: st as any,
      moveCount: 5,
      createdBy: demoId,
      turnUserId: null,
      winnerUserId: demoId,
      challengeMessageId: finishedMsg.id,
      expiresAt: null,
      startedAt: startedTs,
      finishedAt: finishedTs,
      createdAt: createdTs,
      updatedAt: finishedTs,
    });
    await raw.insert(schema.gamePlayers).values([
      { gameId: finishedId, userId: demoId, seat: 0 },
      { gameId: finishedId, userId: kenjiId, seat: 1 },
    ]);
    // Kenji's chat lines are ~30 h old; the card (3 h) is the newest row there.
    await raw
      .update(schema.chats)
      .set({ lastMessageAt: createdTs })
      .where(eq(schema.chats.id, kenjiChat));
  }

  // ── Music catalog seed ────────────────────────────────────────────────────
  // The demo catalog is the offline loop set (public/demo-audio, generated by
  // scripts/make-demo-audio.mjs) registered as proper catalog rows: real
  // titles, artist, album and AI-drawn cover art — exactly what the admin
  // upload flow produces. Static same-origin assets mean the whole library
  // PLAYS with zero uploads and zero network.
  const demoSong = (
    file: string,
    title: string,
    genre: string,
    year: number,
    durationMs: number
  ) => ({
    title,
    artist: "MatChat Demo",
    album: "Offline Loops",
    genre,
    year,
    audioUrl: `/demo-audio/${file}`,
    artworkUrl: `/demo-audio/covers/${file.replace(/\.wav$/, ".jpg")}`,
    durationMs,
  });

  const songs = [
    demoSong("neon-rain.wav", "Neon Rain", "Synthwave", 2024, 91_400),
    demoSong("midnight-tram.wav", "Midnight Tram", "Lo-fi Jazz", 2024, 101_100),
    demoSong("paper-planes.wav", "Paper Planes", "Indie Pop", 2025, 80_000),
    demoSong("slow-orbit.wav", "Slow Orbit", "Ambient", 2025, 96_000),
  ];

  const songIds: string[] = [];
  for (const s of songs) {
    const [row] = await raw
      .insert(schema.musicSongs)
      .values({ ...s, uploadedBy: demoId, plays: 3 })
      .onConflictDoNothing()
      .returning({ id: schema.musicSongs.id });
    if (row) songIds.push(row.id);
  }

  // A curated playlist so the shelf is alive on first open.
  if (songIds.length >= 3) {
    await raw
      .insert(schema.musicPlaylists)
      .values({
        title: "After Hours",
        description: "Four loops for late-night focus — the demo starter pack.",
        createdBy: demoId,
        origin: "manual",
      })
      .onConflictDoNothing();
    const [pl] = await raw
      .select({ id: schema.musicPlaylists.id })
      .from(schema.musicPlaylists)
      .where(eq(schema.musicPlaylists.title, "After Hours"))
      .limit(1);
    if (pl) {
      let pos = 0;
      for (const songId of songIds) {
        await raw
          .insert(schema.musicPlaylistSongs)
          .values({ playlistId: pl.id, songId, position: pos++, addedBy: demoId })
          .onConflictDoNothing();
      }
    }
  }

  // Pre-like the first three and seed play history so "Jump back in" and the
  // recommender have material from second one.
  const snapshotFor = (s: (typeof songs)[number]) => ({
    title: s.title,
    artist: s.artist,
    album: s.album,
    artworkUrl: s.artworkUrl,
    sourceUrl: s.audioUrl,
    durationMs: s.durationMs,
    attribution: s.album,
  });
  for (const [i, s] of songs.entries()) {
    const songId = songIds[i];
    if (!songId) continue;
    if (i < 3) {
      await raw
        .insert(schema.musicSavedTracks)
        .values({
          userId: demoId,
          provider: "matchat",
          trackId: songId,
          snapshot: snapshotFor(s),
        })
        .onConflictDoNothing();
    }
    if (i < 3) {
      await raw.insert(schema.musicPlayHistory).values({
        userId: demoId,
        provider: "matchat",
        trackId: songId,
        snapshot: snapshotFor(s),
        playedAt: new Date(now - (i + 1) * 47 * 60_000),
      });
    }
  }
}
