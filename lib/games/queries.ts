import { appendReplay, withoutReplay } from "@/lib/games/replay-log";
import { and, desc, eq, inArray, lt, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { randomUUID } from "crypto";
import type { Db } from "@/lib/db";
import { gamePlayers, games, messages, users } from "@/db/schema";
import { logger } from "@/lib/log";
import { notifyChat } from "@/lib/realtime";
import {
  createGroupChat,
  canInteractWithUser,
  createDirectChat,
  createMessage,
  findDirectChat,
  findMessageByClientKey,
  mayPostInChat,
  userExists,
} from "@/lib/queries";
import type { MessageRow } from "@/lib/chat-format";
import { engineFor } from "@/lib/games";
import { botFor } from "@/lib/games/ai";
import {
  BOT_EMAIL,
  BOT_LABEL,
  BOT_USERNAME,
  BOT_USER_ID,
  isBotUser,
  type BotMode,
} from "@/lib/games/bot";
import {
  GAME_INVITE_TTL_MS,
  GAME_STALE_ABANDON_MS,
  otherSeat,
  seatRangeOf,
  type GameStatus,
  type Seat,
  type StateEnvelope,
} from "@/lib/games/types";

/**
 * The games data layer — every read and write a game route may perform, here
 * rather than in the handlers, for the reason lib/api.ts states for the rest of
 * the app: this is the layer scripts/verify.ts can execute against a real
 * Postgres (PGlite), and a route that holds logic holds logic nobody can test
 * without a browser.
 *
 * ── THE THREE RULES THIS MODULE LIVES BY ────────────────────────────────────
 *
 * 1. EVERY state transition is ONE conditional UPDATE (compare-and-swap), never
 *    a read-modify-write: the Neon HTTP driver has no transactions, so two
 *    statements can partially apply and two racing requests can both "win" a
 *    check. The CAS pattern — `UPDATE … WHERE id=$1 AND move_count=$expected AND
 *    status='active' AND turn_user_id=$caller RETURNING *` — makes the check and
 *    the write atomic by being a single statement; zero rows returned IS the
 *    conflict answer (the routes translate it to 409).
 *
 * 2. MEMBERSHIP IS SQL. A game is readable only through a game_players row for
 *    the caller, and a non-member and a nonexistent game answer identically
 *    (null → the route's 404), so the table cannot be walked as an id oracle.
 *    This mirrors the chat_participants join that authorizes the event stream.
 *
 * 3. NOTIFICATIONS LIVE HERE, not in routes. Every flip (a move, an accept, a
 *    lazy expiry) ends in notifyChat(…, "game", {gameId}) before returning, so
 *    no route can forget the frame — and the lazy expiries, which happen inside
 *    READS, notify too, because a card on the other player's screen has to
 *    learn the invite died.
 *
 * ENGINES OWN RULES; THIS FILE OWNS SESSIONS. Nothing here knows what a board
 * looks like: legality is engine.applyMove, the outcome is state.result, and
 * this module only translates between seats and user ids and guards the
 * lifecycle. That separation is what makes "adding a game must not touch
 * infrastructure" mechanically true.
 */

/* ── View types (the wire shapes; timestamps are ISO strings like MessageRow) ─ */

export type GamePlayerInfo = {
  userId: string;
  seat: number;
  name: string | null;
  displayName: string | null;
  username: string;
  image: string | null;
};

export type GameView = {
  id: string;
  kind: string;
  status: GameStatus;
  /** Engine-owned; opaque to everything but the board component and the engine. */
  state: Record<string, unknown>;
  moveCount: number;
  /** The viewer's seat; the board renders itself from this, never from a guess. */
  yourSeat: Seat | null;
  turnSeat: Seat | null;
  winnerSeat: Seat | null;
  /** Who sent the invite — the card says "You challenged" vs "…challenged you". */
  createdBySeat: Seat | null;
  players: GamePlayerInfo[];
  chatId: string;
  challengeMessageId: string | null;
  rematchOf: string | null;
  /** Set once a rematch of THIS game exists, so the button becomes "Rematch sent". */
  rematchId: string | null;
  /**
   * The computer's difficulty on a bot game ('easy' | 'medium' | 'hard' |
   * 'impossible'); null on human games. A display fact for the board header —
   * the play path keys off the opponent's user id, never this field.
   */
  aiMode: string | null;
  /**
   * The host's engine-validated settings (map, mode, house rules) — null on
   * every kind that declares no configSchema. Engine-shaped, infra-opaque:
   * surfaces may render it (a map chip, a mode line) but must never decide
   * anything from it the engine would not also decide.
   */
  config: Record<string, unknown> | null;
  expiresAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** A hub row: everything a list needs, and no board state (lists stay light). */
export type GameSummary = {
  id: string;
  kind: string;
  status: GameStatus;
  moveCount: number;
  yourSeat: Seat;
  yourTurn: boolean;
  invitedByYou: boolean;
  winnerSeat: Seat | null;
  chatId: string;
  /** How many chairs the session has: 2 for a duel, 4 for a party table. */
  playerCount: number;
  /** Whose turn it is, AS A SEAT. Null when nobody's (invite, finished). */
  turnSeat: Seat | null;
  /** The seat that created the session (the viewer's, on an invite they sent). */
  inviterSeat: Seat | null;
  /**
   * The representative other player — the lowest other seat at a four-seat
   * table. Null when the opponent's account was deleted (the row survives for
   * you). `playerCount` is what says there are more opponents than this one.
   */
  opponent: (Omit<GamePlayerInfo, "seat"> & { seat: Seat }) | null;
  /** 'easy' | 'medium' | 'hard' | 'impossible' when the opponent is the computer. */
  aiMode: string | null;
  /**
   * The host's engine-validated settings, column-sized so the hub can render
   * them WITHOUT reading state (hub rows stay light — the two-table model).
   */
  config: Record<string, unknown> | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

export type GameStats = {
  played: number;
  wins: number;
  losses: number;
  draws: number;
};

function iso(date: Date | null | undefined): string | null {
  return date ? date.toISOString() : null;
}

/*
 * The jsonb boundary, in exactly two functions. The column speaks
 * Record<string, unknown> (the schema's generic metadata type); the engines
 * speak StateEnvelope and their own state types, which TypeScript will not
 * widen to an index signature (interfaces never carry an implicit one). These
 * casts are the single place the mismatch is acknowledged: toWire on every
 * write, fromWire on every read, and a fromWire of a malformed row degrades to
 * an empty envelope rather than throwing — the engine's applyMove then refuses
 * the move, which is the correct answer for a state it cannot understand.
 */
function toWire(state: StateEnvelope): Record<string, unknown> {
  return state as unknown as Record<string, unknown>;
}

function fromWire(raw: unknown): StateEnvelope {
  return (raw && typeof raw === "object" ? withoutReplay(raw as Record<string, unknown>) : { v: 0, result: null }) as unknown as StateEnvelope;
}

/* ── The one load every mutating path shares ─────────────────────────────── */

type GameRow = typeof games.$inferSelect;

type GameContext = {
  game: GameRow;
  mySeat: Seat;
  /** Both seats when the opponent still exists; one when their account is gone. */
  players: GamePlayerInfo[];
  opponent: { userId: string; seat: Seat } | null;
};

/**
 * Load one game FOR one user: the row, the caller's seat, and both players'
 * identities — a single joined select (games ⋈ my seat ⋈ the other seat ⋈ both
 * user rows), so the hot move path stays at its budgeted ~5 statements.
 *
 * Null means "not a member OR not a game" — deliberately indistinguishable;
 * the route answers both with the same 404.
 */
export async function loadGameContext(
  db: Db,
  gameId: string,
  userId: string
): Promise<GameContext | null> {
  const oppPlayers = alias(gamePlayers, "opp_players");
  const meUser = alias(users, "me_user");
  const oppUser = alias(users, "opp_user");

  const [row] = await db
    .select({
      game: games,
      mySeat: gamePlayers.seat,
      oppUserId: oppPlayers.userId,
      oppSeat: oppPlayers.seat,
      meName: meUser.name,
      meDisplayName: meUser.displayName,
      meUsername: meUser.username,
      meImage: meUser.image,
      oppName: oppUser.name,
      oppDisplayName: oppUser.displayName,
      oppUsername: oppUser.username,
      oppImage: oppUser.image,
    })
    .from(games)
    .innerJoin(
      gamePlayers,
      and(eq(gamePlayers.gameId, games.id), eq(gamePlayers.userId, userId))
    )
    .leftJoin(
      oppPlayers,
      and(eq(oppPlayers.gameId, games.id), ne(oppPlayers.userId, userId))
    )
    .leftJoin(meUser, eq(meUser.id, userId))
    .leftJoin(oppUser, eq(oppUser.id, oppPlayers.userId))
    .where(eq(games.id, gameId))
    .limit(1);

  if (!row) return null;

  const players: GamePlayerInfo[] = [
    {
      userId,
      seat: row.mySeat,
      name: row.meName ?? null,
      displayName: row.meDisplayName ?? null,
      username: row.meUsername ?? "",
      image: row.meImage ?? null,
    },
  ];
  let opponent: { userId: string; seat: Seat } | null = null;
  if (row.oppUserId && row.oppSeat !== null) {
    opponent = { userId: row.oppUserId, seat: row.oppSeat as Seat };
    players.push({
      userId: row.oppUserId,
      seat: row.oppSeat,
      name: row.oppName ?? null,
      displayName: row.oppDisplayName ?? null,
      username: row.oppUsername ?? "",
      image: row.oppImage ?? null,
    });
  }
  // Party games have more than one opponent. Keep the two-player joined read
  // above for the hot path, and hydrate a bigger table in one bounded query.
  // HOW BIG is the engine's answer (`seats`, normalized through seatRangeOf),
  // not a kind name in this file.
  if (seatRangeOf(engineFor(row.game.kind)).max > 2) {
    const party = await db
      .select({ userId: gamePlayers.userId, seat: gamePlayers.seat, name: users.name, displayName: users.displayName, username: users.username, image: users.image })
      .from(gamePlayers)
      .leftJoin(users, eq(users.id, gamePlayers.userId))
      .where(eq(gamePlayers.gameId, gameId));
    players.length = 0;
    for (const p of party) players.push({ userId: p.userId, seat: p.seat, name: p.name ?? null, displayName: p.displayName ?? null, username: p.username ?? "", image: p.image ?? null });
    opponent = players.find((p) => p.userId !== userId) ? { userId: players.find((p) => p.userId !== userId)!.userId, seat: players.find((p) => p.userId !== userId)!.seat as Seat } : null;
  }
  players.sort((a, b) => a.seat - b.seat);

  return { game: row.game, mySeat: row.mySeat as Seat, players, opponent };
}

/* ── Lazy lifecycle: expiry is a READ side-effect, because there is no
      scheduler finer than daily on a Hobby deployment (docs/JOB_SCHEDULING.md).
      The cleanup sweep is the backstop for games nobody ever opens again. ── */

async function notifyGame(db: Db, chatId: string, gameId: string): Promise<void> {
  await notifyChat(db, chatId, "game", { gameId });
}

/**
 * Flip a row whose deadline has passed, and say so on the stream.
 *
 *   invited + past expires_at          → expired
 *   active  + no move for 30 days      → abandoned
 *   active  + opponent account deleted → abandoned (unplayable, not waiting)
 *
 * Each flip is one CAS UPDATE (`WHERE status=<what we read>`), so two readers
 * racing to expire the same invite produce one transition and one frame. The
 * post-flip row is re-read and returned; callers hydrate whatever comes back.
 */
async function applyLazyExpiry(db: Db, ctx: GameContext): Promise<GameRow> {
  const { game } = ctx;
  const now = new Date();

  if (game.status === "invited" && game.expiresAt && game.expiresAt <= now) {
    const [flipped] = await db
      .update(games)
      .set({ status: "expired", updatedAt: now })
      .where(and(eq(games.id, game.id), eq(games.status, "invited")))
      .returning();
    if (flipped) {
      await notifyGame(db, game.chatId, game.id);
      return flipped;
    }
  }

  if (game.status === "active") {
    const stale = game.updatedAt <= new Date(now.getTime() - GAME_STALE_ABANDON_MS);
    const unplayable = ctx.opponent === null;
    if (stale || unplayable) {
      const [flipped] = await db
        .update(games)
        .set({ status: "abandoned", turnUserId: null, finishedAt: now, updatedAt: now })
        .where(and(eq(games.id, game.id), eq(games.status, "active")))
        .returning();
      if (flipped) {
        if (stale) {
          logger.info("abandoned a stale game", { code: "game_abandoned", gameId: game.id });
        }
        await notifyGame(db, game.chatId, game.id);
        return flipped;
      }
    }
  }

  return game;
}

/* ── Hydration ────────────────────────────────────────────────────────────── */

function seatOfUser(players: GamePlayerInfo[], userId: string | null): Seat | null {
  if (!userId) return null;
  const found = players.find((p) => p.userId === userId);
  return found ? (found.seat as Seat) : null;
}

/**
 * The authoritative snapshot every game response carries — the poll-tally
 * pattern: the client paints from THIS, never from its optimistic copy, and a
 * 409's refetch lands on the same shape.
 *
 * The rematch lookup is the one conditional extra statement, and only for
 * terminal games, where the card's button needs to know whether a rematch was
 * already proposed (the rate limit bounds double-taps; this makes them visible).
 */
export async function hydrateGameView(
  db: Db,
  game: GameRow,
  viewerId: string,
  players: GamePlayerInfo[]
): Promise<GameView> {
  let rematchId: string | null = null;
  if (game.status !== "invited" && game.status !== "active") {
    const [rematch] = await db
      .select({ id: games.id })
      .from(games)
      .where(eq(games.rematchOf, game.id))
      .limit(1);
    rematchId = rematch?.id ?? null;
  }

  const rawState = (typeof game.state === "object" && game.state !== null
    ? game.state
    : {}) as Record<string, unknown>;
  // Hidden information stays in Postgres. The authoritative full state is what
  // the engine applies the next move against; what the browser gets is that
  // state through the ENGINE's own `redact` — it is the only code that knows
  // which fields are private (Hokm's hands, its undealt stock, the card on
  // offer to one drawer), and a viewer who is not seated at all sees the public
  // skeleton. Games of perfect information have no `redact` and pass through.
  const viewerSeat = seatOfUser(players, viewerId);
  const engine = engineFor(game.kind);
  const state = engine?.redact
    ? (engine.redact(fromWire(rawState), viewerSeat) as unknown as Record<string, unknown>)
    : withoutReplay(rawState);

  return {
    id: game.id,
    kind: game.kind,
    status: game.status as GameStatus,
    state,
    moveCount: game.moveCount,
    yourSeat: seatOfUser(players, viewerId),
    turnSeat: seatOfUser(players, game.turnUserId),
    winnerSeat: seatOfUser(players, game.winnerUserId),
    createdBySeat: seatOfUser(players, game.createdBy),
    players,
    chatId: game.chatId,
    challengeMessageId: game.challengeMessageId,
    rematchOf: game.rematchOf,
    rematchId,
    aiMode: game.aiMode ?? null,
    config: (game.config as Record<string, unknown> | null) ?? null,
    expiresAt: iso(game.expiresAt),
    startedAt: iso(game.startedAt),
    finishedAt: iso(game.finishedAt),
    createdAt: iso(game.createdAt) ?? new Date().toISOString(),
    updatedAt: iso(game.updatedAt) ?? new Date().toISOString(),
  };
}

/**
 * GET /api/games/[id]'s whole body: membership, lazy expiry, hydration.
 * Null for a non-member AND for a nonexistent id — the 404-parity rule.
 */
export async function gameViewForUser(
  db: Db,
  gameId: string,
  userId: string
): Promise<GameView | null> {
  const ctx = await loadGameContext(db, gameId, userId);
  if (!ctx) return null;
  const game = await applyLazyExpiry(db, ctx);
  return hydrateGameView(db, game, userId, ctx.players);
}

/* ── The computer opponent ───────────────────────────────────────────────── */
/**
 * The computer is a real user row with a FIXED id, so every existing path —
 * the games table's foreign keys, the name-joining reads, the hub lists, the
 * DM machinery — works with it and nothing learns a special case. Migration
 * 0041 creates the row, but it guards its own INSERT (a human who registered
 * the name first wins the name), so this on-demand ensure is the backstop: it
 * retries with a suffixed username and returns whether a usable row exists.
 * Idempotent and cheap — one guarded select, one guarded insert at worst.
 */
export async function ensureComputerUser(db: Db): Promise<boolean> {
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, BOT_USER_ID))
    .limit(1);
  if (existing) return true;

  // The two names the row may live under: the clean one, then a suffixed one
  // in case a human already owns 'matchat-computer'. (The email must be free
  // for the same reason; the suffixed candidate carries a suffixed email too.)
  const candidates = [
    { username: BOT_USERNAME, email: BOT_EMAIL },
    {
      username: `matchat-computer-${BOT_USER_ID.slice(0, 8)}`,
      email: `computer-${BOT_USER_ID.slice(0, 8)}@matchat.local`,
    },
  ];

  for (const candidate of candidates) {
    const [taken] = await db
      .select({ id: users.id })
      .from(users)
      .where(or(eq(users.username, candidate.username), eq(users.email, candidate.email)))
      .limit(1);
    if (taken) continue;
    try {
      await db.insert(users).values({
        id: BOT_USER_ID,
        email: candidate.email,
        username: candidate.username,
        name: BOT_LABEL,
        displayName: BOT_LABEL,
        emailVerified: true,
      });
    } catch {
      // Lost a race with another ensure (or the name landed between the
      // select and the insert): the final check below is the only truth.
    }
    const [landed] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, BOT_USER_ID))
      .limit(1);
    if (landed) return true;
  }
  return false;
}

