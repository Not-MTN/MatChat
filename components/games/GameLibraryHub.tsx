"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useMemo, useRef, useState } from "react";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import { ArrowBack } from "@/components/chat/icons";
import { Modal } from "@/components/ui/Modal";
import { EmptyState } from "@/components/ui/EmptyState";
import { useOverlayBack } from "@/components/use-back-navigation";
import { useTopbarHeight } from "@/components/use-topbar-height";
import { userLabel, type ChatSummary } from "@/lib/chat-format";
import { ENGINES, GAME_KINDS, engineFor, kindIcon, kindLabel, seatRangeOf } from "@/lib/games";
import { GameConfigFields, sanitizeConfigForSeats } from "./GameConfigFields";
import { hasBot } from "@/lib/games/ai";
import {
  BOT_MODES,
  BOT_MODE_BLURB,
  BOT_MODE_LABEL,
  BOT_USER_ID,
  type BotMode,
} from "@/lib/games/bot";
import {
  gameKeys,
  useGameChallenge,
  useGameHistory,
  useGameRematch,
  useGameRespond,
  useMyGames,
} from "@/lib/games/client";
import type { GameSummary } from "@/lib/games/client";
import { useChats } from "@/lib/chat-queries";
import { useQueryClient } from "@tanstack/react-query";
import { GameBoardSurface } from "./GameBoardSurface";
import { ChatArenaSheet } from "./ChatArenaSheet";
import { GameCardSkeleton, GameSpinner, LivePulse, StatTile } from "./GameChrome";
import { summaryOpponentName, summaryTurnName, summaryVersus } from "./game-ui";

/**
 * The game library — the dedicated home for every game.
 *
 * Layout (top to bottom):
 *   1. Hero: total record strip + fun tagline
 *   2. Game library cards: one per registered kind (icon, blurb, "New game")
 *   3. Your Turn (active games hot list — only games waiting on you)
 *   4. In Progress (other active games)
 *   5. Recent finished games
 *
 * A new game is started right here: tapping a library card opens an opponent
 * picker populated with the player's recent DMs. Selecting an opponent issues
 * a challenge server-side (same useGameChallenge as before) and navigates into
 * the resulting board. Games are NOT rendered in the chat transcript anymore;
 * the chat message that anchors the game becomes a thin link chip that opens
 * this hub at the matching game.
 */
