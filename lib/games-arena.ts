import { readReplay, withoutReplay } from "@/lib/games/replay-log";
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  chatParticipants,
  chats,
  gamePlayers,
  gameTournaments,
  games,
  musicSongs,
  partyGameRooms,
  users,
} from "@/db/schema";
import { SECRET_CHAT_TYPE } from "@/lib/constants";
import { engineFor, GAME_KINDS } from "@/lib/games";
import type { GamePlayerInfo, GameView } from "@/lib/games/queries";
import type { Seat, StateEnvelope } from "@/lib/games/types";

/* ═══════════════════════════════════════════════════════════════════════════
 * 1. LIVE SPECTATOR VIEW & REPLAY FRAMES
 * ═══════════════════════════════════════════════════════════════════════════ */

export type ReplayStep = {
  ply: number;
  state: Record<string, unknown>;
};

export type SpectateGameView = {
  game: GameView;
  isSpectator: boolean;
  replay: ReplayStep[];
};

/** Reconstruct only complete, reproducible histories. Never display a partial
 * prefix as if it were the complete game when a legacy move cannot be read. */
export function reconstructReplay(kind: string, stored: Record<string, unknown>, seats: number, config: Record<string, unknown> | null, viewerSeat: Seat | null): ReplayStep[] {
  const engine = engineFor(kind);
  const log = readReplay(stored);
  if (engine && log && log.events.length) {
    try {
      let current = log.initial as unknown as StateEnvelope;
      const snapshot = (state: StateEnvelope) => (engine.redact ? engine.redact(state, viewerSeat) : state) as unknown as Record<string, unknown>;
      const frames: ReplayStep[] = [{ ply: 0, state: snapshot(current) }];
      for (const [index, event] of log.events.entries()) {
        const applied = event.concede ? engine.concede?.(current, event.seat) : engine.applyMove(current, event.move, event.seat);
        if (!applied?.ok) return [];
        current = applied.state;
        frames.push({ ply: index + 1, state: snapshot(current) });
      }
      // A generic resignation is a lifecycle action rather than an engine
      // move. Preserve the final verdict without fabricating another move.
      const terminal = withoutReplay(stored) as unknown as StateEnvelope;
      if (terminal.result && !current.result) {
        frames.push({ ply: frames.length, state: snapshot(terminal) });
      }
      return frames;
    } catch { return []; }
  }
  if (stored.__replayIncomplete) return [];
  const moves = stored.moves;
  const seed = stored.seed;
  if (!engine || !Array.isArray(moves) || moves.length === 0 || moves.length > 200) return [];
  // Randomized games must carry the original seed; choosing a new seed would
  // create a convincing but fictional replay of hidden cards or dice.
  if (typeof seed !== "number" && !["tictactoe", "connect4", "chess"].includes(kind)) return [];
  try {
    let current = engine.initialState(typeof seed === "number" ? seed : undefined, { seats, config: config ?? undefined });
    const snapshot = (state: StateEnvelope) => (engine.redact ? engine.redact(state, viewerSeat) : state) as unknown as Record<string, unknown>;
    const frames: ReplayStep[] = [{ ply: 0, state: snapshot(current) }];
    for (const [index, raw] of moves.entries()) {
      let move: Record<string, unknown>;
      if (typeof raw === "number") move = kind === "connect4" ? { column: raw } : { cell: raw };
      else if (kind === "chess" && typeof raw === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(raw)) {
        const square = (file: string, rank: string) => (8 - Number(rank)) * 8 + "abcdefgh".indexOf(file);
        move = { from: square(raw[0], raw[1]), to: square(raw[2], raw[3]), ...(raw[4] ? { promotion: raw[4] } : {}) };
      } else if (raw && typeof raw === "object" && !Array.isArray(raw)) move = raw as Record<string, unknown>;
      else return [];
      const actor = typeof move.seat === "number" ? move.seat as Seat : engine.seatOf(current) ?? ((index % Math.max(2, seats)) as Seat);
      const applied = engine.applyMove(current, move, actor);
      if (!applied.ok) return [];
      current = applied.state;
      frames.push({ ply: index + 1, state: snapshot(current) });
    }
    // A bounded or malformed legacy engine log may be a valid prefix. Only
    // advertise a replay if it reconstructs the saved position, not a guess.
    const canonical = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(canonical);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
      return value;
    };
    const expected = withoutReplay(stored);
    const actual = current as unknown as Record<string, unknown>;
    const resigned = expected.result && !actual.result;
    const comparable = resigned ? { ...expected, result: actual.result } : expected;
    if (JSON.stringify(canonical(comparable)) !== JSON.stringify(canonical(actual))) return [];
    if (resigned) frames.push({ ply: frames.length, state: snapshot(expected as unknown as StateEnvelope) });
    return frames;
  } catch { return []; }
}