/**
 * A bot game is never left waiting on the bot. This is the ONE place the
 * computer consents and plays:
 *
 *   1. CONSENT — an 'invited' bot game accepts itself immediately (the bot is
 *      always willing; its consent is the deployment, not a person). The CAS
 *      is the accept's exact shape, so a challenge that raced a decline or an
 *      expiry answers the truth instead of double-starting.
 *   2. PLAY — any turn that lands on the bot is answered in place, one
 *      conditional UPDATE per move with the move path's exact WHERE clause
 *      (id + move_count + status + turn_user_id). Zero rows means the position
 *      moved under us — a race, or a human's move that already ended the game
 *      while this request was in flight — and the answer is to stop and let
 *      the read path report the truth, never to keep writing.
 *
 * The guard bounds consecutive bot moves (a normal bot game plays at most one
 * per human request; the guard is for a kind that keeps the turn, and against
 * a pathological engine that returns moves from a finished position).
 */
const BOT_MOVE_GUARD = 32;

async function playBotGame(
  db: Db,
  game: GameRow,
  players: GamePlayerInfo[],
  chatId: string
): Promise<GameRow> {
  const bot = players.find((p) => isBotUser(p.userId));
  if (!bot) return game;
  const engine = engineFor(game.kind);
  const strategy = botFor(game.kind);
  if (!engine || !strategy) return game;
  const mode: BotMode = (game.aiMode as BotMode | null) ?? "medium";

  let current = game;

  // 1. Consent: accept the invite as the bot (the accept CAS, bot-flavoured).
  if (current.status === "invited") {
    const openingSeat = engine.seatOf(fromWire(current.state));
    const first = openingSeat === null ? null : players.find((p) => p.seat === openingSeat);
    if (!first) return current;
    const now = new Date();
    const [accepted] = await db
      .update(games)
      .set({
        status: "active",
        turnUserId: first.userId,
        expiresAt: null,
        startedAt: now,
        updatedAt: now,
      })
      .where(and(eq(games.id, current.id), eq(games.status, "invited")))
      .returning();
    if (!accepted) return current;
    current = accepted;
    await notifyGame(db, chatId, current.id);
  }

  if (current.status !== "active") return current;

  // 2. Answer every turn that lands on the bot.
  for (let step = 0; step < BOT_MOVE_GUARD; step++) {
    if (current.status !== "active") break;
    if (current.turnUserId !== bot.userId) break;

    const state = fromWire(current.state);
    if (engine.seatOf(state) !== bot.seat) break;

    const move = strategy.chooseMove(state, bot.seat, mode);
    if (move === null) {
      // The engine says no legal move exists — the position decided the game;
      // the human's next read finishes it (or the game is already done).
      logger.info("the computer had no legal move; the position stands", {
        code: "game_bot_stalemate",
        gameId: current.id,
        kind: game.kind,
      });
      break;
    }

    const applied = engine.applyMove(state, move, bot.seat);
    if (!applied.ok) {
      // A bot move its own engine refuses is a bug in the bot, not a race:
      // log loudly and stop so the caller still returns the position's truth.
      logger.error("the computer's move was refused by its own engine", undefined, {
        code: "game_bot_illegal",
        gameId: current.id,
        kind: game.kind,
        mode,
      });
      break;
    }

    const serialized = JSON.stringify(applied.state);
    if (serialized.length > engine.maxStateBytes) {
      logger.error("engine produced an over-budget state; bot move refused", undefined, {
        code: "game_state_oversize",
        gameId: current.id,
        kind: game.kind,
        bytes: serialized.length,
      });
      break;
    }

    const winnerUserId =
      applied.finished && applied.winnerSeat !== null
        ? (players.find((p) => p.seat === applied.winnerSeat)?.userId ?? null)
        : null;
    const nextSeat = applied.finished ? null : engine.seatOf(applied.state);
    const nextTurnUserId =
      nextSeat === null ? null : (players.find((p) => p.seat === nextSeat)?.userId ?? null);
    if (!applied.finished && !nextTurnUserId) break;

    const now = new Date();
    const [moved] = await db
      .update(games)
      .set({
        state: appendReplay(current.state as Record<string, unknown>, applied.state, current.moveCount, { seat: bot.seat, move }),
        moveCount: sql`${games.moveCount} + 1`,
        turnUserId: nextTurnUserId,
        winnerUserId,
        status: applied.finished ? "finished" : "active",
        finishedAt: applied.finished ? now : null,
        updatedAt: now,
      })
      .where(
        and(
          eq(games.id, current.id),
          eq(games.moveCount, current.moveCount),
          eq(games.status, "active"),
          eq(games.turnUserId, bot.userId)
        )
      )
      .returning();
    if (!moved) break;
    current = moved;
    await notifyGame(db, chatId, current.id);
    if (applied.finished) break;
  }

  return current;
}