export function GameLibraryHub({
  onBack,
  initialGameId = null,
}: {
  onBack: () => void;
  initialGameId?: string | null;
}) {
  const translateStaticLabel = usePersianText();
  const topbarRef = useTopbarHeight();
  const [openGameId, setOpenGameId] = useState<string | null>(initialGameId);
  const [newGameKind, setNewGameKind] = useState<string | null>(null);
  const [arenaOpen, setArenaOpen] = useState(false);
  const mine = useMyGames(true);
  const history = useGameHistory(true);
  const qc = useQueryClient();

  const closeBoard = () => setOpenGameId(null);
  useOverlayBack(!!openGameId || !!newGameKind, () => {
    if (openGameId) closeBoard();
    else setNewGameKind(null);
  });

  const stats = mine.data?.stats;
  const allGames = useMemo(() => mine.data?.games ?? [], [mine.data?.games]);
  const yourTurn = useMemo(() => allGames.filter((g) => g.status === "active" && g.yourTurn), [allGames]);
  const waiting = useMemo(() => allGames.filter((g) => g.status === "active" && !g.yourTurn), [allGames]);
  const invites = useMemo(() => allGames.filter((g) => g.status === "invited"), [allGames]);
  const recent = useMemo(
    () =>
      (history.data?.pages?.flatMap((p) => p.games) ?? []).slice(0, 6),
    [history.data]
  );

  // Per-kind win rate for the library cards (combines in-play + finished history).
  const kindStats = useMemo(() => {
    const byKind: Record<string, { played: number; wins: number; losses: number; draws: number }> = {};
    const bump = (k: string, w: number, l: number, d: number) => {
      const s = (byKind[k] ??= { played: 0, wins: 0, losses: 0, draws: 0 });
      s.played += 1;
      s.wins += w;
      s.losses += l;
      s.draws += d;
    };
    for (const g of allGames) {
      if (g.status === "finished") {
        const won = g.winnerSeat === g.yourSeat ? 1 : 0;
        const lost = g.winnerSeat !== null && g.winnerSeat !== g.yourSeat ? 1 : 0;
        const draw = g.winnerSeat === null ? 1 : 0;
        bump(g.kind, won, lost, draw);
      }
    }
    for (const g of history.data?.pages?.flatMap((p) => p.games) ?? []) {
      if (g.status === "finished") {
        const won = g.winnerSeat === g.yourSeat ? 1 : 0;
        const lost = g.winnerSeat !== null && g.winnerSeat !== g.yourSeat ? 1 : 0;
        const draw = g.winnerSeat === null ? 1 : 0;
        bump(g.kind, won, lost, draw);
      }
    }
    return byKind;
  }, [allGames, history.data]);

  if (openGameId) {
    return <GameBoardSurface gameId={openGameId} onBack={closeBoard} />;
  }

  return (
    <div
      className="relative flex h-full min-h-0 flex-1 flex-col bg-gradient-to-b from-game-hub-1 via-game-hub-2 to-game-hub-1 text-white"
      data-games-hub=""
    >
      {/* Decorative aurora */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-64 opacity-40"
        style={{
          background:
            "radial-gradient(60% 80% at 20% 0%, rgba(139,92,246,0.35), transparent), radial-gradient(50% 80% at 80% 10%, rgba(16,185,129,0.25), transparent)",
        }}
      />

      <header
        ref={topbarRef}
        className="relative z-10 shrink-0 px-4 pb-3 pt-3"
      >
        <div className="mx-auto flex w-full max-w-[1080px] items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label={translateStaticLabel("Back")}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/5 text-white/70 transition-colors hover:bg-white/10 hover:text-white active:scale-95"
          >
            <ArrowBack />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-[22px] font-black leading-tight tracking-tight">
              <span>🎮</span>
              <span className="bg-gradient-to-br from-white via-white to-white/60 bg-clip-text text-transparent">
                <PersianText text={"Games"} />
              </span>
            </h1>
            <p className="text-[12px] text-white/50">
              <PersianText text={"Play with friends — one move at a time."} />
            </p>
          </div>
        </div>

        {/* Stats strip */}
        <div className="mx-auto mt-3 grid w-full max-w-[1080px] grid-cols-4 gap-2">
          <StatTile
            value={stats?.played ?? 0}
            label="Played"
            accent="from-sky-400 to-indigo-500"
          />
          <StatTile
            value={stats?.wins ?? 0}
            label="Wins"
            accent="from-emerald-400 to-teal-500"
          />
          <StatTile
            value={stats?.losses ?? 0}
            label="Losses"
            accent="from-rose-400 to-red-500"
          />
          <StatTile
            value={stats?.draws ?? 0}
            label="Draws"
            accent="from-amber-300 to-orange-500"
          />
        </div>
      </header>

      <div className="relative z-10 mx-auto min-h-0 w-full max-w-[1080px] flex-1 overflow-y-auto px-4 pb-8">
            <button type="button" onClick={() => setArenaOpen(true)} className="mb-4 w-full rounded-xl border border-white/10 bg-white/5 p-4 text-start transition-colors hover:bg-white/10">
              <span className="block font-bold">Chat tournaments & party games</span><span className="text-sm text-white/60">Choose a conversation to play together.</span>
            </button>
        {/* Loading */}
        {mine.isPending ? (
          <div className="mt-2 space-y-3">
            <GameCardSkeleton />
            <GameCardSkeleton />
            <GameCardSkeleton />
          </div>
        ) : mine.isError ? (
          <div className="mt-6 rounded-2xl border border-white/10 bg-white/5 p-5 text-center">
            <p className="text-[14px] text-white/80"><PersianText text={"Couldn't load your games."} /></p>
            <button
              type="button"
              onClick={() => void mine.refetch()}
              className="mt-2 rounded-lg bg-accent px-4 py-1.5 text-[13px] font-semibold text-white hover:bg-accent-strong"
            >
              <PersianText text={"Try again"} />
            </button>
          </div>
        ) : (
          <>
            {/* Game library */}
            <Section title={translateStaticLabel("Library")} subtitle="Pick a game to start a new match">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {/* Board-less kinds (uiPlayable: false) stay off the shelf — the
                 *  menu speaks for games a tap can actually render. */}
                {GAME_KINDS.filter((kind) => ENGINES[kind].uiPlayable !== false).map((kind, kindIdx) => {
                  const engine = ENGINES[kind];
                  const meta = KIND_META[kind] ?? {};
                  const ks = kindStats[kind];
                  const winRate = ks && ks.played > 0 ? Math.round((ks.wins / ks.played) * 100) : null;
                  // Fixed table or host-sized one: 4 → "4 players", {2,8} →
                  // "2–8 players", 2 → "1v1". The registry answers; the badge
                  // never names a kind.
                  const seatRange = seatRangeOf(engine);
                  const seatBadge =
                    seatRange.max <= 2
                      ? "1v1"
                      : seatRange.min === seatRange.max
                        ? `${seatRange.max} players`
                        : `${seatRange.min}–${seatRange.max} players`;
                  return (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setNewGameKind(kind)}
                      className="card-sheen group relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.06] to-white/[0.02] p-4 text-start transition-colors hover:-translate-y-0.5 hover:border-white/20 hover:from-white/[0.1]"
                      style={{ ["--sheen-delay" as string]: `${kindIdx * 640}ms` }}
                    >
                      <div
                        aria-hidden
                        className={`pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full opacity-30 blur-2xl transition-opacity group-hover:opacity-60 ${meta.glow ?? "bg-fuchsia-500"}`}
                      />
                      <div className="flex items-start justify-between">
                        <div className="text-[36px] leading-none drop-shadow">
                          {kindIcon(kind)}
                        </div>
                        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white/70">
                          {seatBadge}
                        </span>
                      </div>
                      <h3 className="mt-3 text-[16px] font-bold text-white">
                        {kindLabel(kind)}
                      </h3>
                      <p className="mt-0.5 text-[12px] leading-snug text-white/60">
                        {meta.blurb ?? engine?.label}
                      </p>
                      {/* Per-kind record chip */}
                      <div className="mt-3 flex items-center gap-2">
                        {ks && ks.played > 0 ? (
                          <>
                            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white/80">
                              {ks.played} played
                            </span>
                            <span className="rounded-full bg-emerald-400/15 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                              {ks.wins}W
                            </span>
                            <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                              {ks.losses}L
                            </span>
                            {ks.draws > 0 && (
                              <span className="rounded-full bg-amber-300/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                                {ks.draws}D
                              </span>
                            )}
                            {winRate !== null && (
                              <span className="ms-auto text-[11px] font-bold text-white/60">
                                {winRate}% WR
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-[11px] text-white/40"><PersianText text={"No matches yet"} /></span>
                        )}
                      </div>
                      <div className="mt-3 flex items-center gap-2 text-[12px] font-semibold text-accent">
                        <PersianText text={"New game"} />
                        <span className="transition-transform group-hover:translate-x-0.5">
                          →
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </Section>

            {/* Your turn */}
            {yourTurn.length > 0 && (
              <Section title={translateStaticLabel("Your turn")} badge={<LivePulse />} delay={80}>
                <div className="space-y-2">
                  {yourTurn.map((g) => (
                    <HotRow key={g.id} game={g} onOpen={() => setOpenGameId(g.id)} />
                  ))}
                </div>
              </Section>
            )}

            {/* Invites */}
            {invites.length > 0 && (
              <Section title={translateStaticLabel("Invitations")} delay={160}>
                <div className="space-y-2">
                  {invites.map((g) => (
                    <InviteRow key={g.id} game={g} onOpen={() => setOpenGameId(g.id)} />
                  ))}
                </div>
              </Section>
            )}

            {/* Waiting */}
            {waiting.length > 0 && (
              <Section title={translateStaticLabel("In progress")} subtitle="Waiting on opponent" delay={240}>
                <div className="space-y-2">
                  {waiting.map((g) => (
                    <Row key={g.id} game={g} onOpen={() => setOpenGameId(g.id)} />
                  ))}
                </div>
              </Section>
            )}

            {/* Recent */}
            {recent.length > 0 && (
              <Section title={translateStaticLabel("Recently finished")} delay={320}>
                <div className="space-y-2">
                  {recent.map((g) => (
                    <Row key={g.id} game={g} onOpen={() => setOpenGameId(g.id)} />
                  ))}
                </div>
              </Section>
            )}

            {/* Empty state */}
            {yourTurn.length === 0 &&
            waiting.length === 0 &&
            invites.length === 0 &&
            recent.length === 0 ? (
              /*
               * 4.22 — same component as every other empty screen, wearing the
               * gamepad. A 48 px 🎱 was the loudest thing on a screen with
               * nothing on it, and it was the only place in the app that used a
               * giant emoji as an illustration.
               */
              <EmptyState
                art="games"
                className="mt-8 [&_p]:text-white [&_p:last-of-type]:text-white/60"
                title="No games yet"
                body="Pick a game from the library above and challenge someone to the first match."
              />
            ) : null}
          </>
        )}
      </div>

      <ChatArenaSheet open={arenaOpen} onClose={() => setArenaOpen(false)} />

      {/* New game modal */}
      <NewGameModal
        kind={newGameKind}
        onClose={() => setNewGameKind(null)}
        onStarted={(gameId) => {
          setNewGameKind(null);
          setOpenGameId(gameId);
          void qc.invalidateQueries({ queryKey: gameKeys.games });
        }}
      />
    </div>
  );
}

/* ── Per-kind marketing metadata ─────────────────────────────────────── */

const KIND_META: Record<
  string,
  { blurb: string; glow: string }
> = {
  tictactoe: {
    blurb: "The classic three-in-a-row. Quick, timeless, unforgiving.",
    glow: "bg-sky-500",
  },
  connect4: {
    blurb: "Drop four in a line before they do. Easy to learn, tricky to master.",
    glow: "bg-rose-500",
  },
  eightball: {
    blurb: "Sink your group, sink the 8. Drag to aim, let physics do the rest.",
    glow: "bg-emerald-500",
  },
  hokm: {
    blurb: "The four-player Persian classic, in partnerships. Call trump, follow suit, take seven.",
    glow: "bg-amber-500",
  },
  hokm2: {
    blurb: "Hokm for two: call trump, discard, then draw from the stock. Same kot, no partner.",
    glow: "bg-orange-500",
  },
  chess: {
    blurb: "The whole game: castling, en passant, promotion. Checkmate or a drawn endgame.",
    glow: "bg-stone-400",
  },
  uno: {
    blurb: "The card game everyone knows: match colour or number, and call UNO at your last card.",
    glow: "bg-red-500",
  },
  uno2: {
    blurb: "UNO for two: same deck, same Wilds, and a Reverse that skips straight back to you.",
    glow: "bg-yellow-500",
  },
  backgammon: {
    blurb: "Race fifteen checkers home, hit what you can, and bear off before they do.",
    glow: "bg-teal-600",
  },
};

/* ── Section wrapper ────────────────────────────────────────────────── */

function Section({
  title,
  subtitle,
  badge,
  children,
  delay = 0,
}: {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  children: React.ReactNode;
  /** Entrance cascade offset — the sections rise one after another. */
  delay?: number;
}) {
  return (
    <section className="fade-up mt-5" style={{ animationDelay: `${delay}ms` }}>
      <div className="mb-2 flex items-center gap-2 px-0.5">
        <h2 className="text-[13px] font-bold uppercase tracking-wider text-white/80">
          {title}
        </h2>
        {badge}
        {subtitle && (
          <span className="text-[11px] text-white/40">— {subtitle}</span>
        )}
      </div>
      {children}
    </section>
  );
}

/* ── Rows ───────────────────────────────────────────────────────────── */

/** The computer's difficulty as a short row suffix ("· Hard") — bot games only. */
function aiSuffix(game: GameSummary): string {
  return game.aiMode ? ` · ${BOT_MODE_LABEL[game.aiMode as BotMode]}` : "";
}

function Row({ game, onOpen }: { game: GameSummary; onOpen: () => void }) {
  const versus = summaryVersus(game);
  const resultTag = finishTag(game);
  const body = (
    <>
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-black/40 text-[22px] shadow-inner">
        {kindIcon(game.kind)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-[14px] font-bold text-white">
            {kindLabel(game.kind)}
          </span>
          <span className="truncate text-[12px] text-white/50">{versus}{aiSuffix(game)}</span>
        </span>
        <span className="block truncate text-[12px] text-white/60">
          {rowSub(game)}
        </span>
      </span>
      {resultTag}
    </>
  );
  if (game.status !== "finished") {
    return (
      <button
        type="button"
        onClick={onOpen}
        className="group flex w-full items-center gap-3 rounded-xl border border-white/5 bg-white/[0.03] px-3 py-2.5 text-start transition-colors hover:-translate-y-0.5 hover:border-white/15 hover:bg-white/[0.07]"
      >
        {body}
      </button>
    );
  }
  /*
   * A finished row is really two actions: open the board, and start the next
   * match with the same players and settings. Nesting a button in a button is
   * invalid, so the row splits into an open-button plus the rematch button —
   * one click from the list to the fresh invite, no board load in between.
   */
  return (
    <div className="group flex w-full items-center gap-2 rounded-xl border border-white/5 bg-white/[0.03] transition-colors hover:-translate-y-0.5 hover:border-white/15 hover:bg-white/[0.07]">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-start"
      >
        {body}
      </button>
      <RematchRowButton game={game} />
    </div>
  );
}

/**
 * One-click rematch from the finished list: a NEW invite with the same players
 * and config (seats swapped), reusing the card's `useGameRematch` machinery
 * and its per-game clientKey replay guard.
 */
function RematchRowButton({ game }: { game: GameSummary }) {
  const translateStaticLabel = usePersianText();
  const rematch = useGameRematch();
  // Same replay guard as the chat card's "Play again" (components/games/game-ui.ts):
  // one clientKey per source game until the invite exists, so a double tap — or a
  // tap racing the same button on the card — cannot land two invites.
  const keyRef = useRef<{ gameId: string; key: string } | null>(null);
  return (
    <button
      type="button"
      data-testid="game-rematch-hub"
      disabled={rematch.isPending}
      onClick={() => {
        if (keyRef.current?.gameId !== game.id) {
          keyRef.current = { gameId: game.id, key: crypto.randomUUID() };
        }
        const clientKey = keyRef.current.key;
        rematch.mutate(
          { gameId: game.id, clientKey },
          {
            onSuccess: () => {
              if (keyRef.current?.gameId === game.id) keyRef.current = null;
              toastOk("Challenge sent!");
            },
            onError: (err) => {
              toastBad(err instanceof Error ? err.message : "Couldn't propose a rematch");
            },
          },
        );
      }}
      className="me-2 min-h-9 shrink-0 rounded-full border border-white/15 px-3 py-1 text-[11px] font-black text-white/80 transition-colors hover:border-white/30 hover:bg-white/10 disabled:opacity-60"
    >
      {rematch.isPending ? "…" : translateStaticLabel("Play again")}
    </button>
  );
}

function HotRow({ game, onOpen }: { game: GameSummary; onOpen: () => void }) {
  const versus = summaryVersus(game);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="hot-sweep group relative flex w-full items-center gap-3 overflow-hidden rounded-xl border border-emerald-400/30 bg-gradient-to-r from-emerald-500/15 via-emerald-400/5 to-transparent px-3 py-3 text-start transition-colors hover:-translate-y-0.5 hover:border-emerald-400/60"
    >
      <span
        aria-hidden
        className="absolute inset-y-0 start-0 w-0.5 bg-emerald-400"
      />
      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-black/40 text-[22px]">
        {kindIcon(game.kind)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-[14px] font-bold text-white"><PersianText text={"Your turn"} /></span>
          <LivePulse />
        </span>
        <span className="block truncate text-[12px] text-white/70">
          {kindLabel(game.kind)} · {versus}{aiSuffix(game)}
        </span>
      </span>
      <span className="shrink-0 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white group-hover:bg-white/20">
        <PersianText text={"Play →"} />
      </span>
    </button>
  );
}

/**
 * One pending invitation in the hub.
 *
 * An invite you RECEIVED is a single tap target ("Answer" opens the board,
 * where Accept/Decline live). An invite you SENT gets a Cancel button of its
 * own: until now the only way to withdraw one from here was to open it and
 * find the cancel in the board's chrome — or wait out the 7-day expiry. The
 * server treats a creator's "decline" as a withdrawal (lib/games/queries.ts
 * `respondToGame`), so this is the same request the in-chat card makes.
 *
 * The row is a div holding two buttons, not a button holding a button:
 * interactive content cannot nest, and a cancel that lives inside the "open"
 * target would open the board on every misfire.
 */
function InviteRow({ game, onOpen }: { game: GameSummary; onOpen: () => void }) {
  const respond = useGameRespond();
  // The PLAIN name: this string heads a sentence about a person ("Mira invited
  // you"), so the table size stays in the versus line and the subtitle.
  const opp = summaryOpponentName(game);
  // A party invite is sent to several people at once, and the game starts when
  // they have ALL answered — "Waiting on Mira" was only ever a third of the
  // truth. A received invite still names its sender: the query picks the
  // inviter, not the lowest seat, as the representative on an invited game.
  const party = game.playerCount > 2;
  const fromThem = !game.invitedByYou;
  const cancel = () => {
    respond.mutate(
      { gameId: game.id, action: "decline" },
      {
        onSuccess: () => toastOk("Invite cancelled"),
        onError: (err) => {
          toastBad(err instanceof Error ? err.message : "Couldn't cancel the invite");
        },
      }
    );
  };
  return (
    <div
      data-testid="hub-invite-row"
      className="group flex w-full items-center gap-2 rounded-xl border border-amber-300/20 bg-amber-400/10 py-2.5 pe-2.5 ps-3 hover:border-amber-300/40"
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 text-start"
      >
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-black/40 text-[22px]">
          {kindIcon(game.kind)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-bold text-amber-100">
            {fromThem
              ? `${opp} invited you`
              : party
                ? `Invite sent to ${game.playerCount - 1} players`
                : `Waiting on ${opp}`}
          </span>
          <span className="block truncate text-[12px] text-amber-100/70">
            {kindLabel(game.kind)}
            {party ? ` · ${game.playerCount} players` : ""} ·{" "}
            {fromThem ? "Tap to answer" : party ? "Waiting for replies" : "Invite sent"}
          </span>
        </span>
        {fromThem && (
          <span className="shrink-0 rounded-full bg-amber-300 px-2.5 py-1 text-[11px] font-black text-black">
            <PersianText text={"Answer"} />
          </span>
        )}
      </button>
      {!fromThem && (
        <button
          type="button"
          data-testid="hub-invite-cancel"
          onClick={cancel}
          disabled={respond.isPending}
          aria-label={`Cancel the ${kindLabel(game.kind)} invite to ${opp}`}
          className="min-h-9 shrink-0 rounded-full border border-white/15 px-3 py-1 text-[11px] font-black text-white/80 transition-colors hover:border-rose-400/60 hover:bg-rose-500/15 hover:text-rose-200 disabled:opacity-60"
        >
          {respond.isPending ? "…" : "Cancel"}
        </button>
      )}
    </div>
  );
}

function finishTag(g: GameSummary): React.ReactNode {
  if (g.status !== "finished") {
    return <span className="text-[11px] text-white/40">{ago(g.updatedAt)}</span>;
  }
  const won = g.winnerSeat === g.yourSeat;
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[11px] font-black ${
        won
          ? "bg-emerald-400/20 text-emerald-200"
          : g.winnerSeat === null
            ? "bg-white/10 text-white/70"
            : "bg-rose-500/20 text-rose-200"
      }`}
    >
      {won ? "W" : g.winnerSeat === null ? "D" : "L"}
    </span>
  );
}

function rowSub(g: GameSummary): string {
  if (g.status === "invited") return g.invitedByYou ? "Invite sent" : "Invited you";
  if (g.status === "active") {
    if (g.yourTurn) return "Your move";
    // At four seats "Their turn" is ambiguous — say whose, when the row's
    // opponent is the one holding the table up.
    const waiting = summaryTurnName(g);
    return waiting && waiting !== "you" ? `Waiting on ${waiting}` : "Their turn";
  }
  if (g.winnerSeat === null) return "Draw";
  return g.winnerSeat === g.yourSeat ? "You won" : "You lost";
}

function ago(iso: string): string {
  const d = new Date(iso).getTime();
  const s = Math.max(1, Math.floor((Date.now() - d) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/* ── New game (opponent picker) modal ───────────────────────────────── */

function NewGameModal({
  kind,
  onClose,
  onStarted,
}: {
  kind: string | null;
  onClose: () => void;
  onStarted: (gameId: string) => void;
}) {
  const open = kind !== null;
  return (
    <Modal open={open} onClose={onClose} size="sm">
      {open && (
        <NewGameBody kind={kind} onClose={onClose} onStarted={onStarted} />
      )}
    </Modal>
  );
}

/**
 * The opponent picker, and the ONE place a four-seat kind is started from.
 *
 * Exported for the harness: what this sends (one id per chair, in a single
 * `opponentIds` request) is worth a real render rather than a regex over this
 * file — the seat count decides both the list and the wire shape.
 */
export function NewGameBody({
  kind,
  onClose,
  onStarted,
}: {
  kind: string;
  onClose: () => void;
  onStarted: (gameId: string) => void;
}) {
  const translateStaticLabel = usePersianText();
  const chatsQuery = useChats();
  const challenge = useGameChallenge();
  const [peerQuery, setPeerQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  // The host's table settings — declared by the engine, judged by the engine's
  // own schema on the server. Untouched knobs stay out of the wire entirely.
  const configFields = engineFor(kind)?.configFields ?? [];
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const configDirty = Object.keys(config).length > 0;
  /**
   * The config THIS table gets: the knobs the host touched, minus the
   * seat-fit guard — a select whose chosen option's seat rule the chair
   * count cannot satisfy is stripped out here (the engine's own law, applied
   * at send time) and the host is told what fell: "Left at the default: …".
   * Empty (untouched, or all stripped) is `undefined` — no config at all,
   * and the engine's defaults speak for the rest.
   */
  const configFor = (ids: string[]): Record<string, unknown> | undefined => {
    if (!configDirty) return undefined;
    const { config: clean, dropped } = sanitizeConfigForSeats(configFields, config, ids.length + 1);
    if (dropped.length > 0) toastInfo(`Left at the default: ${dropped.join(", ")}.`);
    return Object.keys(clean).length > 0 ? clean : undefined;
  };

  const opponents = useMemo(() => {
    const chats = chatsQuery.data ?? [];
    const withPeer = chats
      .map((c) => (c.type === "direct" && c.peer ? c : null))
      .filter((c): c is ChatSummary => !!c);
    const q = peerQuery.trim().toLowerCase();
    const filtered = q
      ? withPeer.filter((c) => {
          const peer = c.peer!;
          const label = userLabel({
            name: peer.name,
            displayName: peer.displayName,
            username: peer.username,
          }).toLowerCase();
          return label.includes(q) || (peer.username ?? "").toLowerCase().includes(q);
        })
      : withPeer;
    return filtered.slice(0, 16);
  }, [chatsQuery.data, peerQuery]);

  // How many people this game seats, straight from the registry — a fixed
  // count for the classic kinds (Hokm needs exactly three), a host-chosen
  // RANGE for the kinds whose table is sized at challenge time (Estates'
  // two-to-eight). A party game gets a multi-select list, a 1v1 starts on the
  // first tap; a ranged table multi-selects anywhere inside its range.
  // Nothing here has to know which kind is which — seatRangeOf normalizes both.
  const seatRange = seatRangeOf(engineFor(kind));
  /** Opponents to pick for the SMALLEST legal table (challenger excluded). */
  const minOpponents = seatRange.min - 1;
  /** …and for the largest. Equal for fixed-seat kinds: the table is exact. */
  const maxOpponents = seatRange.max - 1;
  const exactTable = minOpponents === maxOpponents;
  const party = seatRange.max > 2;

  /**
   * Send ONE challenge to the WHOLE table: `opponentIds` is every opponent the
   * game needs (one for a duel, `seats - 1` for a party), and the wire shape is
   * chosen here from the seat count.
   *
   * This used to take a single id and, for a party, glue it back onto the
   * selection — leaving the caller to reach into the list it had just built
   * (`start(selected[seats - 2])`) purely to satisfy the argument. Reading
   * `seats - 2` as an index looked like an off-by-one in the seat count, and it
   * was only harmless because the button is disabled until the selection is
   * exactly full.
   */
  const start = async (opponentIds: string[]) => {
    const ids = Array.from(new Set(opponentIds));
    if (ids.length < minOpponents || ids.length > maxOpponents) {
      toastInfo(
        exactTable
          ? `Choose ${maxOpponents} ${maxOpponents === 1 ? "player" : "players"} for ${kindLabel(kind)}.`
          : `Choose ${minOpponents}–${maxOpponents} players for ${kindLabel(kind)}.`
      );
      return;
    }
    try {
      const payloadConfig = configFor(ids);
      const res = await challenge.mutateAsync(
        party && ids.length > 1
          ? { opponentIds: ids, kind, config: payloadConfig }
          : { opponentId: ids[0]!, kind, config: payloadConfig }
      );
      toastOk("Challenge sent!");
      window.dispatchEvent(
        new CustomEvent("matchat:open-chat", { detail: { chatId: res.chatId } })
      );
      onStarted(res.game.id);
    } catch (err) {
      toastBad(err instanceof Error ? err.message : "Couldn't send invite");
    }
  };

  /**
   * Start a match against the computer: one challenge to the fixed bot user,
   * named at a difficulty. The server accepts the bot's side and answers its
   * first move in the SAME request, so `res.game` is already a live board —
   * there is no invite to wait out, which is why this skips the "Challenge
   * sent" copy the human path uses.
   */
  const startBot = async (mode: BotMode) => {
    try {
      const res = await challenge.mutateAsync({
        opponentId: BOT_USER_ID,
        kind,
        aiMode: mode,
        // The vs-computer table is the host and the bot — two chairs — so the
        // host's settings ride along the same seat-fit guard as a human
        // table (a duel preset sent to a one-on-one fits; an ffa preset falls
        // back to the default with the same toast).
        config: configFor([BOT_USER_ID]),
      });
      toastOk(`Match started · ${BOT_MODE_LABEL[mode]}`);
      window.dispatchEvent(
        new CustomEvent("matchat:open-chat", { detail: { chatId: res.chatId } })
      );
      onStarted(res.game.id);
    } catch (err) {
      toastBad(err instanceof Error ? err.message : "Couldn't start the match");
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3 px-1 pb-1">
        <span className="text-[24px]">{kindIcon(kind)}</span>
        <div className="min-w-0">
          <h2 className="text-[16px] font-bold text-ink"><PersianText text={"New"} /> {kindLabel(kind)} match</h2>
          <p className="truncate text-[12px] text-mist" data-testid="hub-new-sub">
            {party
              ? exactTable
                ? `Pick ${maxOpponents} players — they'll all get the invite in one group chat.`
                : `Pick ${minOpponents}–${maxOpponents} players — they'll all get the invite in one group chat.`
              : "Pick someone to play. They'll get an invite in your chat."}
          </p>
        </div>
      </div>

      {hasBot(kind) && (
        <div className="rounded-xl border border-line bg-inset/60 p-3" data-testid="hub-bot-section">
          <p className="text-[11px] font-bold uppercase tracking-wider text-mist">
            <PersianText text={"⚡ Play with the computer — starts instantly"} />
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {BOT_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                disabled={challenge.isPending}
                onClick={() => void startBot(mode)}
                aria-label={`Play ${kindLabel(kind)} against the computer at ${BOT_MODE_LABEL[mode]}`}
                data-testid={`hub-bot-${mode}`}
                className="rounded-lg border border-line bg-canvas px-2.5 py-2 text-start transition-colors hover:border-accent hover:bg-accent/10 disabled:opacity-50"
              >
                <span className="block text-[13px] font-bold text-ink">
                  {BOT_MODE_LABEL[mode]}
                </span>
                <span className="mt-0.5 block text-[10px] leading-tight text-mist">
                  {BOT_MODE_BLURB[mode]}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {configFields.length > 0 && (
        <div className="rounded-xl border border-line bg-inset/60 px-3 py-2.5" data-testid="hub-config-section">
          <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-mist">
            <span aria-hidden>⚙</span> <PersianText text={"Table settings"} />
            {configDirty && (
              <span className="rounded-full bg-accent/15 px-1.5 py-px text-[10px] font-bold text-accent">
                <PersianText text={"customized"} />
              </span>
            )}
            <button
              type="button"
              disabled={!configDirty}
              data-testid="hub-config-reset"
              className="ms-auto rounded-md px-1.5 py-0.5 text-[10px] font-bold text-accent disabled:opacity-0"
              onClick={() => setConfig({})}
            >
              <PersianText text={"Reset"} />
            </button>
          </p>
          <div className="mt-2.5">
            <GameConfigFields
              fields={configFields}
              value={config}
              onChange={setConfig}
              seats={selected.length + 1}
            />
          </div>
        </div>
      )}

      {party && (
        <p className="text-center text-xs font-semibold text-accent" data-testid="hub-seat-count">
          {selected.length}/{exactTable ? maxOpponents : `${minOpponents}–${maxOpponents}`} <PersianText text={"selected"} />
        </p>
      )}

      <input
        type="text"
        value={peerQuery}
        onChange={(e) => setPeerQuery(e.target.value)}
        placeholder={translateStaticLabel("Search…")}
        className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-[13px] text-ink outline-none focus:border-accent"
      />

      <div className="max-h-[60vh] min-h-[180px] overflow-y-auto">
        {chatsQuery.isPending ? (
          <div className="grid place-items-center py-8">
            <GameSpinner size={28} />
          </div>
        ) : opponents.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-mist">
            <PersianText text={"Start a chat with someone first."} />
          </p>
        ) : (
          <div className="flex flex-col">
            {opponents.map((c) => {
              const peer = c.peer!;
              const name = userLabel({
                name: peer.name,
                displayName: peer.displayName,
                username: peer.username,
              });
              return (
                <button
                  key={c.id}
                  type="button"
                  disabled={challenge.isPending}
                  onClick={() =>
                    party
                      ? setSelected((current) =>
                          current.includes(peer.id)
                            ? current.filter((id) => id !== peer.id)
                            : current.length < maxOpponents
                              ? [...current, peer.id]
                              : current
                        )
                      : void start([peer.id])
                  }
                  aria-pressed={party ? selected.includes(peer.id) : undefined}
                  data-testid="hub-opponent"
                  data-selected={party ? selected.includes(peer.id) : undefined}
                  data-full={party && !selected.includes(peer.id) && selected.length >= maxOpponents ? "" : undefined}
                  className={`flex items-center gap-3 rounded-lg px-2 py-2 text-start transition-colors hover:bg-hover disabled:opacity-50 ${
                    party && selected.includes(peer.id) ? "bg-accent/10 ring-1 ring-inset ring-accent/40" : ""
                  }`}
                >
                  <span
                    className={`grid h-10 w-10 place-items-center rounded-full text-[13px] font-bold uppercase ${
                      party && selected.includes(peer.id) ? "bg-accent text-white" : "bg-inset text-mist"
                    }`}
                  >
                    {name.slice(0, 1)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold text-ink">
                      {name}
                    </span>
                    <span className="block truncate text-[11px] text-mist">
                      @{peer.username}
                    </span>
                  </span>
                  {party ? (
                    // A party row TOGGLES — it never sends. It used to read
                    // "Challenge →", the same words the duel row uses to mean
                    // "send it now", which promised a challenge on every tap.
                    <span
                      className={`shrink-0 text-[12px] font-bold ${
                        selected.includes(peer.id)
                          ? "text-accent"
                          : selected.length >= maxOpponents
                            ? "text-mist"
                            : "text-accent"
                      }`}
                    >
                      {selected.includes(peer.id)
                        ? "✓ In"
                        : selected.length >= maxOpponents
                          ? "Table full"
                          : "Add"}
                    </span>
                  ) : (
                    <span className="shrink-0 text-[12px] font-bold text-accent"><PersianText text={"Challenge →"} /></span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {party && (
        <button
          type="button"
          disabled={
            selected.length < minOpponents ||
            selected.length > maxOpponents ||
            challenge.isPending
          }
          onClick={() => void start(selected)}
          data-testid="hub-start-party"
          className="mt-2 rounded-lg bg-accent px-3 py-2 text-[13px] font-semibold text-white disabled:opacity-40"
        >
          {challenge.isPending
            ? "Creating match…"
            : selected.length < minOpponents
              ? `Start ${kindLabel(kind)} · pick ${minOpponents - selected.length} more`
              : exactTable
                ? `Start ${kindLabel(kind)} · ${selected.length} in`
                : `Start ${kindLabel(kind)} · ${selected.length + 1} players`}
        </button>
      )}

      <button
        type="button"
        onClick={onClose}
        className="mt-1 rounded-lg border border-line px-3 py-2 text-[13px] font-semibold text-mist hover:bg-hover"
      >
        <PersianText text={"Cancel"} />
      </button>
    </div>
  );
}
