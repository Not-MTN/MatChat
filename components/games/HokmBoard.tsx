"use client";

import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import type { GamePlayerInfo } from "@/lib/games/client";
import type { HokmCard } from "@/lib/games/hokm";
import type { HokmView } from "./game-ui";

/**
 * The Hokm table — one board for both variants.
 *
 * ── WHAT IT DRAWS, AND WHAT IT NEVER DECIDES ─────────────────────────────────
 * Every fact here comes from the server's redacted state through `hokmFromState`
 * (components/games/game-ui.ts): whose turn it is, what trump is, which cards
 * are in the viewer's hand, what the last trick was. The board holds no rules —
 * follow-suit is enforced by the engine, and the only "legality" it applies
 * locally is greying out cards the server would refuse, which is a hint and not
 * a gate (`playable` comes from the server's view too).
 *
 * ── SEATING IS VIEWER-RELATIVE ───────────────────────────────────────────────
 * The old board pinned seat 0 to the top of the screen, so three of the four
 * people at the table played looking sideways at themselves. Seats are now
 * placed relative to the viewer: you are always at the bottom and play runs to
 * your right, because the game is dealt and played anticlockwise. The trick on
 * the table uses the same mapping, so the card your left-hand opponent played
 * appears on the left.
 *
 * ── HIDDEN INFORMATION IS ABSENT, NOT BLURRED ────────────────────────────────
 * Other hands arrive as empty arrays and the stock arrives empty, because the
 * engine's `redact` removed them before the response was built. What the board
 * can still show is public table information: how many cards each seat holds,
 * how thick the stock is, and how many have gone to the pile.
 *
 * ── MOTION IS CSS, STATE IS SERVER ───────────────────────────────────────────
 * Nothing here runs a timer or an effect. Cards land, pips pop, the turn ring
 * breathes and the hand toast plays — all of it is keyframed in the
 * stylesheet, keyed off classes the state puts on the tree, so a render that
 * repaints the same state repaints a settled table, and a render that changes
 * the state plays the animation exactly once.
 */

const SUITS = ["♣", "♦", "♥", "♠"] as const;
const SUIT_NAMES = ["Clubs", "Diamonds", "Hearts", "Spades"] as const;
/** Screen positions, by visual seat: the viewer is always at the bottom. */
const PLACES = ["top", "right", "bottom", "left"] as const;

const redSuit = (suit: number) => suit === 1 || suit === 2;
const rankLabel = (rank: number): string =>
  ({ 14: "A", 13: "K", 12: "Q", 11: "J" })[rank as 11 | 12 | 13 | 14] ?? String(rank);
const cardName = (card: HokmCard) => `${rankLabel(card.rank)}${SUITS[card.suit]}`;
const sameCard = (a: HokmCard, b: HokmCard) => a.suit === b.suit && a.rank === b.rank;

function playerLabel(player: GamePlayerInfo | undefined, seat: number): string {
  if (!player) return `Player ${seat + 1}`;
  return player.displayName || player.name || player.username || `Player ${seat + 1}`;
}

/**
 * Where a seat sits on screen. Four players: you at the bottom, the next to act
 * on your right (the deal runs anticlockwise), your partner across. Two players:
 * you at the bottom, your opponent across — the side chairs stay empty.
 */
function visualSeat(seat: number, yourSeat: number | null, seats: 2 | 4): number {
  const me = yourSeat ?? 0;
  if (seats === 2) return seat === me ? 2 : 0;
  return (((me - seat + 2) % 4) + 4) % 4;
}

type CardSize = "full" | "small" | "mini";