/* ── Challenge ────────────────────────────────────────────────────────────── */

export type ChallengeFailure =
  | { ok: false; reason: "self" | "no-user" | "blocked" | "blocked-by" | "unknown-kind" | "no-bot" | "config"; detail?: string };

export type ChallengeSuccess = {
  ok: true;
  chatId: string;
  message: MessageRow;
  view: GameView;
  /** True when this was a replayed clientKey — nothing was created. */
  existed: boolean;
};

/**
 * Create an invite: find-or-create the DM, mint the card message, then the game
 * rows — in createPollMessage's order, with its compensation. The message is
 * written FIRST because it is the row whose clientKey makes a retry idempotent;
 * if the game rows then fail, the card is soft-deleted (withdrawn) rather than
 * left announcing a game that does not exist. The HTTP driver has no
 * transaction, so this is the honest best available: a window where a withdrawn
 * card exists, and no window where a game exists without its card.
 *
 * The DM anchor means a challenge can never target a secret chat or a channel:
 * findDirectChat only ever returns type='direct' rows, and createDirectChat
 * only creates them.
 */
export async function createGameChallenge(
  db: Db,
  args: {
    challengerId: string;
    opponentId?: string;
    opponentIds?: string[];
    kind: string;
    /** The computer's difficulty — honored only when the opponent is the computer. */
    aiMode?: BotMode | null;
    /**
     * The host's raw settings object (map, mode, house rules). Untrusted
     * until the ENGINE's configSchema parses it — validated or refused below,
     * never trusted and never stored raw.
     */
    config?: unknown;
    clientKey?: string | null;
  }
): Promise<ChallengeSuccess | ChallengeFailure> {
  const engine = engineFor(args.kind);
  if (!engine) return { ok: false, reason: "unknown-kind" };
  const opponents = Array.from(new Set(args.opponentIds?.length ? args.opponentIds : args.opponentId ? [args.opponentId] : []));

  // The computer path: the opponent IS the fixed bot user. The engine must
  // actually have a bot for this kind (a kind the bot can't play refuses the
  // challenge up front, not mid-game), and a bot game must name a difficulty —
  // a bot with no difficulty is a challenge that would never be answered.
  const botOpponent = opponents.length === 1 && isBotUser(opponents[0]);
  const botMode: BotMode | null = botOpponent ? (args.aiMode ?? null) : null;
  if (botOpponent) {
    if (!botFor(args.kind)) return { ok: false, reason: "no-bot" };
    if (!botMode) return { ok: false, reason: "no-bot" };
  }
  // The engine says how many seats it fills, so a challenge names that many
  // opponents minus the challenger. Four-player Hokm needs three; every 1v1
  // kind needs one; a host-sized table (a kind whose seating is a RANGE, like
  // Estates' two-to-eight) accepts any count inside the range. Nothing here
  // has to know which kind is which — a fixed count is just a range of one.
  const seatRange = seatRangeOf(engine);
  if (
    opponents.length < seatRange.min - 1 ||
    opponents.length > seatRange.max - 1 ||
    opponents.some((id) => id === args.challengerId)
  )
    return { ok: false, reason: "self" };

  /**
   * The host's settings, the second place a client may send game input. The
   * move path has the same shape: the raw body is parsed by the ENGINE's own
   * schema, which is the only validator in the system. A kind that declares
   * no configSchema declares no settings — and a challenge carrying config
   * for one is REFUSED rather than silently dropped, because a host who
   * picked "Speed mode, double salary" and got classic would be playing a
   * different game than the one they configured, on a card that cannot say
   * so. The parsed value (never the raw body) is what the row stores and the
   * opening position reads.
   */
  let config: Record<string, unknown> | null = null;
  if (args.config !== undefined && args.config !== null) {
    if (!engine.configSchema) {
      return { ok: false, reason: "config", detail: "This game has no settings to configure." };
    }
    const parsedConfig = engine.configSchema.safeParse(args.config);
    if (!parsedConfig.success) {
      const first = parsedConfig.error.issues[0];
      return {
        ok: false,
        reason: "config",
        detail: first ? `${first.path.join(".") || "config"}: ${first.message}` : "invalid game settings",
      };
    }
    config = parsedConfig.data as Record<string, unknown>;
  }

  /**
   * The opening position is built BEFORE any chat, row or card exists. The
   * engine alone knows whether this config and THIS GUEST LIST agree (a duel
   * challenged with two opponents is a mistake a host can correct, not a
   * fault), and its only refusal channel is throwing — there is no
   * InitialStateResult in the contract. Caught here and answered as a config
   * refusal; answered anywhere later it would be an empty group chat, a card
   * with no game behind it, or a 500 with swept-up rows.
   */
  let openingState;
  try {
    openingState = engine.initialState(undefined, { config: config ?? undefined, seats: opponents.length + 1 });
  } catch (err) {
    return { ok: false, reason: "config", detail: err instanceof Error ? err.message : "invalid game settings" };
  }
  // The bot row may have been skipped by migration 0041's guard (a human owned
  // the name); create it on demand before the existence check below. If even
  // that fails, the check answers "no-user" — the bot simply isn't here yet.
  if (botOpponent) await ensureComputerUser(db);
  for (const opponentId of opponents) if (!(await userExists(db, opponentId))) return { ok: false, reason: "no-user" };

  // Blocking stops a new line of contact — a challenge is a ping, and the ping
  // is the harassment vector. (An EXISTING game is deliberately unaffected:
  // see respondToGame/applyGameMove, which check membership, not blocking.)
  for (const opponentId of opponents) {
    const interaction = await canInteractWithUser(db, args.challengerId, opponentId);
    if (interaction === "blocked") return { ok: false, reason: "blocked" };
    if (interaction === "blocked-by") return { ok: false, reason: "blocked-by" };
  }

  const chatId = opponents.length === 1
    ? ((await findDirectChat(db, args.challengerId, opponents[0])) ?? await createDirectChat(db, args.challengerId, opponents[0]))
    : await createGroupChat(db, args.challengerId, `${engine.label} match`, opponents);

  // Idempotent replay: the same clientKey in the same DM by the same sender
  // returns the game the first request made. The game id rides in the card's
  // metadata — reading it back is safe because the row is the CALLER's own sent
  // message (findMessageByClientKey is scoped to chat+sender), and it is not an
  // authorization decision: the view below re-checks membership like any read.
  if (args.clientKey) {
    const existing = await findMessageByClientKey(db, chatId, args.challengerId, args.clientKey);
    const existingGameId = readGameIdFromMetadata(existing);
    if (existing && existingGameId) {
      const view = await gameViewForUser(db, existingGameId, args.challengerId);
      if (view) return { ok: true, chatId, message: existing, view, existed: true };
    }
  }

  const gameId = randomUUID();
  const message = await createMessage(db, chatId, args.challengerId, null, {
    type: "game",
    clientKey: args.clientKey ?? null,
    // Snapshot in the music-share tradition: label and icon travel with the
    // card so an old invite still reads correctly if the engine is ever
    // retired, and chat-format never needs to import the registry.
    metadata: { game: { id: gameId, kind: engine.kind, label: engine.label, icon: engine.icon } },
  });

  try {
    await db.insert(games).values({
      id: gameId,
      chatId,
      kind: engine.kind,
      status: "invited",
      // The engine gets the table size that actually exists (its seating may
      // be a range) and the host's VALIDATED config — never the raw body —
      // so the opening position is built for the game everyone agreed to.
      state: toWire(openingState),
      moveCount: 0,
      createdBy: args.challengerId,
      challengeMessageId: message.id,
      // Null for human games; the difficulty for a bot game. Never a client
      // value on a non-bot game — botMode is null unless the opponent IS the
      // bot, so a forged aiMode in a human challenge is dropped here.
      aiMode: botMode,
      config,
      expiresAt: new Date(Date.now() + GAME_INVITE_TTL_MS),
    });
    await db.insert(gamePlayers).values([
      { gameId, userId: args.challengerId, seat: 0 },
      ...opponents.map((userId, index) => ({ gameId, userId, seat: index + 1 })),
    ]);
  } catch (err) {
    // Compensation, createPollMessage's exact shape: withdraw the card, log
    // loudly, and let the route answer 500 — the client's retry (same
    // clientKey) either replays a game that did land or creates a fresh one.
    await db
      .update(messages)
      .set({ deletedAt: new Date() })
      .where(eq(messages.id, message.id))
      .catch(() => {});
    await db.delete(games).where(eq(games.id, gameId)).catch(() => {});
    logger.error("game rows could not be written; the challenge card was withdrawn", err, {
      code: "game_write_failed",
    });
    throw err;
  }

  const ctx = await loadGameContext(db, gameId, args.challengerId);
  if (!ctx) throw new Error("Created game could not be read back");
  // The card message's own frame delivers the invite to the chat view; this one
  // delivers it to the opponent's hub lists (["games"]) — one transition, two
  // surfaces, one event each. Replays (existed path) already emitted theirs.
  await notifyGame(db, chatId, gameId);
  // A bot game consents and plays its opening in the SAME request: the bot
  // never has to accept, and it never parks a turn on itself. The returned
  // view is therefore already past the bot's first move (or finished, if the
  // position allowed an instant decision), so the client's first paint is the
  // position that is actually waiting on the human.
  const finalGame = botOpponent
    ? await playBotGame(db, ctx.game, ctx.players, chatId)
    : ctx.game;
  return {
    ok: true,
    chatId,
    message,
    view: await hydrateGameView(db, finalGame, args.challengerId, ctx.players),
    existed: false,
  };
}

