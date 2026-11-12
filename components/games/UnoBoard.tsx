"use client";

import { Trans as PersianText } from "@/lib/i18n";
import React, { useState } from "react";
import type { GamePlayerInfo } from "@/lib/games/client";
import {
  UNO_COLORS,
  UNO_WILD_COLOR,
  unoCardGlyph,
  unoCardName,
  unoMayPlay,
  type UnoCard,
} from "@/lib/games/uno";
import type { UnoView } from "./game-ui";

/**
 * The UNO table — one board for both variants.
 *
 * ── WHAT IT DRAWS, AND WHAT IT NEVER DECIDES ─────────────────────────────────
 * Every fact comes from the server's redacted state through `unoFromState`
 * (components/games/game-ui.ts): whose turn it is, the colour in play, which
 * cards are in the viewer's hand, the pile. The board holds no rules — it greys
 * out the cards the ENGINE would refuse (`unoMayPlay`, the same function the
 * server runs before it applies a move) and that is a hint, not a gate.
 *
 * ── HIDDEN INFORMATION IS ABSENT, NOT BLURRED ────────────────────────────────
 * Other hands arrive empty and the draw pile arrives as a count, because the
 * engine's `redact` removed them before the response was built. What the board
 * can still show is table information: how many cards each player holds (which
 * is what an UNO call is made of), how thick the draw pile is, and the whole
 * discard pile — every card in it was played in the open.
 *
 * ── SEATING IS VIEWER-RELATIVE, AND REVERSE DOES NOT MOVE PEOPLE ─────────────
 * You are always at the bottom and play runs to your right, the same mapping
 * Hokm's table uses. A Reverse flips the ARROW — the seats stay where they are,
 * exactly as they do around a real table, because a player who teleported
 * across the felt when somebody played a card would be a board lying about
 * where their friends are sitting.
 *
 * ── MOTION IS CSS, STATE IS SERVER ───────────────────────────────────────────
 * Nothing here runs a timer or an effect. Cards land, the colour ring turns and
 * the UNO badge pops — all keyframed in the stylesheet, keyed off classes the
 * state puts on the tree, so repainting the same state repaints a settled table.
 */

const PLACES = ["top", "right", "bottom", "left"] as const;

const COLOR_NAMES = ["red", "yellow", "green", "blue"] as const;

/** The css suffix of a card's colour — "wild" covers both Wilds. */
function colorClass(card: UnoCard): string {
  return card.color === UNO_WILD_COLOR ? "wild" : COLOR_NAMES[card.color];
}

function playerLabel(player: GamePlayerInfo | undefined, seat: number): string {
  if (!player) return `Player ${seat + 1}`;
  return player.displayName || player.name || player.username || `Player ${seat + 1}`;
}

/** First name only: the seat chips are small, and "Mira Patel" is not a seat. */
function shortName(label: string): string {
  return label.split(" ")[0] ?? label;
}

/**
 * Where a seat sits on screen. Four players: you at the bottom, the next seat
 * in play order on your right, your opposite across. Two players: you at the
 * bottom, your opponent across — the side chairs stay empty.
 */
function visualSeat(seat: number, yourSeat: number | null, seats: 2 | 4): number {
  const me = yourSeat ?? 0;
  if (seats === 2) return seat === me ? 2 : 0;
  return (((me - seat + 2) % 4) + 4) % 4;
}

