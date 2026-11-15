/* eslint-disable @typescript-eslint/no-explicit-any -- seeding glue needs loose casts */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "@/db/schema";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { chess } from "@/lib/games/chess";
import { connect4 } from "@/lib/games/connect4";
import { eightBall } from "@/lib/games/eightball";
import { hokm2 } from "@/lib/games/hokm";
import { ticTacToe } from "@/lib/games/tictactoe";
import { uno, uno2, unoMayPlay, UNO_WILD_COLOR, type UnoState } from "@/lib/games/uno";
import { backgammon, backgammonLegalMoves, type BackgammonState } from "@/lib/games/backgammon";
import { GAME_INVITE_TTL_MS, type Seat } from "@/lib/games/types";
import { STARTER_LOOKS, lookToProfileUpdate } from "@/lib/profile-looks";

/**
 * Demo / local database bootstrap.
 *
 * When MATCHAT_DEMO=1 and no DATABASE_URL is set (i.e. running the app without
 * a Neon connection), instrumentation.ts boots an in-memory Postgres (PGlite,
 * Postgres compiled to WASM), applies the real drizzle migration, and seeds a
 * few people with profiles + conversations. This makes the UI fully explorable
 * in local development and in this workspace's live preview.
 *
 * Production (DATABASE_URL set) is unaffected — the Neon driver is used and
 * this module is never imported.
 */

export function isDemoMode(): boolean {
  return process.env.MATCHAT_DEMO === "1" && !process.env.DATABASE_URL;
}

const PASSWORD = "demo1234";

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
  /**
   * A ready-made profile look (an id from `STARTER_LOOKS`) and a tagline, so
   * the demo shows what styled cards look like on other people. The `demo`
   * account is left plain on purpose: it is the one a visitor dresses.
   */
  look?: { starter: string; tagline?: string };
}

/**
 * How long ago each demo account joined. Everyone used to be created "now",
 * so every profile said it joined today and nobody had earned the "Regular"
 * achievement; spreading the dates shows its three tiers.
 */
const SEED_JOINED_DAYS_AGO: Record<string, number> = {
  demo: 30,
  matin: 420,
  mira: 380,
  kenji: 95,
  lina: 40,
  theo: 12,
  nora: 3,
};

const SEED_LOOKS: Record<string, { starter: string; tagline?: string }> = {
  matin: { starter: "starter-holo", tagline: "Shipping MatChat, one fix at a time" },
  mira: { starter: "starter-sakura", tagline: "Pixels with feelings" },
  kenji: { starter: "starter-arcade", tagline: "Insert coin to continue" },
  lina: { starter: "starter-ocean", tagline: "Headphones on, world off" },
  theo: { starter: "starter-gold", tagline: "Always shipping" },
  nora: { starter: "starter-midnight", tagline: "Chasing the blue hour" },
};