/** The game id a card's server-built metadata carries (display-trust rules apply). */
export function readGameIdFromMetadata(message: MessageRow | null): string | null {
  if (!message || message.type !== "game") return null;
  const raw = (message.metadata as { game?: unknown } | null | undefined)?.game;
  if (!raw || typeof raw !== "object") return null;
  const id = (raw as { id?: unknown }).id;
  return typeof id === "string" ? id : null;
}

/* ── Respond (accept / decline) ───────────────────────────────────────────── */

export type RespondFailure = {
  ok: false;
  reason: "not-found" | "conflict" | "not-invited-party" | "expired" | "unknown-kind";
};

/**
 * Accept or decline an invite — one CAS each.
 *
 * WHO MAY DO WHAT: only the player who did NOT create the invite may accept
 * (self-acceptance would start a game the other side never consented to, and a
 * rematch swaps seats, so "the accepter" cannot be derived from the seat —
 * games.created_by is the fact). EITHER member may decline: for the invitee
 * that is a refusal, for the creator it is a withdrawal, and both are the same
 * terminal transition.
 *
 * Blocking is NOT re-checked here, on purpose: the invite was consented-to
 * contact when it was sent, and freezing in-flight games on a block would hand
 * out a griefing tool (block right before losing). New challenges are the
 * gated surface; a blocked pair's existing game plays out or dies by expiry.
 */