function CardFace({
  card,
  size = "full",
  selected = false,
  disabled = false,
  highlight = false,
  onClick,
}: {
  card: HokmCard;
  size?: CardSize;
  selected?: boolean;
  disabled?: boolean;
  /** The winning card of the last trick: it keeps the gold. */
  highlight?: boolean;
  onClick?: () => void;
}) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      disabled={onClick ? disabled : undefined}
      onClick={onClick}
      aria-label={cardName(card)}
      aria-pressed={onClick && selected ? true : undefined}
      className={[
        "hokm-card",
        `hokm-card-${size}`,
        redSuit(card.suit) ? "hokm-card-red" : "hokm-card-black",
        disabled ? "hokm-card-disabled" : "",
        selected ? "hokm-card-picked" : "",
        highlight ? "hokm-card-winner" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <span className="hokm-card-corner">
        <b>{rankLabel(card.rank)}</b>
        <i>{SUITS[card.suit]}</i>
      </span>
      <span className="hokm-card-pip" aria-hidden>
        {SUITS[card.suit]}
      </span>
      <span className="hokm-card-corner hokm-card-corner-bottom">
        <b>{rankLabel(card.rank)}</b>
        <i>{SUITS[card.suit]}</i>
      </span>
    </Tag>
  );
}

/** A card back: what an opponent's hand, the stock and the pile look like. */
function CardBack({ label }: { label: string }) {
  return (
    <span className="hokm-card-back" aria-label={label}>
      <span className="hokm-card-back-medal" aria-hidden>
        ♠
      </span>
    </span>
  );
}

/**
 * Seven points to win. A pip fills the moment a side's score crosses it, and
 * the fill is a CSS transition on the class change — no bookkeeping needed.
 */
function Pips({ count, team }: { count: number; team: 0 | 1 }) {
  return (
    <span className={`hokm-pips hokm-pips-team${team}`} aria-hidden>
      {Array.from({ length: 7 }, (_, i) => (
        <i key={i} className={i < count ? "hokm-pip-on" : ""} />
      ))}
    </span>
  );
}