function CardFace({
  card,
  size = "full",
  live = false,
  dim = false,
  fresh = false,
  onClick,
}: {
  card: UnoCard;
  size?: "full" | "small";
  /** Playable right now: it lifts and takes the pointer. */
  live?: boolean;
  /** The engine would refuse it: it stays flat and refuses the tap. */
  dim?: boolean;
  /** The card just drawn — the only one on offer until you play it or pass. */
  fresh?: boolean;
  onClick?: () => void;
}) {
  const Tag = onClick && live ? "button" : "div";
  return (
    <Tag
      type={Tag === "button" ? "button" : undefined}
      onClick={Tag === "button" ? onClick : undefined}
      aria-label={unoCardName(card)}
      data-card={unoCardName(card)}
      data-color={card.color}
      data-value={card.value}
      className={[
        "uno-card",
        `uno-card-${size}`,
        `uno-card-${colorClass(card)}`,
        live ? "uno-card-live" : "",
        dim ? "uno-card-dim" : "",
        fresh ? "uno-card-fresh" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <span className="uno-card-oval" aria-hidden />
      <span className="uno-card-pip">{unoCardGlyph(card)}</span>
      <span className="uno-card-corner" aria-hidden>
        {unoCardGlyph(card)}
      </span>
    </Tag>
  );
}

/** A face-down card: what an opponent's hand and the draw pile look like. */
function CardBack({ size = "small" }: { size?: "full" | "small" }) {
  return (
    <span className={`uno-card uno-card-back uno-card-${size}`} aria-hidden>
      <span className="uno-card-oval" />
      <span className="uno-card-pip">UNO</span>
    </span>
  );
}

/** Which colour a Wild should be, once somebody has to choose one. */
function ColorPicker({
  onPick,
  waiting,
}: {
  onPick: (color: number) => void;
  /** True while the picker is up for the opening Wild, not for a just-played one. */
  waiting: boolean;
}) {
  return (
    <div className="uno-picker" data-testid="uno-picker">
      <p className="uno-picker-title">
        {waiting ? "Call the colour the Wild opened" : "Which colour?"}
      </p>
      <div className="uno-picker-row">
        {COLOR_NAMES.map((name, index) => (
          <button
            key={name}
            type="button"
            data-testid="uno-color"
            data-color={index}
            onClick={() => onPick(index)}
            aria-label={`Choose ${name}`}
            className={`uno-color-button uno-color-${name}`}
          >
            <span aria-hidden />
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

export function UnoBoard({
  game,
  yourSeat,
  players,
  turnSeat,
  playable,
  onMove,
  size = "full",
}: {
  game: UnoView;
  yourSeat: number | null;
  players: GamePlayerInfo[];
  turnSeat: number | null;
  /** The server's answer to "may this viewer move at all" — the gate, not a hint. */
  playable: boolean;
  onMove: (move: Record<string, unknown>) => void;
  size?: "card" | "full";
}) {
  /** A Wild that has been tapped and is waiting for its colour. */
  const [wild, setWild] = useState<UnoCard | null>(null);

  const seats = game.seats;
  const me = yourSeat;
  const myTurn = playable && me !== null && game.turn === me;
  const hand = me === null ? [] : (game.hands[me] ?? []);
  const top = game.top;
  const color = game.color;
  const finished = game.result !== null;

  /**
   * The picker is open when the player tapped a Wild, or when an opening Wild
   * has left the table waiting for its call — and it closes itself the moment
   * the turn stops being theirs, because the state said so and no effect can
   * race it.
   */
  const pendingWild = myTurn ? wild : null;
  const callingColor = myTurn && game.phase === "color";
  const pickerOpen = pendingWild !== null || callingColor;

  const callColor = (chosen: number) => {
    if (pendingWild) {
      onMove({ action: "play", card: pendingWild, color: chosen });
      setWild(null);
      return;
    }
    onMove({ action: "color", color: chosen });
  };

  const playCard = (card: UnoCard) => {
    if (!myTurn) return;
    // After a draw, the drawn card is the only card the engine will accept.
    if (game.drawn && !(game.drawn.color === card.color && game.drawn.value === card.value)) return;
    if (card.color === UNO_WILD_COLOR) {
      setWild(card);
      return;
    }
    onMove({ action: "play", card });
  };

  const mayPlay = (card: UnoCard) =>
    unoMayPlay(hand, card, top, color as 0 | 1 | 2 | 3 | null) &&
    (game.drawn === null || (game.drawn.color === card.color && game.drawn.value === card.value));

  const handPlayable = hand.some((card) => mayPlay(card));
  const canDraw = myTurn && game.drawn === null && !handPlayable;
  const canPass = myTurn && game.drawn !== null;

  /** The one sentence the table is currently living through. */
  const status = (() => {
    if (finished) return "";
    if (game.phase === "color") return `${playerLabel(playerFor(players, game.turn), game.turn)} calls the colour`;
    if (myTurn) return game.drawn ? "You drew — play it or pass" : handPlayable ? "Your turn" : "Your turn — nothing fits, draw";
    const who = playerLabel(playerFor(players, game.turn), game.turn);
    return `${shortName(who)}'s turn`;
  })();

  const event = (() => {
    const e = game.lastEvent;
    if (!e) return null;
    const who = shortName(playerLabel(playerFor(players, e.seat), e.seat));
    const victim = "victim" in e ? shortName(playerLabel(playerFor(players, e.victim), e.victim)) : "";
    if (e.kind === "play") return `${who} played ${unoCardName(e.card)}`;
    if (e.kind === "skip") return `${who} skipped ${victim}`;
    if (e.kind === "reverse") return `${who} reversed the direction`;
    if (e.kind === "draw") return `${who} hit ${victim} for ${e.n}`;
    return `${who} drew a card`;
  })();

  const verdict = (() => {
    if (!game.result) return "";
    const { winner, reason, points } = game.result;
    if (reason === "resign") return "Conceded";
    if (winner === null) return reason === "exhausted" ? "Out of cards — the round is a draw" : "Draw";
    const scored = winner === me ? "You" : shortName(playerLabel(playerFor(players, winner), winner));
    // What the winner scores is everything the OTHERS still hold — the round's
    // whole point, and the reason the result carries a per-seat tally.
    const gained = points ? points.reduce((sum, held) => sum + held, 0) - (points[winner] ?? 0) : 0;
    return `${scored} went out${gained > 0 ? ` — ${gained} points` : ""}`;
  })();

  return (
    <div
      className={`uno-shell ${size === "card" ? "uno-shell-card" : ""}`}
      data-uno-board=""
      data-uno-seats={seats}
    >
      <div className="uno-aurora" aria-hidden />

      <div className="uno-table">
        {Array.from({ length: seats }, (_, seat) => seat)
          .filter((seat) => seat !== me)
          .map((seat) => {
            const place = PLACES[visualSeat(seat, me, seats)];
            const count = game.handSizes[seat] ?? 0;
            const active = turnSeat === seat;
            return (
              <div
                key={seat}
                data-testid="uno-seat"
                data-seat={seat}
                data-place={place}
                className={`uno-seat uno-place-${place} ${active ? "uno-seat-active" : ""}`}
              >
                <div className="uno-seat-head">
                  <b>{shortName(playerLabel(playerFor(players, seat), seat))}</b>
                  {count === 1 && (
                    <span className="uno-badge" data-testid="uno-badge">
                      UNO!
                    </span>
                  )}
                </div>
                <div className="uno-seat-fan" aria-hidden>
                  {Array.from({ length: Math.min(count, 5) }, (_, i) => (
                    <CardBack key={i} />
                  ))}
                </div>
                <span className="uno-seat-count">
                  {count} card{count === 1 ? "" : "s"}
                </span>
              </div>
            );
          })}

        {/* ── the felt: the draw pile, the discard, and the colour in play ─── */}
        <div className={`uno-felt uno-tint-${color === null ? "none" : COLOR_NAMES[color]}`}>
          <div className="uno-piles">
            <div className="uno-pile uno-pile-draw">
              <span className="uno-pile-stack" aria-hidden>
                <CardBack />
                <CardBack />
              </span>
              <b data-testid="uno-draw-count">{game.drawCount}</b>
              <small>left</small>
            </div>

            <div className="uno-pile uno-pile-discard">
              <span className={`uno-ring uno-tint-ring-${color === null ? "none" : COLOR_NAMES[color]}`} aria-hidden />
              <div data-testid="uno-top" data-color={top.color} data-value={top.value}>
                <CardFace card={top} />
              </div>
              <small data-testid="uno-color-name">
                {color === null ? "colour open" : UNO_COLORS[color]}
              </small>
            </div>

            <div className="uno-direction" data-testid="uno-direction" data-dir={game.dir}>
              {/*
                The glyph has to agree with the seat ring, not with a table seen
                from above. You are at the bottom and the next seat in play order
                is drawn on your RIGHT, so `dir: 1` runs bottom → right → top →
                left: anticlockwise as this board is painted. The old arrow was
                ↻ for both directions, which pointed one way while the sentence
                underneath said the other.
              */}
              <span aria-hidden className={game.dir === 1 ? "uno-arrow uno-arrow-back" : "uno-arrow"}>
                {game.dir === 1 ? "↺" : "↻"}
              </span>
              <small>{seats === 2 ? "two seats" : game.dir === 1 ? "play right" : "play left"}</small>
            </div>
          </div>

          {event && !finished && (
            <p className="uno-event" data-testid="uno-event">
              {event}
            </p>
          )}
          {!finished && (
            <p className="uno-status" data-testid="uno-status" aria-live="polite">
              {status}
            </p>
          )}
        </div>

        {/* ── your seat ─────────────────────────────────────────────────────── */}
        {me !== null && (
        <div
          data-testid="uno-seat"
          data-seat={me ?? -1}
          data-place="bottom"
          className={`uno-seat uno-place-bottom uno-seat-you ${myTurn ? "uno-seat-active" : ""}`}
        >
          <div className="uno-seat-head">
            <b>{me === null ? "You" : shortName(playerLabel(playerFor(players, me), me))}</b>
            {me !== null && game.handSizes[me] === 1 && (
              <span className="uno-badge" data-testid="uno-badge">
                UNO!
              </span>
            )}
          </div>
        </div>
        )}
      </div>

      {pickerOpen && <ColorPicker onPick={callColor} waiting={callingColor} />}

      {!finished && (
        <div className="uno-hand-panel">
          <div className="uno-hand-heading">
            <b><PersianText text={"Your hand"} /></b>
            <span className="uno-hand-hint">
              {hand.length} card{hand.length === 1 ? "" : "s"}
              {myTurn && !handPlayable && game.drawn === null ? " · nothing fits — draw" : ""}
            </span>
            <span className="uno-hand-actions">
              <button
                type="button"
                data-testid="uno-draw"
                disabled={!canDraw}
                onClick={() => onMove({ action: "draw" })}
                className="uno-action uno-action-draw"
              >
                <PersianText text={"Draw"} />
              </button>
              <button
                type="button"
                data-testid="uno-pass"
                disabled={!canPass}
                onClick={() => onMove({ action: "pass" })}
                className="uno-action uno-action-pass"
              >
                <PersianText text={"Pass"} />
              </button>
            </span>
          </div>
          <div className="uno-hand" data-testid="uno-hand">
            {hand.map((card, index) => {
              const live = myTurn && mayPlay(card);
              const dim = myTurn ? !live : false;
              const fresh =
                game.drawn !== null && game.drawn.color === card.color && game.drawn.value === card.value;
              return (
                <CardFace
                  key={`${card.color}-${card.value}-${index}`}
                  card={card}
                  live={live}
                  dim={dim}
                  fresh={fresh}
                  onClick={live ? () => playCard(card) : undefined}
                />
              );
            })}
          </div>
          {game.drawn && (
            <p className="uno-draw-note" data-testid="uno-draw-note">
              <PersianText text={"You drew"} /> {unoCardName(game.drawn)} <PersianText text={"— play it or pass."} />
            </p>
          )}
        </div>
      )}

      {finished && (
        <div className="uno-result" data-testid="uno-result">
          <div className="uno-result-card">
            <span className="uno-result-medal" aria-hidden>
              {game.result?.winner === null ? "🤝" : game.result?.winner === me ? "🏆" : "🎴"}
            </span>
            <b>{verdict}</b>
            {game.result?.points && (
              <div className="uno-result-row">
                {players.map((player) => (
                  <span key={player.userId} data-testid="uno-score" data-seat={player.seat}>
                    <i>{shortName(playerLabel(player, player.seat))}</i>
                    <b>{game.result?.points?.[player.seat] ?? 0}</b>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** The player row for a seat, or undefined when the account is gone. */
function playerFor(players: GamePlayerInfo[], seat: number): GamePlayerInfo | undefined {
  return players.find((player) => player.seat === seat);
}