export async function respondToGame(
  db: Db,
  gameId: string,
  userId: string,
  action: "accept" | "decline"
): Promise<{ ok: true; view: GameView } | RespondFailure> {
  const ctx = await loadGameContext(db, gameId, userId);
  if (!ctx) return { ok: false, reason: "not-found" };

  const game = await applyLazyExpiry(db, ctx);
  if (game.status === "expired") return { ok: false, reason: "expired" };
  if (game.status !== "invited") return { ok: false, reason: "conflict" };

  if (action === "accept") {
    const engine = engineFor(game.kind);
    if (!engine) return { ok: false, reason: "unknown-kind" };
    if (!game.createdBy || game.createdBy === userId) {
      return { ok: false, reason: "not-invited-party" };
    }
    /**
     * Who opens comes from the ENGINE, not from a seat number.
     *
     * This used to be `players.find(p => p.seat === 0)`, which is right for
     * every kind whose opening position has no first player of its own — and
     * wrong the moment one does. Hokm deals: its opening position names a hâkem
     * chosen by flipping for an Ace, and that seat may not be 0. Writing seat 0
     * into `turn_user_id` then leaves the row pointing at a player the engine
     * will refuse ("not-your-turn") while the player the engine IS waiting for
     * is refused by the CAS ("conflict") — a game nobody can move, forever.
     * `seatOf` is the authority on whose turn it is; asking it costs one call
     * over the state that is already in hand.
     */
    const openingSeat = engine.seatOf(fromWire(game.state));
    if (openingSeat === null) return { ok: false, reason: "conflict" };
    const first = ctx.players.find((p) => p.seat === openingSeat);
    if (!first) return { ok: false, reason: "conflict" };

    const now = new Date();
    const [accepted] = await db
      .update(games)
      .set({
        status: "active",
        turnUserId: first.userId,
        expiresAt: null,
        startedAt: now,
        updatedAt: now,
      })
      .where(and(eq(games.id, gameId), eq(games.status, "invited")))
      .returning();
    if (!accepted) return { ok: false, reason: "conflict" };
    await notifyGame(db, game.chatId, gameId);
    return { ok: true, view: await hydrateGameView(db, accepted, userId, ctx.players) };
  }

  const now = new Date();
  const [declined] = await db
    .update(games)
    .set({ status: "declined", finishedAt: now, updatedAt: now })
    .where(and(eq(games.id, gameId), eq(games.status, "invited")))
    .returning();
  if (!declined) return { ok: false, reason: "conflict" };
  await notifyGame(db, game.chatId, gameId);
  return { ok: true, view: await hydrateGameView(db, declined, userId, ctx.players) };
}

/* ── The hot path ─────────────────────────────────────────────────────────── */

export type MoveFailure = {
  ok: false;
  /**
   * "invalid-move" → 400 (refetching will not help; `detail` says why).
   * "conflict"     → 409 (the game moved on; refetch and repaint).
   * "not-found"    → 404 (non-member and nonexistent, identically).
   */
  reason: "not-found" | "conflict" | "invalid-move";
  detail?: string;
};

/**
 * Apply ONE move: the compare-and-swap at the heart of the whole design.
 *
 * `rawMove` is whatever the request body was. It is parsed by the ENGINE's own
 * strict schema (unknown keys rejected — the body is the only game input a
 * client may send), applied by the ENGINE's own rules, and written by ONE
 * conditional UPDATE whose WHERE clause carries every fact that must hold at
 * write time: the version (move_count), the lifecycle (status='active'), and
 * the turn (turn_user_id=caller). Zero rows returned means one of them stopped
 * being true between the read and the write — a duplicate, a race, a replay, a
 * finished game — and the answer is the same 409 whichever it was.
 *
 * The winner column is written from the engine's verdict translated through
 * game_players; no caller-supplied value reaches it anywhere in this file.
 */
export async function applyGameMove(
  db: Db,
  gameId: string,
  userId: string,
  rawMove: unknown
): Promise<{ ok: true; view: GameView } | MoveFailure> {
  const ctx = await loadGameContext(db, gameId, userId);
  if (!ctx) return { ok: false, reason: "not-found" };

  const game = await applyLazyExpiry(db, ctx);
  if (game.status !== "active") return { ok: false, reason: "conflict" };
  if (game.turnUserId !== userId) return { ok: false, reason: "conflict" };

  const engine = engineFor(game.kind);
  if (!engine) return { ok: false, reason: "conflict" };

  const parsed = engine.moveSchema.safeParse(rawMove);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      reason: "invalid-move",
      detail: first ? `${first.path.join(".") || "move"}: ${first.message}` : "invalid move",
    };
  }

  const state = fromWire(game.state);
  const applied = engine.applyMove(state, parsed.data, ctx.mySeat);
  if (!applied.ok) {
    // Engine-level refusals split the same way the CAS does: a rules violation
    // is a 400, a lifecycle disagreement (game-over, not-your-turn — the column
    // said active but the state disagrees) is a 409-and-refetch.
    return applied.reason === "invalid-move"
      ? { ok: false, reason: "invalid-move", detail: "illegal move" }
      : { ok: false, reason: "conflict" };
  }

  const serialized = JSON.stringify(applied.state);
  if (serialized.length > engine.maxStateBytes) {
    // Unreachable through legal play; if it fires, it is a bug worth a log and
    // a refusal rather than a silently growing row.
    logger.error("engine produced an over-budget state; move refused", undefined, {
      code: "game_state_oversize",
      gameId,
      kind: game.kind,
      bytes: serialized.length,
    });
    return { ok: false, reason: "invalid-move", detail: "state limit" };
  }

  const winnerUserId =
    applied.finished && applied.winnerSeat !== null
      ? (ctx.players.find((p) => p.seat === applied.winnerSeat)?.userId ?? null)
      : null;
  // The ENGINE decides who plays next — hard-alternating kinds always answer
  // the other seat, but pool legally keeps the turn after a pot. Asking the
  // engine (rather than flipping seats here) is what lets the same query
  // serve both without learning either game's name.
  const nextSeat = applied.finished ? null : engine.seatOf(applied.state);
  const nextTurnUserId =
    nextSeat === null
      ? null
      : (ctx.players.find((p) => p.seat === nextSeat)?.userId ?? null);
  if (!applied.finished && !nextTurnUserId) {
    // The engine says someone plays next, but no player holds that seat:
    // the lazy expiry will abandon this game.
    return { ok: false, reason: "conflict" };
  }

  const now = new Date();
  const [moved] = await db
    .update(games)
    .set({
      state: appendReplay(game.state as Record<string, unknown>, applied.state, game.moveCount, { seat: ctx.mySeat, move: parsed.data }),
      moveCount: sql`${games.moveCount} + 1`,
      turnUserId: nextTurnUserId,
      winnerUserId,
      status: applied.finished ? "finished" : "active",
      finishedAt: applied.finished ? now : null,
      updatedAt: now,
    })
    .where(
      and(
        eq(games.id, gameId),
        eq(games.moveCount, game.moveCount),
        eq(games.status, "active"),
        eq(games.turnUserId, userId)
      )
    )
    .returning();
  if (!moved) return { ok: false, reason: "conflict" };

  await notifyGame(db, game.chatId, gameId);
  // The computer's reply, in the SAME request: a move that leaves the bot to
  // move is answered before this response goes out, so the human's view never
  // paints a "the bot is thinking" state that would have to be reconciled by a
  // second poll (the No-Polling Rule), and the bot can never sit on turn while
  // a human waits. A human game is a no-op through this call (no bot player);
  // a finished game is a no-op (status guard).
  const finalGame = await playBotGame(db, moved, ctx.players, game.chatId);
  return { ok: true, view: await hydrateGameView(db, finalGame, userId, ctx.players) };
}