const PEOPLE: SeedUser[] = [
  { email: "demo@matchat.app", username: "demo", name: "demo", displayName: "Demo User", bio: "Your demo account — say hi and try the redesign!", status: "Building MatChat ✨", pronouns: "they/them", location: "Helsinki, Finland", website: "https://matchat.app", online: true, platformRole: "admin", staffNickname: "The Librarian" },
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

export async function bootstrapDemo(): Promise<unknown> {
  const client = new PGlite();
  const raw = drizzle(client, { schema });

  // Replay the real drizzle migrations in order (0000 → 0001 → …) against the
  // in-memory Postgres, exactly as drizzle-kit would on a fresh Neon database.
  await migrate(raw, {
    migrationsFolder: `${process.cwd()}/db/migrations`,
  });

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
        ...(SEED_JOINED_DAYS_AGO[p.username]
          ? { createdAt: new Date(now - SEED_JOINED_DAYS_AGO[p.username]! * 86_400_000) }
          : {}),
      })
      .where(eq(schema.users.id, id as any));

    const seedLook = p.look ?? SEED_LOOKS[p.username];
    const starter = seedLook ? STARTER_LOOKS.find((l) => l.id === seedLook.starter) : undefined;
    if (starter) {
      const dressed = lookToProfileUpdate(starter, seedLook?.tagline ? { tagline: seedLook.tagline } : {});
      await raw
        .update(schema.users)
        .set({
          bannerColor: dressed.bannerColor,
          themePrimary: dressed.themePrimary,
          themeAccent: dressed.themeAccent,
          avatarDecoration: dressed.avatarDecoration,
          profileStyle: dressed.profileStyle,
        })
        .where(eq(schema.users.id, id as any));
    }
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
  // Seven games, one per card state the UI has to survive: a pending invite
  // (mira challenged `demo` two minutes ago — Accept/Decline waiting in her
  // chat), a live Connect 4 where it is `demo`'s drop (theo, in his chat — the
  // board is playable the moment the demo boots), a live 8-ball table mid-run
  // (lina), a live chess game with `demo` to move (nora — and because `demo`
  // holds seat 1, that board is the FLIPPED one, so both orientations ship in
  // the demo), a finished game (`demo` beat kenji on the diagonal three
  // hours ago — result + Play again in his), a hokm duel that opens on the
  // draw, and a four-player UNO table in the group chat its challenge would
  // have provisioned. Together they make the hub show every section — Playing,
  // Awaiting and History — and every board shape: one opponent, three
  // opponents, a hidden hand, a flipped table.
  //
  // The finished state is PLAYED through the real engine rather than written as
  // JSON: seeded rows come out byte-identical to what live games produce, and
  // an illegal seed move throws here instead of rendering a board that could
  // never exist. The jsonb casts are the seed glue's usual loose fare (the
  // file's own header owns that sin); the wire boundary in production code is
  // toWire/fromWire in lib/games/queries.ts.
  {
    const card = (
      gameId: string,
      engine: { kind: string; label: string; icon: string } = ticTacToe
    ) => ({
      type: "game",
      content: null,
      metadata: {
        game: { id: gameId, kind: engine.kind, label: engine.label, icon: engine.icon },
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

    // 3) Live Connect 4: theo → demo, ten minutes back, demo to drop. Five
    //    moves played through the engine (an odd count, so the turn lands on
    //    seat 1 — the demo user) and chosen so nobody is one drop from winning:
    //    the board is a real mid-game position, not a puzzle with an answer.
    const theoId = ids.get("theo")!;
    const theoChat = chatIds.get("theo")!;
    const activeId = randomUUID();
    let c4 = connect4.initialState();
    for (const [seat, column] of [
      [0, 3],
      [1, 4],
      [0, 4],
      [1, 2],
      [0, 3],
    ] as [0 | 1, number][]) {
      const played = connect4.applyMove(c4, { column }, seat);
      if (!played.ok) throw new Error(`demo game seed played an illegal drop (${column})`);
      c4 = played.state;
    }
    const activeCreatedTs = new Date(now - 10 * 60_000);
    const activeStartedTs = new Date(now - 9 * 60_000); // accepted a minute in
    const activeUpdatedTs = new Date(now - 2 * 60_000); // theo's last drop
    const [activeMsg] = await raw
      .insert(schema.messages)
      .values({ chatId: theoChat, senderId: theoId, createdAt: activeCreatedTs, ...card(activeId, connect4) })
      .returning({ id: schema.messages.id });
    await raw.insert(schema.games).values({
      id: activeId,
      chatId: theoChat,
      kind: connect4.kind,
      status: "active",
      state: c4 as any,
      moveCount: c4.moves.length,
      createdBy: theoId,
      turnUserId: demoId,
      winnerUserId: null,
      challengeMessageId: activeMsg.id,
      expiresAt: null,
      startedAt: activeStartedTs,
      finishedAt: null,
      createdAt: activeCreatedTs,
      updatedAt: activeUpdatedTs,
    });
    await raw.insert(schema.gamePlayers).values([
      { gameId: activeId, userId: theoId, seat: 0 },
      { gameId: activeId, userId: demoId, seat: 1 },
    ]);
    // Theo's only line is 3 h old, so the card (10 min) previews in his chat.
    await raw
      .update(schema.chats)
      .set({ lastMessageAt: activeCreatedTs })
      .where(eq(schema.chats.id, theoChat));

    // 4) Live 8-Ball Pool: lina → demo, demo to shoot. The break and three
    //    pots are played through the real engine, so the seeded table is a
    //    position the physics could actually have produced — groups assigned
    //    (demo on stripes), three of them down, and the demo user mid-run.
    //    Four shots is the shortest sequence that reaches all three of those
    //    facts, which is why the seed stops there.
    const linaId = ids.get("lina")!;
    const linaChat = chatIds.get("lina")!;
    const poolId = randomUUID();
    let pool = eightBall.initialState();
    for (const [seat, angle, power] of [
      [0, 0, 1],            // lina breaks; nothing drops, table stays open
      [1, 1.5068, 0.7],     // demo pots the 15 — first legal pot, table opens up
      [1, 2.3359, 0.55],    // …and the 9
      [1, 0.2705, 0.55],    // …and the 10
    ] as [0 | 1, number, number][]) {
      const played = eightBall.applyMove(pool, { angle, power }, seat);
      if (!played.ok) {
        throw new Error(`demo pool seed played an illegal shot (${played.reason})`);
      }
      pool = played.state;
    }
    const poolCreatedTs = new Date(now - 26 * 60_000);
    const poolStartedTs = new Date(now - 25 * 60_000);
    const poolUpdatedTs = new Date(now - 3 * 60_000);
    const [poolMsg] = await raw
      .insert(schema.messages)
      .values({ chatId: linaChat, senderId: linaId, createdAt: poolCreatedTs, ...card(poolId, eightBall) })
      .returning({ id: schema.messages.id });
    await raw.insert(schema.games).values({
      id: poolId,
      chatId: linaChat,
      kind: eightBall.kind,
      status: "active",
      state: pool as any,
      moveCount: pool.shots.length,
      createdBy: linaId,
      turnUserId: demoId,
      winnerUserId: null,
      challengeMessageId: poolMsg.id,
      expiresAt: null,
      startedAt: poolStartedTs,
      finishedAt: null,
      createdAt: poolCreatedTs,
      updatedAt: poolUpdatedTs,
    });
    await raw.insert(schema.gamePlayers).values([
      { gameId: poolId, userId: linaId, seat: 0 },
      { gameId: poolId, userId: demoId, seat: 1 },
    ]);
    await raw
      .update(schema.chats)
      .set({ lastMessageAt: poolCreatedTs })
      .where(eq(schema.chats.id, linaChat));

    // 5) Live chess: nora → demo, demo (Black, seat 1) to move. Five plies of
    //    the Italian Game, played through the engine like every other seed, so
    //    the position — castling rights intact, no piece hanging, a real
    //    development race to play — is one chess could have produced. Demo
    //    holds seat 1 here on purpose: the board tips toward its viewer, and
    //    the demo should ship showing both orientations rather than only the
    //    one the author was looking at.
    const noraId = ids.get("nora")!;
    const noraChat = chatIds.get("nora")!;
    const chessId = randomUUID();
    let chessState = chess.initialState();
    for (const move of ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"]) {
      const from = (8 - Number(move[1])) * 8 + "abcdefgh".indexOf(move[0]);
      const to = (8 - Number(move[3])) * 8 + "abcdefgh".indexOf(move[2]);
      const played = chess.applyMove(chessState, { from, to }, chessState.turn);
      if (!played.ok) throw new Error(`demo chess seed played an illegal move (${move}: ${played.reason})`);
      chessState = played.state;
    }
    if (chessState.turn !== 1) throw new Error("demo chess seed must leave the demo user on move");
    const chessCreatedTs = new Date(now - 42 * 60_000);
    const chessStartedTs = new Date(now - 41 * 60_000);
    const chessUpdatedTs = new Date(now - 4 * 60_000); // nora's Bc4
    const [chessMsg] = await raw
      .insert(schema.messages)
      .values({ chatId: noraChat, senderId: noraId, createdAt: chessCreatedTs, ...card(chessId, chess) })
      .returning({ id: schema.messages.id });
    await raw.insert(schema.games).values({
      id: chessId,
      chatId: noraChat,
      kind: chess.kind,
      status: "active",
      state: chessState as any,
      moveCount: chessState.moves.length,
      createdBy: noraId,
      turnUserId: demoId,
      winnerUserId: null,
      challengeMessageId: chessMsg.id,
      expiresAt: null,
      startedAt: chessStartedTs,
      finishedAt: null,
      createdAt: chessCreatedTs,
      updatedAt: chessUpdatedTs,
    });
    await raw.insert(schema.gamePlayers).values([
      { gameId: chessId, userId: noraId, seat: 0 },
      { gameId: chessId, userId: demoId, seat: 1 },
    ]);
    await raw
      .update(schema.chats)
      .set({ lastMessageAt: chessCreatedTs })
      .where(eq(schema.chats.id, noraChat));

    // 6) Live Hokm duel: kenji → demo, caught in the phase only the two-player
    //    game has. Trump is called, both players have discarded, and the stock
    //    is being drawn one card at a time with the demo user looking at the
    //    offer — keep it or throw it and take the next. Everything is played
    //    through the engine from a fixed seed, so the demo opens on the same
    //    table every time.
    const hokmChat = kenjiChat;
    const hokmId = randomUUID();
    let duel = hokm2.initialState(20260918);
    const apply = (state: typeof duel, move: Parameters<typeof hokm2.applyMove>[1], seat: Seat) => {
      const played = hokm2.applyMove(state, move, seat);
      if (!played.ok) throw new Error(`demo hokm seed played an illegal move (${played.reason})`);
      return played.state;
    };
    // The hâkem names a trump, then throws their three weakest; the defender
    // throws two. "Weakest" = lowest ranks, which is what a player discarding
    // blind would keep out of their hand.
    const weakest = (hand: { suit: number; rank: number }[], n: number) =>
      [...hand].sort((a, b) => a.rank - b.rank).slice(0, n) as typeof duel.hands[number];
    duel = apply(duel, { action: "trump", suit: 3 }, duel.hakem);
    duel = apply(duel, { action: "discard", cards: weakest(duel.hands[duel.hakem], 3) }, duel.hakem);
    const foe = (1 - duel.hakem) as 0 | 1;
    duel = apply(duel, { action: "discard", cards: weakest(duel.hands[foe], 2) }, foe);
    // Draw until the offer is the demo user's to answer.
    let guard = 0;
    while (duel.phase === "draw" && duel.turn !== 1 && guard++ < 40) {
      duel = apply(duel, { action: duel.turn === duel.hakem ? "take" : "pass" }, duel.turn);
    }
    if (duel.phase !== "draw" || duel.turn !== 1) {
      throw new Error(`demo hokm seed must leave the demo user drawing (phase ${duel.phase}, turn ${duel.turn})`);
    }
    const hokmCreatedTs = new Date(now - 26 * 60_000);
    const hokmStartedTs = new Date(now - 25 * 60_000);
    const hokmUpdatedTs = new Date(now - 90_000);
    const [hokmMsg] = await raw
      .insert(schema.messages)
      .values({ chatId: hokmChat, senderId: kenjiId, createdAt: hokmCreatedTs, ...card(hokmId, hokm2) })
      .returning({ id: schema.messages.id });
    await raw.insert(schema.games).values({
      id: hokmId,
      chatId: hokmChat,
      kind: hokm2.kind,
      status: "active",
      state: duel as any,
      moveCount: duel.moves.length,
      createdBy: kenjiId,
      turnUserId: demoId,
      winnerUserId: null,
      challengeMessageId: hokmMsg.id,
      expiresAt: null,
      startedAt: hokmStartedTs,
      finishedAt: null,
      createdAt: hokmCreatedTs,
      updatedAt: hokmUpdatedTs,
    });
    await raw.insert(schema.gamePlayers).values([
      { gameId: hokmId, userId: kenjiId, seat: 0 },
      { gameId: hokmId, userId: demoId, seat: 1 },
    ]);
    await raw
      .update(schema.chats)
      .set({ lastMessageAt: hokmCreatedTs })
      .where(eq(schema.chats.id, hokmChat));

    // 7) UNO at the classic four-seat table: kenji, theo, `demo` and lina in
    //    the group chat a four-chair challenge provisions, mid-round with the
    //    demo user to move. It is the only seeded game with three opponents
    //    and the only one whose state hides cards from every seat at once, so
    //    the party path and the redaction both ship exercised. The round is
    //    played by the ENGINE from a fixed seed with one flat policy — first
    //    card that fits, otherwise draw and pass — which keeps the table short
    //    and deterministic: seven moves in, eight cards on the pile, and it is
    //    seat 2's turn.
    const unoId = randomUUID();
    const unoSeat = 2;
    let table = uno.initialState(20260919);
    const unoApply = (state: UnoState, move: Parameters<typeof uno.applyMove>[1]) => {
      const played = uno.applyMove(state, move, state.turn);
      if (!played.ok) throw new Error(`demo uno seed played an illegal move (${played.reason})`);
      return played.state;
    };
    const unoNext = (state: UnoState): Parameters<typeof uno.applyMove>[1] => {
      if (state.phase === "color") return { action: "color", color: 2 };
      const hand = state.hands[state.turn];
      const top = state.discard[state.discard.length - 1];
      const offered = state.drawn ? [state.drawn] : hand;
      const pick = offered.find((card) => unoMayPlay(hand, card, top, state.color));
      if (pick) {
        return pick.color === UNO_WILD_COLOR
          ? { action: "play", card: pick, color: (state.turn + 1) % 4 }
          : { action: "play", card: pick };
      }
      return state.drawn ? { action: "pass" } : { action: "draw" };
    };
    let unoGuard = 0;
    while (unoGuard++ < 60 && !table.result && !(table.turn === unoSeat && table.discard.length >= 4)) {
      table = unoApply(table, unoNext(table));
    }
    if (table.result || table.turn !== unoSeat || table.discard.length < 4) {
      throw new Error(
        `demo uno seed must leave the demo user on move (turn ${table.turn}, ${table.discard.length} cards played)`
      );
    }
    const unoCreatedTs = new Date(now - 18 * 60_000);
    const unoStartedTs = new Date(now - 17 * 60_000);
    const unoUpdatedTs = new Date(now - 4 * 60_000);
    const [unoChatRow] = await raw
      .insert(schema.chats)
      .values({ type: "group", name: "UNO match", createdBy: kenjiId })
      .returning({ id: schema.chats.id });
    const unoChat = unoChatRow.id;
    await raw.insert(schema.chatParticipants).values([
      { chatId: unoChat, userId: kenjiId, role: "owner" },
      { chatId: unoChat, userId: theoId, role: "member" },
      { chatId: unoChat, userId: demoId, role: "member" },
      { chatId: unoChat, userId: linaId, role: "member" },
    ]);
    const [unoMsg] = await raw
      .insert(schema.messages)
      .values({ chatId: unoChat, senderId: kenjiId, createdAt: unoCreatedTs, ...card(unoId, uno) })
      .returning({ id: schema.messages.id });
    await raw.insert(schema.games).values({
      id: unoId,
      chatId: unoChat,
      kind: uno.kind,
      status: "active",
      state: table as any,
      moveCount: table.moves.length,
      createdBy: kenjiId,
      turnUserId: demoId,
      winnerUserId: null,
      challengeMessageId: unoMsg.id,
      expiresAt: null,
      startedAt: unoStartedTs,
      finishedAt: null,
      createdAt: unoCreatedTs,
      updatedAt: unoUpdatedTs,
    });
    await raw.insert(schema.gamePlayers).values([
      { gameId: unoId, userId: kenjiId, seat: 0 },
      { gameId: unoId, userId: theoId, seat: 1 },
      { gameId: unoId, userId: demoId, seat: 2 },
      { gameId: unoId, userId: linaId, seat: 3 },
    ]);
    await raw
      .update(schema.chats)
      .set({ lastMessageAt: unoCreatedTs })
      .where(eq(schema.chats.id, unoChat));

    // 8) Backgammon: kenji → demo in the same DM the hokm duel uses, caught
    //    with the demo user ON THE BAR — a checker of theirs was just hit and
    //    put back where it has to come in through kenji's home board, which is
    //    the one rule in the library nothing else has. It is also the only
    //    seeded game nobody dealt: the position was rolled into existence from
    //    a fixed seed by the engine and one flat policy (a legal move picked by
    //    position in the list), so the same 28 moves land every time.
    const backgammonId = randomUUID();
    let board = backgammon.initialState(20260920);
    const play = (state: BackgammonState, move: Parameters<typeof backgammon.applyMove>[1]) => {
      const played = backgammon.applyMove(state, move, state.turn);
      if (!played.ok) throw new Error(`demo backgammon seed played an illegal move (${played.reason})`);
      return played.state;
    };
    let bgGuard = 0;
    while (
      bgGuard++ < 40 &&
      !board.result &&
      !(board.turn === 1 && board.bar[1] > 0 && board.moves.length >= 20)
    ) {
      const legal = backgammonLegalMoves(board, board.turn);
      const step = legal[(bgGuard * 7) % legal.length];
      board = play(
        board,
        legal.length === 0 ? { action: "pass" } : { action: "play", from: step.from, die: step.die }
      );
    }
    if (board.result || board.turn !== 1 || board.bar[1] === 0 || board.moves.length < 20) {
      throw new Error(
        `demo backgammon seed must leave the demo user entering from the bar (turn ${board.turn}, ` +
          `bar [${board.bar}], ${board.moves.length} moves)`
      );
    }
    const bgCreatedTs = new Date(now - 14 * 60_000);
    const bgStartedTs = new Date(now - 13 * 60_000);
    const bgUpdatedTs = new Date(now - 2 * 60_000);
    const [bgMsg] = await raw
      .insert(schema.messages)
      .values({ chatId: hokmChat, senderId: kenjiId, createdAt: bgCreatedTs, ...card(backgammonId, backgammon) })
      .returning({ id: schema.messages.id });
    await raw.insert(schema.games).values({
      id: backgammonId,
      chatId: hokmChat,
      kind: backgammon.kind,
      status: "active",
      state: board as any,
      moveCount: board.moves.length,
      createdBy: kenjiId,
      turnUserId: demoId,
      winnerUserId: null,
      challengeMessageId: bgMsg.id,
      expiresAt: null,
      startedAt: bgStartedTs,
      finishedAt: null,
      createdAt: bgCreatedTs,
      updatedAt: bgUpdatedTs,
    });
    await raw.insert(schema.gamePlayers).values([
      { gameId: backgammonId, userId: kenjiId, seat: 0 },
      { gameId: backgammonId, userId: demoId, seat: 1 },
    ]);
    await raw
      .update(schema.chats)
      .set({ lastMessageAt: bgCreatedTs })
      .where(eq(schema.chats.id, hokmChat));

    // 9) the UNO duel: mira → demo in her own DM, caught mid-round with the
    //    demo user to play. UNO ships TWICE (four chairs and two) and the demo
    //    should show both: the party table in the group chat proves the ring of
    //    four seats and the redaction that hides three hands at once, and this
    //    one proves the duel's own reading of Reverse — with two seats a
    //    Reverse is a SKIP, so it comes back to the player who played it — plus
    //    the row in the hub that names ONE opponent with no "+2" on it. Same
    //    engine, same deal, same flat policy: first card that fits, otherwise
    //    draw and pass.
    const duelUnoId = randomUUID();
    let cardDuel = uno2.initialState(20260921);
    const duelApply = (state: UnoState, move: Parameters<typeof uno2.applyMove>[1]) => {
      const played = uno2.applyMove(state, move, state.turn);
      if (!played.ok) throw new Error(`demo uno2 seed played an illegal move (${played.reason})`);
      return played.state;
    };
    const duelNext = (state: UnoState): Parameters<typeof uno2.applyMove>[1] => {
      if (state.phase === "color") return { action: "color", color: 1 };
      const hand = state.hands[state.turn];
      const top = state.discard[state.discard.length - 1];
      const offered = state.drawn ? [state.drawn] : hand;
      const pick = offered.find((card) => unoMayPlay(hand, card, top, state.color));
      if (pick) {
        return pick.color === UNO_WILD_COLOR
          ? { action: "play", card: pick, color: (state.turn + 1) % 2 }
          : { action: "play", card: pick };
      }
      return state.drawn ? { action: "pass" } : { action: "draw" };
    };
    let duelGuard = 0;
    while (duelGuard++ < 60 && !cardDuel.result && !(cardDuel.turn === 1 && cardDuel.discard.length >= 5)) {
      cardDuel = duelApply(cardDuel, duelNext(cardDuel));
    }
    if (cardDuel.result || cardDuel.turn !== 1 || cardDuel.discard.length < 5) {
      throw new Error(
        `demo uno2 seed must leave the demo user on move (turn ${cardDuel.turn}, ${cardDuel.discard.length} cards played)`
      );
    }
    const uno2CreatedTs = new Date(now - 9 * 60_000);
    const uno2StartedTs = new Date(now - 8 * 60_000);
    const uno2UpdatedTs = new Date(now - 3 * 60_000);
    const [uno2Msg] = await raw
      .insert(schema.messages)
      .values({ chatId: miraChat, senderId: miraId, createdAt: uno2CreatedTs, ...card(duelUnoId, uno2) })
      .returning({ id: schema.messages.id });
    await raw.insert(schema.games).values({
      id: duelUnoId,
      chatId: miraChat,
      kind: uno2.kind,
      status: "active",
      state: cardDuel as any,
      moveCount: cardDuel.moves.length,
      createdBy: miraId,
      turnUserId: demoId,
      winnerUserId: null,
      challengeMessageId: uno2Msg.id,
      expiresAt: null,
      startedAt: uno2StartedTs,
      finishedAt: null,
      createdAt: uno2CreatedTs,
      updatedAt: uno2UpdatedTs,
    });
    await raw.insert(schema.gamePlayers).values([
      { gameId: duelUnoId, userId: miraId, seat: 0 },
      { gameId: duelUnoId, userId: demoId, seat: 1 },
    ]);
    await raw
      .update(schema.chats)
      .set({ lastMessageAt: uno2CreatedTs })
      .where(eq(schema.chats.id, miraChat));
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

  return raw;
}