export async function spectateGameForChatMember(
  db: Db,
  gameId: string,
  viewerId: string
): Promise<SpectateGameView | null> {
  const [game] = await db
    .select()
    .from(games)
    .where(eq(games.id, gameId))
    .limit(1);
  if (!game) return null;

  const [chatRow, partRow] = await Promise.all([
    db
      .select({ type: chats.type })
      .from(chats)
      .where(eq(chats.id, game.chatId))
      .limit(1),
    db
      .select({ id: chatParticipants.id })
      .from(chatParticipants)
      .where(
        and(
          eq(chatParticipants.chatId, game.chatId),
          eq(chatParticipants.userId, viewerId)
        )
      )
      .limit(1),
  ]);
  if (!chatRow[0] || chatRow[0].type === SECRET_CHAT_TYPE || !partRow[0]) {
    return null;
  }

  const playerRows = await db
    .select({
      userId: gamePlayers.userId,
      seat: gamePlayers.seat,
      name: users.name,
      displayName: users.displayName,
      username: users.username,
      image: users.image,
    })
    .from(gamePlayers)
    .innerJoin(users, eq(users.id, gamePlayers.userId))
    .where(eq(gamePlayers.gameId, game.id));

  const players: GamePlayerInfo[] = playerRows
    .sort((a, b) => a.seat - b.seat)
    .map((p) => ({
      userId: p.userId,
      seat: p.seat,
      name: p.name,
      displayName: p.displayName,
      username: p.username,
      image: p.image,
    }));

  const myPlayer = players.find((p) => p.userId === viewerId) ?? null;
  const yourSeat: Seat | null = myPlayer ? (myPlayer.seat as Seat) : null;
  const engine = engineFor(game.kind);
  const rawState = withoutReplay((game.state ?? { v: 1, result: null }) as Record<string, unknown>) as unknown as StateEnvelope;
  const visibleState =
    engine?.redact
      ? (engine.redact(rawState, yourSeat) as unknown as Record<string, unknown>)
      : withoutReplay(game.state as Record<string, unknown>);

  const seatOfUser = (uid: string | null): Seat | null => {
    if (!uid) return null;
    const found = players.find((p) => p.userId === uid);
    return found ? (found.seat as Seat) : null;
  };

  const replay = game.status === "finished" && game.state && typeof game.state === "object"
    ? reconstructReplay(game.kind, game.state as Record<string, unknown>, players.length, game.config as Record<string, unknown> | null, yourSeat)
    : [];

  return {
    isSpectator: yourSeat === null,
    replay,
    game: {
      id: game.id,
      kind: game.kind,
      status: game.status as GameView["status"],
      state: visibleState,
      moveCount: game.moveCount,
      yourSeat,
      turnSeat: seatOfUser(game.turnUserId),
      winnerSeat: seatOfUser(game.winnerUserId),
      createdBySeat: seatOfUser(game.createdBy),
      players,
      chatId: game.chatId,
      challengeMessageId: game.challengeMessageId,
      rematchOf: game.rematchOf,
      rematchId: null,
      aiMode: game.aiMode,
      config: (game.config as Record<string, unknown> | null) ?? null,
      expiresAt: game.expiresAt ? game.expiresAt.toISOString() : null,
      startedAt: game.startedAt ? game.startedAt.toISOString() : null,
      finishedAt: game.finishedAt ? game.finishedAt.toISOString() : null,
      createdAt: game.createdAt.toISOString(),
      updatedAt: game.updatedAt.toISOString(),
    },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 2. GROUP BRACKET TOURNAMENTS (4 OR 8 PLAYERS)
 * ═══════════════════════════════════════════════════════════════════════════ */

export type TournamentPlayer = {
  userId: string;
  name: string;
};

export type TournamentMatch = {
  id: string;
  p1: TournamentPlayer | null;
  p2: TournamentPlayer | null;
  winnerId: string | null;
  gameId?: string | null;
};

export type TournamentRound = {
  roundIndex: number;
  label: string;
  matches: TournamentMatch[];
};

export async function listChatTournaments(db: Db, chatId: string) {
  return db
    .select()
    .from(gameTournaments)
    .where(eq(gameTournaments.chatId, chatId))
    .orderBy(desc(gameTournaments.createdAt))
    .limit(15);
}

export async function createGroupTournament(
  db: Db,
  input: {
    chatId: string;
    creatorId: string;
    creatorName: string;
    title: string;
    gameKind: string;
    size: 4 | 8;
  }
) {
  const validKind = GAME_KINDS.includes(input.gameKind as never)
    ? input.gameKind
    : "chess";
  const [created] = await db
    .insert(gameTournaments)
    .values({
      chatId: input.chatId,
      creatorId: input.creatorId,
      title: input.title.trim().slice(0, 80),
      gameKind: validKind,
      size: input.size,
      status: "open",
      participants: [{ userId: input.creatorId, name: input.creatorName }],
      rounds: [],
    })
    .returning();
  return created!;
}

export async function joinOrAdvanceTournament(
  db: Db,
  input: {
    tournamentId: string;
    chatId?: string;
    actorId: string;
    actorName: string;
    action: "join" | "start" | "report_winner";
    matchId?: string;
    winnerId?: string;
  }
) {
  const [row] = await db
    .select()
    .from(gameTournaments)
    .where(
      input.chatId
        ? and(
            eq(gameTournaments.id, input.tournamentId),
            eq(gameTournaments.chatId, input.chatId)
          )
        : eq(gameTournaments.id, input.tournamentId)
    )
    .limit(1);
  if (!row) return null;

  const [actorPart] = await db
    .select({ role: chatParticipants.role })
    .from(chatParticipants)
    .where(
      and(
        eq(chatParticipants.chatId, row.chatId),
        eq(chatParticipants.userId, input.actorId)
      )
    )
    .limit(1);
  if (!actorPart) return null;
  const actorIsMod =
    row.creatorId === input.actorId ||
    actorPart.role === "owner" ||
    actorPart.role === "admin";

  const participants = Array.isArray(row.participants)
    ? [...(row.participants as TournamentPlayer[])]
    : [];
  const rounds = Array.isArray(row.rounds)
    ? structuredClone(row.rounds as TournamentRound[])
    : [];

  if (input.action === "join" && row.status === "open") {
    if (
      !participants.some((p) => p.userId === input.actorId) &&
      participants.length < row.size
    ) {
      participants.push({ userId: input.actorId, name: input.actorName });
    }
    const [upd] = await db
      .update(gameTournaments)
      .set({ participants, updatedAt: new Date() })
      .where(eq(gameTournaments.id, row.id))
      .returning();
    return upd!;
  }

  if (input.action === "start" && row.status === "open") {
    if (!actorIsMod) {
      throw new Error("Only the tournament host or group admin can start the bracket");
    }
    if (participants.length < 2) {
      throw new Error("Need at least 2 players to start bracket");
    }
    const bracketSize = participants.length <= 4 ? 4 : 8;
    const totalRounds = bracketSize === 4 ? 2 : 3;
    const padded: (TournamentPlayer | null)[] = [...participants];
    while (padded.length < bracketSize) padded.push(null);

    const builtRounds: TournamentRound[] = [];
    for (let r = 0; r < totalRounds; r++) {
      const matchCount = bracketSize / Math.pow(2, r + 1);
      const label =
        matchCount === 1
          ? "Grand Final"
          : matchCount === 2
            ? "Semifinals"
            : "Quarterfinals";
      const matches: TournamentMatch[] = [];
      for (let m = 0; m < matchCount; m++) {
        if (r === 0) {
          const p1 = padded[m * 2] ?? null;
          const p2 = padded[m * 2 + 1] ?? null;
          const autoWinner =
            p1 && !p2 ? p1.userId : !p1 && p2 ? p2.userId : null;
          matches.push({
            id: `r${r}-m${m}`,
            p1,
            p2,
            winnerId: autoWinner,
          });
        } else {
          matches.push({ id: `r${r}-m${m}`, p1: null, p2: null, winnerId: null });
        }
      }
      builtRounds.push({ roundIndex: r, label, matches });
    }

    // Propagate any round-0 byes into round 1
    if (builtRounds.length > 1) {
      const r0 = builtRounds[0]!;
      const r1 = builtRounds[1]!;
      r0.matches.forEach((m, idx) => {
        if (m.winnerId) {
          const winPlayer = m.p1?.userId === m.winnerId ? m.p1 : m.p2;
          const nextMatch = r1.matches[Math.floor(idx / 2)];
          if (nextMatch && winPlayer) {
            if (idx % 2 === 0) nextMatch.p1 = winPlayer;
            else nextMatch.p2 = winPlayer;
          }
        }
      });
    }

    const [upd] = await db
      .update(gameTournaments)
      .set({
        status: "active",
        rounds: builtRounds,
        updatedAt: new Date(),
      })
      .where(eq(gameTournaments.id, row.id))
      .returning();
    return upd!;
  }

  if (
    input.action === "report_winner" &&
    row.status === "active" &&
    input.matchId &&
    input.winnerId
  ) {
    let championId: string | null = row.winnerUserId;
    let status = row.status;

    for (let r = 0; r < rounds.length; r++) {
      const round = rounds[r]!;
      const mIdx = round.matches.findIndex((m) => m.id === input.matchId);
      if (mIdx === -1) continue;
      const match = round.matches[mIdx]!;
      const actorInMatch =
        match.p1?.userId === input.actorId || match.p2?.userId === input.actorId;
      if (!actorIsMod && !actorInMatch) {
        throw new Error("Only match players or the tournament host can report a result");
      }
      const validWinner =
        match.p1?.userId === input.winnerId
          ? match.p1
          : match.p2?.userId === input.winnerId
            ? match.p2
            : null;
      if (!validWinner) break;

      match.winnerId = validWinner.userId;
      if (r + 1 < rounds.length) {
        const nextMatch = rounds[r + 1]!.matches[Math.floor(mIdx / 2)];
        if (nextMatch) {
          if (mIdx % 2 === 0) nextMatch.p1 = validWinner;
          else nextMatch.p2 = validWinner;
        }
      } else {
        championId = validWinner.userId;
        status = "finished";
      }
      break;
    }

    const [upd] = await db
      .update(gameTournaments)
      .set({
        rounds,
        status,
        winnerUserId: championId,
        updatedAt: new Date(),
      })
      .where(eq(gameTournaments.id, row.id))
      .returning();
    return upd!;
  }

  return row;
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 3. MULTIPLAYER PARTY ARCADE (MUSIC QUIZ, WORD DUEL, SKETCH & GUESS)
 * ═══════════════════════════════════════════════════════════════════════════ */

const WORD_DUEL_BANK = [
  "AUDIO", "BEATS", "CHESS", "CROWN", "DANCE", "FLAME", "GHOST", "HEART",
  "LASER", "LIGHT", "MAGIC", "MUSIC", "NIGHT", "OCEAN", "PARTY", "PIANO",
  "PIXEL", "PRISM", "PULSE", "QUEST", "RADIO", "SOLAR", "SOUND", "SPACE",
  "SPARK", "STAGE", "STORM", "SYNTH", "TEMPO", "TIGER", "TRACK", "VOICE",
];

const SKETCH_WORDS = [
  "headphones", "guitar", "rocket", "castle", "dragon", "pizza",
  "skateboard", "lighthouse", "cactus", "rainbow", "crown", "robot",
];

type InternalPartyState = {
  secretAnswer?: string;
  audioUrl?: string;
  chorusStartMs?: number;
  options?: string[];
  solvedBy?: string[];
  guesses?: { userId: string; name: string; guess: string; feedback?: ("correct" | "present" | "absent")[] }[];
  strokes?: { color: string; width: number; points: [number, number][] }[];
  drawerId?: string;
  revealedAnswer?: string | null;
};

export function sanitizePartyRoomForViewer(
  room: typeof partyGameRooms.$inferSelect,
  viewerId: string
) {
  const st = (room.state ?? {}) as InternalPartyState;
  const isDrawer = room.kind === "sketch_guess" && st.drawerId === viewerId;
  return {
    id: room.id,
    chatId: room.chatId,
    hostId: room.hostId,
    kind: room.kind as "music_quiz" | "word_duel" | "sketch_guess",
    status: room.status as "lobby" | "playing" | "finished",
    round: room.round,
    totalRounds: room.totalRounds,
    scores: (room.scores ?? {}) as Record<string, { name: string; points: number }>,
    state: {
      audioUrl: st.audioUrl ?? null,
      chorusStartMs: st.chorusStartMs ?? 0,
      options: st.options ?? [],
      solvedBy: st.solvedBy ?? [],
      guesses: st.guesses ?? [],
      strokes: st.strokes ?? [],
      drawerId: st.drawerId ?? null,
      drawerPrompt: isDrawer ? st.secretAnswer ?? null : null,
      hintLength: st.secretAnswer ? st.secretAnswer.length : 0,
      revealedAnswer:
        room.status === "finished" ? st.secretAnswer ?? st.revealedAnswer ?? null : st.revealedAnswer ?? null,
    },
  };
}

async function buildRoundState(
  db: Db,
  kind: "music_quiz" | "word_duel" | "sketch_guess",
  playerIds: string[],
  round: number
): Promise<InternalPartyState> {
  if (kind === "music_quiz") {
    const songs = await db
      .select({
        title: musicSongs.title,
        artist: musicSongs.artist,
        audioUrl: musicSongs.audioUrl,
        chorusStartMs: musicSongs.chorusStartMs,
      })
      .from(musicSongs)
      .orderBy(desc(musicSongs.plays))
      .limit(24);

    const pool =
      songs.length >= 4
        ? songs
        : [
            { title: "Midnight Tram", artist: "MatChat Synth", audioUrl: "/demo-audio/midnight-tram.wav", chorusStartMs: 2000 },
            { title: "Neon Rain", artist: "Midnight Pulse", audioUrl: "/demo-audio/neon-rain.wav", chorusStartMs: 2000 },
            { title: "Paper Planes", artist: "Aurora Wave", audioUrl: "/demo-audio/paper-planes.wav", chorusStartMs: 2000 },
            { title: "Slow Orbit", artist: "Lo-Fi Collective", audioUrl: "/demo-audio/slow-orbit.wav", chorusStartMs: 2000 },
          ];

    const pickIdx = (round * 7 + Date.now()) % pool.length;
    const correct = pool[pickIdx]!;
    const correctLabel = `${correct.title} — ${correct.artist}`;
    const distractors = pool
      .filter((_, idx) => idx !== pickIdx)
      .slice(0, 3)
      .map((s) => `${s.title} — ${s.artist}`);
    const options = [correctLabel, ...distractors].sort((a, b) => a.localeCompare(b));

    return {
      secretAnswer: correctLabel,
      audioUrl: correct.audioUrl,
      chorusStartMs: correct.chorusStartMs ?? 0,
      options,
      solvedBy: [],
      guesses: [],
    };
  }

  if (kind === "word_duel") {
    const word = WORD_DUEL_BANK[(round * 13 + Date.now()) % WORD_DUEL_BANK.length]!;
    return {
      secretAnswer: word,
      solvedBy: [],
      guesses: [],
    };
  }

  const word = SKETCH_WORDS[(round * 11 + Date.now()) % SKETCH_WORDS.length]!;
  const drawerId = playerIds[(round - 1) % Math.max(1, playerIds.length)];
  return {
    secretAnswer: word,
    drawerId,
    solvedBy: [],
    guesses: [],
    strokes: [],
  };
}

export async function listActivePartyRooms(
  db: Db,
  chatId: string,
  viewerId: string
) {
  const rows = await db
    .select()
    .from(partyGameRooms)
    .where(eq(partyGameRooms.chatId, chatId))
    .orderBy(desc(partyGameRooms.updatedAt))
    .limit(5);
  return rows.map((r) => sanitizePartyRoomForViewer(r, viewerId));
}

export async function createPartyGameRoom(
  db: Db,
  input: {
    chatId: string;
    hostId: string;
    hostName: string;
    kind: "music_quiz" | "word_duel" | "sketch_guess";
    totalRounds?: number;
  }
) {
  const rounds = Math.max(3, Math.min(10, input.totalRounds ?? 5));
  const initialState = await buildRoundState(db, input.kind, [input.hostId], 1);
  const [room] = await db
    .insert(partyGameRooms)
    .values({
      chatId: input.chatId,
      hostId: input.hostId,
      kind: input.kind,
      status: "playing",
      round: 1,
      totalRounds: rounds,
      state: initialState,
      scores: {
        [input.hostId]: { name: input.hostName, points: 0 },
      },
    })
    .returning();
  return sanitizePartyRoomForViewer(room!, input.hostId);
}

export async function actInPartyGameRoom(
  db: Db,
  input: {
    roomId: string;
    chatId?: string;
    userId: string;
    userName: string;
    action: "join" | "guess" | "draw" | "clear_canvas" | "next_round";
    guess?: string;
    stroke?: { color: string; width: number; points: [number, number][] };
  }
) {
  const [room] = await db
    .select()
    .from(partyGameRooms)
    .where(
      input.chatId
        ? and(
            eq(partyGameRooms.id, input.roomId),
            eq(partyGameRooms.chatId, input.chatId)
          )
        : eq(partyGameRooms.id, input.roomId)
    )
    .limit(1);
  if (!room) return null;

  const [memberRow] = await db
    .select({ id: chatParticipants.id })
    .from(chatParticipants)
    .where(
      and(
        eq(chatParticipants.chatId, room.chatId),
        eq(chatParticipants.userId, input.userId)
      )
    )
    .limit(1);
  if (!memberRow) return null;

  const scores = {
    ...((room.scores ?? {}) as Record<string, { name: string; points: number }>),
  };
  if (!scores[input.userId]) {
    scores[input.userId] = { name: input.userName, points: 0 };
  }

  let st: InternalPartyState = { ...((room.state ?? {}) as InternalPartyState) };
  let round = room.round;
  let status = room.status;

  if (input.action === "draw" && room.kind === "sketch_guess" && input.stroke) {
    if (st.drawerId === input.userId) {
      const strokes = [...(st.strokes ?? []), input.stroke].slice(-200);
      st = { ...st, strokes };
    }
  } else if (input.action === "clear_canvas" && room.kind === "sketch_guess") {
    if (st.drawerId === input.userId) {
      st = { ...st, strokes: [] };
    }
  } else if (input.action === "guess" && input.guess?.trim() && status === "playing") {
    if (room.kind === "sketch_guess" && st.drawerId === input.userId) {
      // The active drawer already knows the prompt and cannot self-guess
    } else {
    const clean = input.guess.trim();
    const solvedBy = [...(st.solvedBy ?? [])];
    const guesses = [...(st.guesses ?? [])];
    const alreadySolved = solvedBy.includes(input.userId);

    if (!alreadySolved) {
      if (room.kind === "word_duel") {
        const up = clean.toUpperCase().slice(0, 5);
        const target = (st.secretAnswer ?? "MUSIC").toUpperCase();
        if (up.length === 5) {
          const feedback: ("correct" | "present" | "absent")[] = up
            .split("")
            .map((ch, idx) =>
              target[idx] === ch
                ? "correct"
                : target.includes(ch)
                  ? "present"
                  : "absent"
            );
          guesses.push({ userId: input.userId, name: input.userName, guess: up, feedback });
          if (up === target) {
            solvedBy.push(input.userId);
            const bonus = Math.max(80, 200 - (solvedBy.length - 1) * 40);
            scores[input.userId]!.points += bonus;
            st.revealedAnswer = target;
          }
        }
      } else {
        const isCorrect =
          clean.toLowerCase() === (st.secretAnswer ?? "").toLowerCase();
        guesses.push({
          userId: input.userId,
          name: input.userName,
          guess: isCorrect ? "🎉 Solved it!" : clean.slice(0, 60),
        });
        if (isCorrect) {
          solvedBy.push(input.userId);
          const bonus = Math.max(100, 250 - (solvedBy.length - 1) * 50);
          scores[input.userId]!.points += bonus;
          if (room.kind === "sketch_guess" && st.drawerId && scores[st.drawerId]) {
            scores[st.drawerId]!.points += 75;
          }
          st.revealedAnswer = st.secretAnswer ?? null;
        }
      }
      st = { ...st, solvedBy, guesses: guesses.slice(-30) };
    }
    }
  } else if (input.action === "next_round") {
    // Advancing decides when everyone loses their current round; only its host
    // may do that, regardless of whether a different client exposes a button.
    if (room.hostId !== input.userId) return null;
    if (round >= room.totalRounds) {
      status = "finished";
    } else {
      round += 1;
      st = await buildRoundState(
        db,
        room.kind as "music_quiz" | "word_duel" | "sketch_guess",
        Object.keys(scores),
        round
      );
    }
  }

  const [updated] = await db
    .update(partyGameRooms)
    .set({
      scores,
      state: st,
      round,
      status,
      updatedAt: new Date(),
    })
    .where(eq(partyGameRooms.id, room.id))
    .returning();

  return {
    chatId: room.chatId,
    room: sanitizePartyRoomForViewer(updated!, input.userId),
    idempotency: randomUUID(),
  };
}