/* ── Resign ───────────────────────────────────────────────────────────────── */

/**
 * Concede an active game. Infrastructure, not a kind: `result` is part of the
 * state envelope, so writing {winner: other seat, reason:"resign"} needs no
 * engine knowledge — which is why resign ships with the FIRST game instead of
 * waiting for chess to want it.
 *
 * Legal on either player's turn (you may concede while waiting), never on a
 * terminal game. move_count is NOT incremented — a resign is not a board move —
 * but the CAS still carries it as the version, so a resign racing a move
 * resolves to exactly one winner of the race.
 */
export async function resignGame(
  db: Db,
  gameId: string,
  userId: string
): Promise<{ ok: true; view: GameView } | { ok: false; reason: "not-found" | "conflict" }> {
  const ctx = await loadGameContext(db, gameId, userId);
  if (!ctx) return { ok: false, reason: "not-found" };

  const game = await applyLazyExpiry(db, ctx);
  if (game.status !== "active") return { ok: false, reason: "conflict" };
  if (!ctx.opponent) return { ok: false, reason: "conflict" };

  const engine = engineFor(game.kind);
  const wire = fromWire(game.state);

  /**
   * The engine's own concession, when it has one. "Resign" is 2-side logic —
   * finish the game, hand it to the other side — which is wrong for a table
   * where a seat's exit should leave the game RUNNING (one of six Estates
   * players going bankrupt; their table plays on). An engine that declares
   * `concede` owns that verdict: it eliminates the seat inside its own rules
   * (assets, pending offers, the whole of it is kind knowledge), and answers
   * either "continue" — the write is exactly a move's: fresh state, bumped
   * move_count, the turn re-derived through seatOf, one CAS — or "finished",
   * when the exit leaves one side standing. A kind without the hook takes the
   * default path below, byte-for-byte the behavior it always had.
   */
  if (engine?.concede) {
    const conceded = engine.concede(wire, ctx.mySeat);
    if (!conceded.ok) return { ok: false, reason: "conflict" };

    const winnerUserId =
      conceded.finished && conceded.winnerSeat !== null
        ? (ctx.players.find((p) => p.seat === conceded.winnerSeat)?.userId ?? null)
        : null;
    const nextSeat = conceded.finished ? null : engine.seatOf(conceded.state);
    const nextTurnUserId =
      nextSeat === null
        ? null
        : (ctx.players.find((p) => p.seat === nextSeat)?.userId ?? null);
    if (!conceded.finished && !nextTurnUserId) return { ok: false, reason: "conflict" };

    const now = new Date();
    const [done] = await db
      .update(games)
      .set({
        state: appendReplay(game.state as Record<string, unknown>, conceded.state, game.moveCount, { seat: ctx.mySeat, concede: true }),
        moveCount: sql`${games.moveCount} + 1`,
        turnUserId: nextTurnUserId,
        winnerUserId,
        status: conceded.finished ? "finished" : "active",
        finishedAt: conceded.finished ? now : null,
        updatedAt: now,
      })
      .where(
        and(
          eq(games.id, gameId),
          eq(games.moveCount, game.moveCount),
          eq(games.status, "active")
        )
      )
      .returning();
    if (!done) return { ok: false, reason: "conflict" };

    await notifyGame(db, game.chatId, gameId);
    return { ok: true, view: await hydrateGameView(db, done, userId, ctx.players) };
  }

  const state = (typeof game.state === "object" && game.state !== null
    ? game.state
    : {}) as Record<string, unknown>;
  /**
   * Conceding hands the game to the other SIDE. For two players that is the
   * other seat, which is what this used to assume; on a four-seat table the
   * "other player" in the context can be your own PARTNER, so the win has to be
   * awarded by side — and which seats share a side is the engine's business,
   * not this file's.
   */
  const sideOf = engine?.sideOf ?? ((_state: typeof wire, seat: Seat) => seat);
  const mySide = sideOf(wire, ctx.mySeat);
  const winner =
    ctx.players.find((p) => p.seat !== ctx.mySeat && sideOf(wire, p.seat as Seat) !== mySide) ??
    ctx.players.find((p) => p.seat === otherSeat(ctx.mySeat));
  if (!winner) return { ok: false, reason: "conflict" };
  const resigned = {
    ...state,
    result: { winner: winner.seat as Seat, reason: "resign" },
  };

  const now = new Date();
  const [done] = await db
    .update(games)
    .set({
      state: resigned,
      status: "finished",
      winnerUserId: winner.userId,
      turnUserId: null,
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(games.id, gameId),
        eq(games.moveCount, game.moveCount),
        eq(games.status, "active")
      )
    )
    .returning();
  if (!done) return { ok: false, reason: "conflict" };

  await notifyGame(db, game.chatId, gameId);
  return { ok: true, view: await hydrateGameView(db, done, userId, ctx.players) };
}

/* ── Rematch ──────────────────────────────────────────────────────────────── */

export type RematchFailure = {
  ok: false;
  /**
   * `blocked`/`blocked-by` are here because a rematch WRITES A MESSAGE: the new
   * card lands in the DM and pushes to the other phone, which is exactly the
   * ping the block was drawn to stop. The challenge path already refused on the
   * same relation; leaving rematch ungated meant "Play again" on an old game
   * was a way to talk to someone you had blocked (or who had blocked you) —
   * a message the send route would have rejected, arriving through a door that
   * never asked.
   */
  reason: "not-found" | "conflict" | "unknown-kind" | "blocked" | "blocked-by";
};

/**
 * Propose a rematch of a FINISHED game: a new invite (never an auto-start —
 * the opponent may have walked away, and consent is the same consent), in the
 * same DM, with the seats ROTATED so the first move alternates without any RNG
 * (an engine that deals, like Hokm, chooses its own opener instead). Either
 * player may propose; the other accepts. The chain lives on the
 * new row's rematch_of, and the old row's view grows a rematchId so the card's
 * button can say "Rematch sent".
 */
export async function rematchGame(
  db: Db,
  gameId: string,
  userId: string,
  clientKey?: string | null
): Promise<
  | { ok: true; chatId: string; message: MessageRow; view: GameView; existed: boolean }
  | RematchFailure
