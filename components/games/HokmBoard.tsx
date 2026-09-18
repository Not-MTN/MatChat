"use client";

import React, { useMemo } from "react";
import type { GamePlayerInfo } from "@/lib/games/client";
import type { HokmCard } from "@/lib/games/hokm";

const SUITS = ["♣", "♦", "♥", "♠"] as const;
const SUIT_NAMES = ["Clubs", "Diamonds", "Hearts", "Spades"] as const;
const redSuit = (suit: number) => suit === 1 || suit === 2;
const rankLabel = (rank: number) => ({ 14: "A", 13: "K", 12: "Q", 11: "J" }[rank] ?? rank);

type TrickCard = { seat: number; card: HokmCard };
type HokmSnapshot = {
  phase?: "choose-trump" | "play";
  trump?: number | null;
  hands?: HokmCard[][];
  trick?: TrickCard[];
  history?: { winner: number; cards: TrickCard[] }[];
  score?: number[];
  tricks?: number[];
  ledSuit?: number | null;
};

function playerLabel(player: GamePlayerInfo | undefined, seat: number) {
  if (!player) return `Player ${seat + 1}`;
  if (player.seat === seat && player.username) return player.displayName || player.name || player.username;
  return player.displayName || player.name || `Player ${seat + 1}`;
}

function CardFace({ card, small = false, disabled = false, onClick }: {
  card: HokmCard;
  small?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      disabled={onClick ? disabled : undefined}
      onClick={onClick}
      aria-label={`${rankLabel(card.rank)} of ${SUIT_NAMES[card.suit]}`}
      className={`hokm-card ${small ? "hokm-card-small" : ""} ${redSuit(card.suit) ? "hokm-card-red" : ""} ${disabled ? "hokm-card-disabled" : ""}`}
    >
      <span className="hokm-card-corner"><b>{rankLabel(card.rank)}</b><i>{SUITS[card.suit]}</i></span>
      <span className="hokm-card-center">{SUITS[card.suit]}</span>
      <span className="hokm-card-corner hokm-card-corner-bottom"><b>{rankLabel(card.rank)}</b><i>{SUITS[card.suit]}</i></span>
    </Tag>
  );
}