export function HokmBoard({
  game,
  yourSeat,
  turnSeat,
  players,
  playable,
  onMove,
  size = "full",
}: {
  game: HokmView;
  yourSeat: number | null;
  turnSeat: number | null;
  players: GamePlayerInfo[];
  playable: boolean;
  onMove: (move: Record<string, unknown>) => void;
  size?: "card" | "full";
}) {
  const translateStaticLabel = usePersianText();
  const seats = game.seats;
  const duel = seats === 2;
  const mySeat = yourSeat;
  const hand = mySeat === null ? [] : game.hands[mySeat] ?? [];
  const iAmHakem = mySeat !== null && game.hakem === mySeat;
  const chooseTrump = game.phase === "choose-trump";
  const discarding = game.phase === "discard";
  const drawing = game.phase === "draw";
  const playing = game.phase === "play";
  // The four-player teams come from the SERVER: the second Ace named the
  // hâkem's partner, and {hâkem, partner} is team 0 for the whole match — not
  // necessarily the fixed seats. `null` (the duel, or a pre-hunt state) falls
  // back to the legacy fixed-seat read, which is all such a state contains.
  const teamOf = (seat: number): 0 | 1 =>
    game.team0 ? (game.team0.includes(seat) ? 0 : 1) : ((seat % 2) as 0 | 1);
  const mySide = duel ? (mySeat ?? 0) : teamOf(mySeat ?? 0);

  /** Which SIDE a score row belongs to — the duel scores by seat. */
  const sideLabel = (side: number) =>
    duel
      ? side === (mySeat ?? 0)
        ? "You"
        : playerLabel(players.find((p) => p.seat === 1 - (mySeat ?? 0)), 1 - (mySeat ?? 0))
      : side === 0
        ? "A"
        : "B";
  /** Which side a SEAT plays for, named. */
  const seatSideName = (seat: number) =>
    duel ? playerLabel(players.find((p) => p.seat === seat), seat) : `Team ${teamOf(seat) === 0 ? "A" : "B"}`;

  const ledSuit = game.ledSuit;
  const mustFollow = playing && ledSuit !== null && hand.some((card) => card.suit === ledSuit);
  const canPlay = (card: HokmCard) => !mustFollow || card.suit === ledSuit;

  const waitingFor = (seat: number | null) => playerLabel(players.find((p) => p.seat === seat), seat ?? 0);
  const status = chooseTrump
    ? iAmHakem && playable
      ? "You are the hâkem — call the trump suit"
      : `Waiting for ${waitingFor(game.hakem)} to call trump`
    : discarding
      ? turnSeat === mySeat
        ? `Discard ${iAmHakem ? "three" : "two"} cards, face down`
        : `Waiting for ${waitingFor(turnSeat)} to discard`
      : drawing
        ? turnSeat === mySeat
          ? "Take the card on offer — or pass and the next one is yours"
          : `Waiting for ${waitingFor(turnSeat)} to draw`
        : playable
          ? "Your turn — play a card"
          : `Waiting for ${waitingFor(turnSeat)}`;

  const lastTrick = game.lastTrick;
  const result = game.result;
  const iWon =
    !!result && result.winner !== null && mySeat !== null && (duel ? result.winner === mySeat : teamOf(result.winner) === teamOf(mySeat));
  const drawResult = !!result && result.winner === null;
  const lastLog = game.handLog.length ? game.handLog[game.handLog.length - 1] : null;

  const seatOrder = Array.from({ length: seats }, (_, i) => ((mySeat ?? 0) + (seats - i)) % seats);

  return (
    <section
      className={`hokm-shell ${size === "card" ? "hokm-shell-card" : ""}`}
      aria-label={duel ? "Two-player Hokm board" : "Hokm board"}
      data-hokm-board=""
      data-hokm-seats={seats}
      data-hokm-phase={game.phase}
    >
      <div className="hokm-aurora" aria-hidden />

      <header className="hokm-header">
        <div className="hokm-brand">
          <span className="hokm-logo" aria-hidden>
            ♠
          </span>
          <div>
            <p className="hokm-kicker">{duel ? "Persian trick-taking · duel" : "Persian trick-taking · partners"}</p>
            <h2 className="hokm-title"><PersianText text={"Hokm"} /></h2>
          </div>
        </div>
        <div
          className="hokm-scoreboard"
          aria-label={`Score ${game.score[0]} to ${game.score[1]}`}
          data-testid="hokm-score"
        >
          <span className={`hokm-score-side ${mySide === 0 ? "hokm-score-active" : ""}`}>
            <small>{sideLabel(0)}</small>
            <b>{game.score[0]}</b>
            <Pips count={game.score[0]} team={0} />
          </span>
          <span className="hokm-score-divider" aria-hidden>
            :
          </span>
          <span className={`hokm-score-side ${mySide === 1 ? "hokm-score-active" : ""}`}>
            <small>{sideLabel(1)}</small>
            <b>{game.score[1]}</b>
            <Pips count={game.score[1]} team={1} />
          </span>
          <span className="hokm-score-goal">
            <PersianText text={"Hand"} /> {game.handNo} <PersianText text={"· first to 7"} />
          </span>
        </div>
      </header>

      <div className="hokm-table" data-hokm-table="">
        <div className="hokm-table-glow" aria-hidden />
        <div className="hokm-table-medallion" aria-hidden />

        {seatOrder.map((seat) => {
          const visual = visualSeat(seat, yourSeat, seats);
          const isTurn = turnSeat === seat;
          return (
            <PlayerSeat
              key={seat}
              place={PLACES[visual]}
              name={seat === yourSeat ? "You" : playerLabel(players.find((p) => p.seat === seat), seat)}
              subtitle={
                duel
                  ? seat === game.hakem
                    ? "hâkem"
                    : "defender"
                  : `Team ${teamOf(seat) === 0 ? "A" : "B"}${seat === game.hakem ? " · hâkem" : ""}`
              }
              active={isTurn}
              cards={game.handSizes[seat] ?? 0}
              hakem={seat === game.hakem}
              dealer={seat === game.dealer && !chooseTrump}
              team={duel ? null : teamOf(seat)}
              dataSeat={seat}
            />
          );
        })}

        <div className={`hokm-trick-area ${duel ? "hokm-trick-area-duel" : ""}`} aria-live="polite" data-testid="hokm-trick">
          <div className="hokm-trick-label">
            {playing && game.trick.length ? `${game.trick.length} of ${seats} cards` : `Hand ${game.handNo}`}
          </div>
          <div className="hokm-trick-cards hokm-trick-grid" data-seats={seats}>
            {game.trick.map((entry) => (
              <div
                key={entry.seat}
                className="hokm-trick-card"
                style={{ gridArea: PLACES[visualSeat(entry.seat, yourSeat, seats)] }}
              >
                <CardFace card={entry.card} size="small" />
                <span className="hokm-trick-owner">
                  {entry.seat === yourSeat ? "you" : playerLabel(players.find((p) => p.seat === entry.seat), entry.seat).split(" ")[0]}
                </span>
              </div>
            ))}
            {!game.trick.length && (
              <span className="hokm-empty-trick">
                {chooseTrump
                  ? duel
                    ? "Trump is called from five cards, then both hands are built from the stock"
                    : "The hâkem calls trump from five cards, then everybody is dealt to thirteen"
                  : drawing
                    ? `${game.stockSize} cards left in the stock`
                    : playing
                      ? `${waitingFor(game.hakem)} leads the first trick`
                      : "The winner of a trick leads the next"}
              </span>
            )}
          </div>

          {/* A fresh hand announces itself: the toast mounts when the table
              is bare and plays once — no timer, no effect, one keyframe. */}
          {chooseTrump && <div className="hokm-event-toast"><PersianText text={"Hand"} /> {game.handNo} — the flip has spoken</div>}

          {duel && (
            <div className="hokm-stock" data-testid="hokm-stock">
              <span className="hokm-stock-stack" aria-hidden>
                <i />
                <i />
                <i />
              </span>
              <span className="hokm-stock-label">
                <b>{game.stockSize}</b> <PersianText text={"in stock"} />
              </span>
              <span className="hokm-pile">
                <span className="hokm-pile-stack" aria-hidden>
                  <i />
                  <i />
                </span>
                <span>
                  <b>{game.discarded}</b> <PersianText text={"face down"} />
                </span>
              </span>
            </div>
          )}
        </div>

        {result && (
          <div className="hokm-result-overlay" role="status" data-testid="hokm-result">
            <div className="hokm-result-rays" aria-hidden />
            <div className="hokm-result-card">
              <div className="hokm-result-medal">{iWon ? "♛" : drawResult ? "◈" : "✦"}</div>
              <p className="hokm-result-eyebrow"><PersianText text={"Match complete"} /></p>
              <h3>
                {drawResult
                  ? "A drawn match"
                  : iWon
                    ? duel
                      ? "You won the match"
                      : "Your team takes it"
                    : `${sideLabel(duel ? (result.winner ?? 0) : result.team ?? teamOf(result.winner ?? 0))} takes it`}
              </h3>
              <p className="hokm-result-score">
                <PersianText text={"Final score"} /> {game.score[0]} – {game.score[1]}
              </p>
              {lastLog && (
                <p className="hokm-result-hand">
                  {duel
                    ? `${seatSideName(lastLog.winner)} took the final hand ${lastLog.tricks[0]}–${lastLog.tricks[1]}`
                    : `Team ${lastLog.winner === 0 ? "A" : "B"} took the final hand ${lastLog.tricks[0]}–${lastLog.tricks[1]}`}
                  {lastLog.kot !== "none" && <em> {lastLog.kot === "kot" ? "kot +2" : "hâkem koti +3"}</em>}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      <div className={`hokm-status ${playable ? "hokm-status-live" : ""}`} data-testid="hokm-status">
        <span className="hokm-status-dot" aria-hidden />
        <span className="hokm-status-text">{status}</span>
        {game.trump !== null && (
          <span className="hokm-trump-pill" data-testid="hokm-trump">
            <i className={redSuit(game.trump) ? "hokm-trump-red" : "hokm-trump-black"}>{SUITS[game.trump]}</i>
            <PersianText text={"Trump"} />
          </span>
        )}
        <span className="hokm-tricks" data-testid="hokm-tricks">
          {duel
            ? `Tricks ${game.tricks[0]}–${game.tricks[1]}`
            : `Tricks A ${game.tricks[0]} · B ${game.tricks[1]}`}
        </span>
      </div>

      {chooseTrump ? (
        iAmHakem && playable ? (
          <>
            <div className="hokm-trump-picker" data-testid="hokm-trump-picker">
              <p className="hokm-picker-title"><PersianText text={"Call the trump suit"} /></p>
              <p className="hokm-picker-copy">
                <PersianText text={"Pick the suit you trust from the five cards below — and only those five. It is hokm for the whole hand, and the rest of your cards are dealt after you commit."} />
              </p>
              <div className="hokm-suit-grid">
                {SUITS.map((suit, index) => (
                  <button
                    key={suit}
                    type="button"
                    data-testid="hokm-suit"
                    data-suit={index}
                    className={`hokm-suit-button ${redSuit(index) ? "hokm-suit-red" : "hokm-suit-black"}`}
                    onClick={() => onMove({ action: "trump", suit: index })}
                  >
                    <span className="hokm-suit-glyph" aria-hidden>
                      {suit}
                    </span>
                    <small>{SUIT_NAMES[index]}</small>
                  </button>
                ))}
              </div>
            </div>
            {/* The call is only informed if the five cards are on screen. */}
            <HandPanel
              hand={hand}
              playable={false}
              ledSuit={null}
              mustFollow={false}
              canPlay={() => true}
              onPlay={() => undefined}
              emptyNote="Waiting for the deal."
            />
          </>
        ) : (
          <div className="hokm-hand-panel">
            <div className="hokm-hand-heading">
              <span><PersianText text={"Your cards"} /></span>
              <span className="hokm-hand-hint"><PersianText text={"Face down until the hâkem calls trump"} /></span>
            </div>
            <div className="hokm-hand hokm-hand-fanned" role="group" aria-label={translateStaticLabel("Your face-down cards")}>
              {Array.from({ length: Math.min(game.handSizes[mySeat ?? 0] ?? 0, 5) }, (_, i) => (
                <CardBack key={i} label="A card you have not looked at yet" />
              ))}
            </div>
          </div>
        )
      ) : discarding && turnSeat === mySeat ? (
        <DiscardPanel
          hand={hand}
          count={iAmHakem ? 3 : 2}
          onConfirm={(cards) => onMove({ action: "discard", cards })}
        />
      ) : drawing && turnSeat === mySeat ? (
        <div className="hokm-draw-panel" data-testid="hokm-draw">
          <div className="hokm-draw-text">
            <p className="hokm-picker-title"><PersianText text={"Take it, or let it go"} /></p>
            <p className="hokm-picker-copy">
              <PersianText text={"Keep this card and the next one goes face down to the pile — or throw this one and the next is yours, no choice."} /> {game.stockSize} <PersianText text={"left in the stock."} />
            </p>
          </div>
          <div className="hokm-offer">
            <div className="hokm-offer-card">
              {game.offer ? <CardFace card={game.offer} /> : <CardBack label="The stock is empty" />}
            </div>
            <div className="hokm-draw-actions">
              <button
                type="button"
                data-testid="hokm-take"
                className="hokm-draw-take mc-press"
                onClick={() => onMove({ action: "take" })}
                disabled={!game.offer}
              >
                <PersianText text={"Keep"} /> {game.offer ? cardName(game.offer) : "it"}
              </button>
              <button
                type="button"
                data-testid="hokm-pass"
                className="hokm-draw-pass mc-press"
                onClick={() => onMove({ action: "pass" })}
                disabled={!game.offer || game.stockSize < 2}
              >
                <PersianText text={"Pass — take the next"} />
              </button>
            </div>
          </div>
          {game.lastReveal && game.lastReveal.seat === mySeat && (
            <p className="hokm-reveal">
              <PersianText text={"Last draw: you kept"} /> <b>{cardName(game.lastReveal.kept)}</b>
              {game.lastReveal.thrown ? <> · {cardName(game.lastReveal.thrown)} went to the pile</> : null}
            </p>
          )}
        </div>
      ) : (
        <HandPanel
          hand={hand}
          playable={playable && playing}
          ledSuit={playing ? ledSuit : null}
          mustFollow={mustFollow}
          canPlay={canPlay}
          onPlay={(card) => onMove({ action: "play", card })}
          emptyNote="No cards in hand."
        />
      )}

      {lastTrick && !game.trick.length && !result && (
        <div className="hokm-last-result" data-testid="hokm-last-trick">
          <span className="hokm-last-label"><PersianText text={"Last trick"} /></span>
          <span className="hokm-last-cards" aria-hidden>
            {lastTrick.cards.map((entry) => (
              <CardFace key={`${entry.seat}-${entry.card.suit}-${entry.card.rank}`} card={entry.card} size="mini" highlight={entry.seat === lastTrick.winner} />
            ))}
          </span>
          <b>
            {lastTrick.winner === yourSeat
              ? "You took it"
              : `${playerLabel(players.find((p) => p.seat === lastTrick.winner), lastTrick.winner)} took it`}
          </b>
          <span className="hokm-last-side">
            · {duel ? `trick ${game.trickNo}` : `Team ${teamOf(lastTrick.winner) === 0 ? "A" : "B"}`}
          </span>
        </div>
      )}

      {game.handLog.length > 0 && (
        <div className="hokm-handlog" data-testid="hokm-handlog">
          {game.handLog.slice(-4).map((record) => (
            <span key={record.hand} className={`hokm-handlog-row ${record.kot === "none" ? "" : "hokm-kot"}`}>
              <b><PersianText text={"Hand"} /> {record.hand}</b>
              {duel ? playerLabel(players.find((p) => p.seat === record.winner), record.winner) : `Team ${record.winner === 0 ? "A" : "B"}`}
              {record.tricks[0]}–{record.tricks[1]}
              {record.kot !== "none" && <em>{record.kot === "kot" ? "kot +2" : "hâkem koti +3"}</em>}
              <i>+{record.points}</i>
            </span>
          ))}
        </div>
      )}

      <footer className="hokm-footer">
        <span>{duel ? "Two players, thirteen tricks" : "Partners sit opposite"}</span>
        <span><PersianText text={"First to 7 points"} /></span>
        <span className="hokm-footer-extra"><PersianText text={"A 7–0 sweep is kot"} /></span>
      </footer>
    </section>
  );
}

/**
 * The viewer's cards, sorted by suit and rank. One component because three
 * phases show a hand (the trump call, play, and the moment between tricks) and
 * they must not disagree about how a hand is laid out.
 */
function HandPanel({
  hand,
  playable,
  ledSuit,
  mustFollow,
  canPlay,
  onPlay,
  emptyNote,
}: {
  hand: HokmCard[];
  playable: boolean;
  ledSuit: number | null;
  mustFollow: boolean;
  canPlay: (card: HokmCard) => boolean;
  onPlay: (card: HokmCard) => void;
  emptyNote: string;
}) {
  const translateStaticLabel = usePersianText();
  const bySuit = hand.reduce<Record<number, HokmCard[]>>((groups, card) => {
    (groups[card.suit] ??= []).push(card);
    return groups;
  }, {});
  return (
    <div className="hokm-hand-panel">
      <div className="hokm-hand-heading">
        <span>
          <PersianText text={"Your hand"} /> <b>{hand.length}</b>
        </span>
        {ledSuit !== null && (
          <span className={`hokm-hand-hint ${mustFollow ? "hokm-hand-hint-strong" : ""}`}>
            <PersianText text={"Must follow"} /> {SUITS[ledSuit]}
            {mustFollow ? "" : " · you are void"}
          </span>
        )}
      </div>
      <div className="hokm-hand" role="group" aria-label={translateStaticLabel("Your cards")} data-testid="hokm-hand">
        {Object.entries(bySuit)
          .sort(([a], [b]) => Number(a) - Number(b))
          .flatMap(([, cards]) => [...cards].sort((a, b) => b.rank - a.rank))
          .map((card) => (
            <CardFace
              key={`${card.suit}-${card.rank}`}
              card={card}
              disabled={!playable || !canPlay(card)}
              onClick={() => playable && canPlay(card) && onPlay(card)}
            />
          ))}
        {!hand.length && <span className="hokm-empty-hand">{emptyNote}</span>}
      </div>
    </div>
  );
}

/** The two-player discard: pick exactly three (hâkem) or two, then commit. */
function DiscardPanel({
  hand,
  count,
  onConfirm,
}: {
  hand: HokmCard[];
  count: number;
  onConfirm: (cards: HokmCard[]) => void;
}) {
  const translateStaticLabel = usePersianText();
  // Local to this panel by design: it mounts only while the discard is open, so
  // the selection cannot outlive the phase it belongs to (and no effect is
  // needed to clear it).
  const [picked, setPicked] = useState<HokmCard[]>([]);
  const toggle = (card: HokmCard) =>
    setPicked((current) =>
      current.some((c) => sameCard(c, card))
        ? current.filter((c) => !sameCard(c, card))
        : current.length < count
          ? [...current, card]
          : current
    );
  return (
    <div className="hokm-hand-panel hokm-discard-panel" data-testid="hokm-discard">
      <div className="hokm-hand-heading">
        <span>
          <PersianText text={"Discard"} /> <b>{count}</b> <PersianText text={"cards"} />
        </span>
        <button
          type="button"
          className="hokm-discard-confirm mc-press"
          disabled={picked.length !== count}
          onClick={() => onConfirm(picked)}
        >
          {picked.length === count ? "Throw them away" : `${picked.length}/${count} chosen`}
        </button>
      </div>
      <p className="hokm-picker-copy hokm-discard-note"><PersianText text={"They go face down — your opponent never sees them."} /></p>
      <div className="hokm-hand" role="group" aria-label={translateStaticLabel("Cards to discard")}>
        {hand.map((card) => (
          <CardFace
            key={`${card.suit}-${card.rank}`}
            card={card}
            selected={picked.some((c) => sameCard(c, card))}
            onClick={() => toggle(card)}
          />
        ))}
      </div>
    </div>
  );
}

function PlayerSeat({
  place,
  name,
  subtitle,
  active,
  cards,
  hakem,
  dealer,
  team,
  dataSeat,
}: {
  place: string;
  name: string;
  subtitle: string;
  active: boolean;
  cards: number;
  hakem: boolean;
  dealer: boolean;
  /** 0/1 in the four-player game, null in the duel — teams are the game's own. */
  team: 0 | 1 | null;
  dataSeat: number;
}) {
  const translateStaticLabel = usePersianText();
  return (
    <div
      className={[
        "hokm-player",
        `hokm-place-${place}`,
        team !== null ? `hokm-team-${team}` : "",
        active ? "hokm-player-active" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-seat={dataSeat}
      data-testid="hokm-seat"
    >
      <span className="hokm-avatar" aria-hidden>
        {name.slice(0, 1).toUpperCase()}
      </span>
      <span className="hokm-player-name">
        <b className="hokm-player-title">{name}</b>
        <small className="hokm-player-sub">
          {subtitle}
          {active ? " · playing" : ""}
        </small>
      </span>
      <span className="hokm-seat-meta">
        {hakem && (
          <span className="hokm-role hokm-role-hakem" title={translateStaticLabel("Hâkem — called trump this hand")}>
            ♛
          </span>
        )}
        {dealer && (
          <span className="hokm-role hokm-role-dealer" title={translateStaticLabel("Dealer")}>
            ⌂
          </span>
        )}
        <span className="hokm-count" title={`${cards} cards`}>
          {cards}
        </span>
      </span>
    </div>
  );
}