> {
  const ctx = await loadGameContext(db, gameId, userId);
  if (!ctx) return { ok: false, reason: "not-found" };
  const game = await applyLazyExpiry(db, ctx);
  if (game.status !== "finished") return { ok: false, reason: "conflict" };

  const engine = engineFor(game.kind);
  if (!engine) return { ok: false, reason: "unknown-kind" };
  if (!ctx.opponent) return { ok: false, reason: "conflict" };

  const chatId = game.chatId;

  // The SAME gate every other route that creates a message goes through
  // (POST /api/messages, POST /api/chats/[id]/polls): if you cannot post in
  // this chat, you cannot drop a game card into it either — and the block may
  // well have been drawn after the game this rematch continues was finished.
  // An EXISTING game stays playable through a block (the reason the challenge
  // check and this one are two different checks); what is refused is opening a
  // NEW line of contact, which is what a rematch is.
  const post = await mayPostInChat(db, chatId, userId);
  if (post === "blocked") return { ok: false, reason: "blocked" };
  if (post === "blocked-by") return { ok: false, reason: "blocked-by" };
  if (post !== "ok") return { ok: false, reason: "conflict" };

  // Idempotent replay, same mechanism as the challenge: the clientKey scopes to
  // (chat, sender), and the new card is the message that carries it.
  if (clientKey) {
    const existing = await findMessageByClientKey(db, chatId, userId, clientKey);
    const existingGameId = readGameIdFromMetadata(existing);
    if (existing && existingGameId && existingGameId !== gameId) {
      const view = await gameViewForUser(db, existingGameId, userId);
      if (view && view.rematchOf === gameId) {
        return { ok: true, chatId, message: existing, view, existed: true };
      }
    }
  }

  // Inherited config + inherited table size: this succeeded once, so a
  // refusal is a state disagreement (the kind retired the combination), not
  // user input — and it is still answered before any card exists.
  let rematchState;
  try {
    rematchState = engine.initialState(undefined, {
      config: (game.config as Record<string, unknown> | null) ?? undefined,
      seats: ctx.players.length,
    });
  } catch {
    return { ok: false, reason: "conflict" };
  }

  const newGameId = randomUUID();
  const message = await createMessage(db, chatId, userId, null, {
    type: "game",
    clientKey: clientKey ?? null,
    metadata: { game: { id: newGameId, kind: engine.kind, label: engine.label, icon: engine.icon } },
  });

  // Seats ROTATE one place up the table, so whoever opened last time does not
  // open this time. For two players a rotation IS the swap; the old
  // `seat === 0 ? 1 : 0` was that swap hard-coded, and on a four-seat table it
  // sends seats 2 and 3 to seat 0 as well — three players claiming one chair,
  // which the players table refuses.
  const seatCount = ctx.players.length || 2;
  const swapped = ctx.players.map((p) => ({
    userId: p.userId,
    seat: ((p.seat + 1) % seatCount) as Seat,
  }));

  try {
    await db.insert(games).values({
      id: newGameId,
      chatId,
      kind: game.kind,
      status: "invited",
      // Same table, same settings, fresh position: the config and the seat
      // count come from the FINISHED row (the ai_mode inheritance rule —
      // "Play again" re-plays the game everyone agreed to; the request does
      // not get to re-choose them).
      state: toWire(rematchState),
      moveCount: 0,
      createdBy: userId,
      challengeMessageId: message.id,
      rematchOf: gameId,
      // A rematch of a bot game is the same bot at the same difficulty —
      // inherited, never re-chosen by the client (the column came from the
      // previous game's own write, not from this request's body).
      aiMode: game.aiMode,
      config: (game.config as Record<string, unknown> | null) ?? null,
      expiresAt: new Date(Date.now() + GAME_INVITE_TTL_MS),
    });
    await db.insert(gamePlayers).values(
      swapped.map((p) => ({ gameId: newGameId, userId: p.userId, seat: p.seat }))
    );
  } catch (err) {
    await db
      .update(messages)
      .set({ deletedAt: new Date() })
      .where(eq(messages.id, message.id))
      .catch(() => {});
    await db.delete(games).where(eq(games.id, newGameId)).catch(() => {});
    logger.error("rematch rows could not be written; the card was withdrawn", err, {
      code: "game_rematch_failed",
    });
    throw err;
  }

  await notifyGame(db, chatId, newGameId);
  const newCtx = await loadGameContext(db, newGameId, userId);
  if (!newCtx) throw new Error("Created rematch could not be read back");
  // A bot rematch consents like a fresh bot game: the seats rotated, so if the
  // rotation landed the opening move on the bot, it is answered here too — the
  // proposer's response is never a bot game waiting on the bot.
  const finalGame = ctx.players.some((p) => isBotUser(p.userId))
    ? await playBotGame(db, newCtx.game, newCtx.players, chatId)
    : newCtx.game;
  return {
    ok: true,
    chatId,
    message,
    view: await hydrateGameView(db, finalGame, userId, newCtx.players),
    existed: false,
  };
}

/* ── Hub lists and stats ──────────────────────────────────────────────────── */

const LIVE_STATUSES: GameStatus[] = ["invited", "active"];
const HISTORY_STATUSES: GameStatus[] = ["finished", "declined", "expired", "abandoned"];
export const HISTORY_PAGE_SIZE = 25;

/**
 * The hub's "My games": every live session the caller is in, YOUR TURN FIRST
 * (the only ordering that matters — a game waiting on you is an errand, a game
 * waiting on them is scenery), then most recently updated. One joined select;
 * no board state; fetched on hub open and kept fresh by `game` frames, never
 * polled (the No-Polling Rule, docs/GAMES.md).
 */
export async function listMyGames(db: Db, userId: string): Promise<GameSummary[]> {
  return listGamesForUser(db, userId, LIVE_STATUSES, {
    yourTurnFirst: true,
    limit: 50,
  });
}

/**
 * Finished history, newest first, keyset-paged by (created_at, id) exactly like
 * the transcript reader — a page cursor, not an offset, so a deep list costs
 * the same as a shallow one.
 */
export async function listGameHistory(
  db: Db,
  userId: string,
  opts: { before?: Date | null; limit?: number } = {}
): Promise<GameSummary[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? HISTORY_PAGE_SIZE, 50));
  return listGamesForUser(db, userId, HISTORY_STATUSES, {
    limit,
    before: opts.before ?? null,
  });
}