export function HokmBoard({ state, yourSeat, turnSeat, players, playable, onMove, size = "full" }: {
  state: Record<string, unknown>;
  yourSeat: number | null;
  turnSeat: number | null;
  players: GamePlayerInfo[];
  playable: boolean;
  onMove: (move: Record<string, unknown>) => void;
  size?: "card" | "full";
}) {
  const snapshot = state as HokmSnapshot;
  const hand = yourSeat === null ? [] : snapshot.hands?.[yourSeat] ?? [];
  const trick = snapshot.trick ?? [];
  const ledSuit = snapshot.ledSuit ?? null;
  const chooseTrump = snapshot.phase === "choose-trump";
  const myTeam = yourSeat === null ? null : yourSeat % 2;
  const lastTrick = snapshot.history?.at(-1);
  const hasLedSuit = ledSuit !== null && hand.some((card) => card.suit === ledSuit);
  const handBySuit = useMemo(() => hand.reduce<Record<number, HokmCard[]>>((groups, card) => {
    (groups[card.suit] ??= []).push(card);
    return groups;
  }, {}), [hand]);

  const canPlay = (card: HokmCard) => !hasLedSuit || card.suit === ledSuit;
  const status = chooseTrump
    ? "You are the hakem — choose a trump suit"
    : playable ? "Your turn — play a card" : `Waiting for ${playerLabel(players.find((p) => p.seat === turnSeat), turnSeat ?? 0)}`;

  return (
    <section className={`hokm-shell ${size === "card" ? "hokm-shell-card" : ""}`} aria-label="Hokm game board">
      <div className="hokm-aurora" aria-hidden />
      <header className="hokm-header">
        <div className="flex items-center gap-2">
          <span className="hokm-logo" aria-hidden>♠</span>
          <div><p className="hokm-kicker">Persian trick-taking</p><h2 className="hokm-title">Hokm</h2></div>
        </div>
        <div className="hokm-scoreboard" aria-label={`Score ${snapshot.score?.[0] ?? 0} to ${snapshot.score?.[1] ?? 0}`}>
          <span className={myTeam === 0 ? "hokm-score-active" : ""}>Team A <b>{snapshot.score?.[0] ?? 0}</b></span>
          <span className="hokm-score-divider">·</span>
          <span className={myTeam === 1 ? "hokm-score-active" : ""}>Team B <b>{snapshot.score?.[1] ?? 0}</b></span>
        </div>
      </header>

      <div className="hokm-table">
        <div className="hokm-table-glow" aria-hidden />
        <PlayerSeat seat={0} player={players.find((p) => p.seat === 0)} active={turnSeat === 0} you={yourSeat === 0} />
        <PlayerSeat seat={1} player={players.find((p) => p.seat === 1)} active={turnSeat === 1} you={yourSeat === 1} />
        <PlayerSeat seat={2} player={players.find((p) => p.seat === 2)} active={turnSeat === 2} you={yourSeat === 2} />
        <PlayerSeat seat={3} player={players.find((p) => p.seat === 3)} active={turnSeat === 3} you={yourSeat === 3} />
        <div className="hokm-trick-area" aria-live="polite">
          <div className="hokm-trick-label">{trick.length ? `${trick.length} of 4 cards` : "New trick"}</div>
          <div className="hokm-trick-cards">
            {trick.map((entry) => <div key={entry.seat} className={`hokm-trick-card hokm-trick-seat-${entry.seat}`}><CardFace card={entry.card} small /><span>P{entry.seat + 1}</span></div>)}
            {!trick.length && <span className="hokm-empty-trick">{snapshot.trump === null || snapshot.trump === undefined ? "Choose trump to deal the full hand" : "The winner leads the next trick"}</span>}
          </div>
        </div>
      </div>

      <div className={`hokm-status ${playable ? "hokm-status-live" : ""}`}>
        <span className="hokm-status-dot" aria-hidden />
        <span>{status}</span>
        {snapshot.trump !== null && snapshot.trump !== undefined && <span className="hokm-trump-pill"><span className={redSuit(snapshot.trump) ? "text-red-300" : "text-white"}>{SUITS[snapshot.trump]}</span> Trump</span>}
        <span className="ms-auto text-white/50">Tricks {snapshot.tricks?.[0] ?? 0}–{snapshot.tricks?.[1] ?? 0}</span>
      </div>

      {chooseTrump && playable ? (
        <div className="hokm-trump-picker">
          <p className="hokm-picker-title">Call the trump suit</p>
          <p className="hokm-picker-copy">Your first five cards are in your hand. Pick the suit you trust.</p>
          <div className="hokm-suit-grid">
            {SUITS.map((suit, index) => <button key={suit} type="button" className={`hokm-suit-button ${redSuit(index) ? "hokm-suit-red" : ""}`} onClick={() => onMove({ action: "trump", suit: index })}>
              <span>{suit}</span><small>{SUIT_NAMES[index]}</small>
            </button>)}
          </div>
        </div>
      ) : (
        <div className="hokm-hand-panel">
          <div className="hokm-hand-heading"><span>Your hand <b>{hand.length}</b></span>{ledSuit !== null && <span className="text-white/45">Must follow {SUITS[ledSuit]}{hasLedSuit ? "" : " · void"}</span>}</div>
          <div className="hokm-hand" role="group" aria-label="Your cards">
            {Object.entries(handBySuit).sort(([a], [b]) => Number(a) - Number(b)).flatMap(([, cards]) => cards).map((card, index) => <CardFace key={`${card.suit}-${card.rank}`} card={card} disabled={!playable || !canPlay(card)} onClick={() => playable && canPlay(card) && onMove({ action: "play", card })} />)}
            {!hand.length && <span className="hokm-empty-hand">Your cards will appear here when the hand begins.</span>}
          </div>
        </div>
      )}

      {lastTrick && !trick.length && <div className="hokm-last-result"><span>Last trick</span><b>{playerLabel(players.find((p) => p.seat === lastTrick.winner), lastTrick.winner)} won</b><span>· Team {lastTrick.winner % 2 === 0 ? "A" : "B"}</span></div>}
      <footer className="hokm-footer"><span>Partners sit opposite</span><span>First team to 7 points wins</span><span className="hidden sm:inline">Follow suit when you can</span></footer>
    </section>
  );
}

function PlayerSeat({ seat, player, active, you }: { seat: number; player?: GamePlayerInfo; active: boolean; you: boolean }) {
  return <div className={`hokm-player hokm-player-${seat} ${active ? "hokm-player-active" : ""}`}>
    <span className="hokm-avatar">{playerLabel(player, seat).slice(0, 1).toUpperCase()}</span>
    <span className="min-w-0"><b className="block max-w-28 truncate">{you ? "You" : playerLabel(player, seat)}</b><small>{seat % 2 === 0 ? "Team A" : "Team B"}{active ? " · playing" : ""}</small></span>
  </div>;
}