async function listGamesForUser(
  db: Db,
  userId: string,
  statuses: GameStatus[],
  opts: { limit: number; yourTurnFirst?: boolean; before?: Date | null }
): Promise<GameSummary[]> {
  const oppPlayers = alias(gamePlayers, "opp_players_list");
  const oppUser = alias(users, "opp_user_list");

  const rows = await db
    .select({
      id: games.id,
      kind: games.kind,
      status: games.status,
      moveCount: games.moveCount,
      chatId: games.chatId,
      aiMode: games.aiMode,
      config: games.config,
      createdBy: games.createdBy,
      turnUserId: games.turnUserId,
      winnerUserId: games.winnerUserId,
      expiresAt: games.expiresAt,
      createdAt: games.createdAt,
      updatedAt: games.updatedAt,
      finishedAt: games.finishedAt,
      mySeat: gamePlayers.seat,
      oppUserId: oppPlayers.userId,
      oppSeat: oppPlayers.seat,
      oppName: oppUser.name,
      oppDisplayName: oppUser.displayName,
      oppUsername: oppUser.username,
      oppImage: oppUser.image,
    })
    .from(gamePlayers)
    .innerJoin(games, eq(games.id, gamePlayers.gameId))
    .leftJoin(
      oppPlayers,
      and(eq(oppPlayers.gameId, games.id), ne(oppPlayers.userId, userId))
    )
    .leftJoin(oppUser, eq(oppUser.id, oppPlayers.userId))
    .where(
      and(
        eq(gamePlayers.userId, userId),
        inArray(games.status, statuses),
        opts.before ? lt(games.createdAt, opts.before) : sql`true`
      )
    )
    .orderBy(
      ...(opts.yourTurnFirst
        ? [sql`case when ${games.turnUserId} = ${userId} then 0 else 1 end`]
        : []),
      desc(opts.yourTurnFirst ? games.updatedAt : games.createdAt),
      desc(games.id)
    )
    .limit(opts.limit);

  // A party game's opponent join fans ONE ROW OUT PER OTHER SEAT: a four-seat
  // table yields three rows for the same game, one per opponent. Collapse each
  // fan-out into a single summary: the representative opponent is the lowest
  // other seat (deterministic, and the row reads "vs {first opponent}" the way
  // a 1v1 row reads), and the winner is resolved THROUGH the fan-out itself —
  // it carries every opponent's seat, which the old single-join mapping lacked
  // and so called any winner that wasn't the one joined opponent a win for the
  // viewer.
  type OppInfo = {
    userId: string;
    seat: Seat;
    name: string | null;
    displayName: string | null;
    username: string;
    image: string | null;
  };
  const byGame = new Map<string, { base: (typeof rows)[number]; opponents: OppInfo[] }>();
  for (const row of rows) {
    const entry = byGame.get(row.id) ?? { base: row, opponents: [] };
    if (row.oppUserId && row.oppSeat !== null) {
      entry.opponents.push({
        userId: row.oppUserId,
        seat: row.oppSeat as Seat,
        name: row.oppName ?? null,
        displayName: row.oppDisplayName ?? null,
        username: row.oppUsername ?? "",
        image: row.oppImage ?? null,
      });
    }
    byGame.set(row.id, entry);
  }

  const out: GameSummary[] = [];
  for (const { base, opponents } of byGame.values()) {
    const mySeat = base.mySeat as Seat;
    // The winner is the viewer, or a seat the fan-out named — never assumed.
    const winnerSeat: Seat | null = base.winnerUserId
      ? base.winnerUserId === userId
        ? mySeat
        : ((opponents.find((o) => o.userId === base.winnerUserId)?.seat ?? null) as Seat | null)
      : null;
    // One other player stands for the row. It is the lowest other seat —
    // deterministic, and the same face every time you look at the game — EXCEPT
    // on an invite that came to you, where it is the INVITER: the row's one
    // sentence is "Mira invited you", and that has to name Mira.
    const inviterSeat: Seat | null = base.createdBy === userId ? mySeat : null;
    const representative = opponents.length
      ? (base.status === "invited" && inviterSeat === null
          ? opponents.find((o) => o.userId === base.createdBy)
          : undefined) ?? opponents.reduce((best, o) => (o.seat < best.seat ? o : best))
      : null;
    // The seat on turn, resolved through the fan-out like the winner is: it is
    // not always the representative opponent (the lowest seat), so reading it
    // off that one row would name a bystander.
    const turnSeat: Seat | null = base.turnUserId
      ? base.turnUserId === userId
        ? mySeat
        : (opponents.find((o) => o.userId === base.turnUserId)?.seat ?? null)
      : null;
    out.push({
      id: base.id,
      kind: base.kind,
      status: base.status as GameStatus,
      moveCount: base.moveCount,
      yourSeat: mySeat,
      yourTurn: base.turnUserId === userId,
      invitedByYou: base.createdBy === userId,
      winnerSeat,
      chatId: base.chatId,
      // How many chairs the session has, and whose it is: a four-seat table
      // has three opponents, and a row that says "vs Mira" about it is only
      // telling a third of the truth.
      playerCount: opponents.length + 1,
      turnSeat,
      /** Whose idea it was — the seat to thank or blame. */
      inviterSeat: inviterSeat ?? (opponents.find((o) => o.userId === base.createdBy)?.seat ?? null),
      opponent: representative,
      // Display-only on the hub row (the "· Hard" hint); null for human games.
      aiMode: base.aiMode ?? null,
      // The settings chip material (map/mode), column-carried on purpose so a
      // hub row never has to open the state to render them.
      config: (base.config as Record<string, unknown> | null) ?? null,
      expiresAt: iso(base.expiresAt),
      createdAt: iso(base.createdAt) ?? "",
      updatedAt: iso(base.updatedAt) ?? "",
      finishedAt: iso(base.finishedAt),
    });
  }
  return out;
}

/**
 * Lifetime record: one aggregate over the player's finished games. Computed,
 * never stored — a stats TABLE would be a second copy of a fact the indexed
 * COUNT already answers in milliseconds at any scale this app will reach, and a
 * copy is a drift bug waiting for its first partial failure.
 *
 * abandoned/expired/declined are NOT losses (they were never played out);
 * finished + winner null is a draw.
 */
export async function gameStats(db: Db, userId: string): Promise<GameStats> {
  const [row] = await db
    .select({
      played: sql<number>`count(*) filter (where ${games.status} = 'finished')::int`,
      wins: sql<number>`count(*) filter (where ${games.status} = 'finished' and ${games.winnerUserId} = ${userId})::int`,
      losses: sql<number>`count(*) filter (where ${games.status} = 'finished' and ${games.winnerUserId} is not null and ${games.winnerUserId} <> ${userId})::int`,
      draws: sql<number>`count(*) filter (where ${games.status} = 'finished' and ${games.winnerUserId} is null)::int`,
    })
    .from(gamePlayers)
    .innerJoin(games, eq(games.id, gamePlayers.gameId))
    .where(eq(gamePlayers.userId, userId));
  return {
    played: Number(row?.played ?? 0),
    wins: Number(row?.wins ?? 0),
    losses: Number(row?.losses ?? 0),
    draws: Number(row?.draws ?? 0),
  };
}

/* ── Sweeps (the cleanup job's backstop for the lazy expiries) ───────────── */

export const GAME_SWEEP_BATCH_ROWS = 200;

/**
 * Expire overdue invites and abandon stale active games in bounded batches —
 * the events.ts prune shape (id-subquery + LIMIT, looped by the caller), so a
 * month of neglect costs several honest passes instead of one statement that
 * can outlive a serverless budget. No notifications from the sweep: it is
 * hygiene for games nobody is watching, and any game anybody DOES open expires
 * lazily on read, with a frame, in the path above.
 */
export async function sweepExpiredGames(
  db: Db,
  now = new Date()
): Promise<{ expired: number; abandoned: number }> {
  const staleCutoff = new Date(now.getTime() - GAME_STALE_ABANDON_MS);
  let expired = 0;
  let abandoned = 0;

  for (let i = 0; i < 20; i++) {
    const rows = await db
      .update(games)
      .set({ status: "expired", updatedAt: now })
      .where(
        sql`${games.id} in (
          select ${games.id} from ${games}
          where ${games.status} = 'invited' and ${games.expiresAt} <= ${now}
          order by ${games.id} limit ${GAME_SWEEP_BATCH_ROWS}
        )`
      )
      .returning({ id: games.id });
    expired += rows.length;
    if (rows.length < GAME_SWEEP_BATCH_ROWS) break;
  }

  for (let i = 0; i < 20; i++) {
    const rows = await db
      .update(games)
      .set({ status: "abandoned", turnUserId: null, finishedAt: now, updatedAt: now })
      .where(
        or(
          sql`${games.id} in (
            select ${games.id} from ${games}
            where ${games.status} = 'active' and ${games.updatedAt} <= ${staleCutoff}
            order by ${games.id} limit ${GAME_SWEEP_BATCH_ROWS}
          )`,
          // Unplayable: the opponent's account was deleted (their player row
          // cascaded). Counted players < 2 is a join, so it rides the subquery.
          // Columns inside the aliased subquery are raw identifiers on purpose:
          // drizzle interpolation always fully qualifies (`"games"."id"`), which
          // an alias cannot carry — the table names stay interpolated, the
          // column names are the schema's own constants.
          sql`${games.id} in (
            select g2.id from ${games} g2
            left join ${gamePlayers} gp on gp.game_id = g2.id
            where g2.status = 'active'
            group by g2.id
            having count(gp.user_id) < 2
            limit ${GAME_SWEEP_BATCH_ROWS}
          )`
        )
      )
      .returning({ id: games.id });
    abandoned += rows.length;
    if (rows.length < GAME_SWEEP_BATCH_ROWS) break;
  }

  return { expired, abandoned };
}

/** Rows the hub badge counts: live games where it is the caller's move. */
export async function countGamesAwaitingUser(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(gamePlayers)
    .innerJoin(games, eq(games.id, gamePlayers.gameId))
    .where(
      and(
        eq(gamePlayers.userId, userId),
        eq(games.status, "active"),
        eq(games.turnUserId, userId)
      )
    );
  return Number(row?.n ?? 0);
}
