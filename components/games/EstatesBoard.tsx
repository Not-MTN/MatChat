"use client";

import React, { useState } from "react";
import type { GamePlayerInfo } from "@/lib/games/client";
import { estatesLegalMoves, type EstatesState, type EstatesMove } from "@/lib/games/estates/engine";
import type { EstatesView, EstatesTradeView, EstatesLogView } from "./game-ui";

/**
 * The MatChat Estates table — one component for 2–8 chairs and every map.
 *
 * ── SERVER IS THE ONLY REFEREE ──────────────────────────────────────────────
 * Every number on this board — purses, rents, liens, the bid standing, the
 * charge on the debt floor — comes from the redacted view the server sent.
 * The ONE thing recomputed locally is the HINT LIST itself
 * (`estatesLegalMoves`, the very function the server runs), imported from the
 * shared engine module the way UnoBoard imports `unoMayPlay`: the buttons are
 * just that list rendered. A tap the engine would refuse is a button this
 * board does not draw — so a refusal can only ever mean "the table moved".
 *
 * ── DATA-DRIVEN BOARD, FOREVER ──────────────────────────────────────────────
 * Tiles, groups and palette all come from the map inside the state. Nothing
 * here knows "Forty spaces on Founder's Row": a loop of N spaces sits on an
 * (N/4 + 1)×(N/4 + 1) ring by arithmetic, so a second map ships as data and
 * this component never notices. Token identities are generic seat mascots —
 * ORIGINAL designs no board game shipped before this one.
 *
 * ── MOTION IS MOUNT-ONLY ────────────────────────────────────────────────────
 * No timers, no effects: the dice tumble and the tokens land because REACT
 * remounts them when the state arrives (keyed by the facts they show), and
 * CSS animates the mount. Repaint the same state and nothing moves — and the
 * sheet's global prefers-reduced-motion collapse settles the whole table.
 */

/* ── Identity and voices ──────────────────────────────────────────────────── */

const SEAT_HUES = ["#f08a4b", "#5ea8ff", "#58c98b", "#e065ae", "#f0c84b", "#8a7bff", "#4bb7c9", "#b1d45f"];

/**
 * The city's mascots — one per chair. Chosen to exist nowhere else: not the
 * hat, not the dog, not the fighting machine of any older board. A mascot
 * belongs to a CHAIR, not a person, so the same guest always recognizes the
 * table from above.
 */
const SEAT_MASCOTS = ["🦊", "🦉", "🐸", "🦌", "🐝", "🦔", "🐺", "🐿"];

/* ── the honest cubes: pip maps, face layout, and resting orientations ── */
/** pip positions as [x%, y%] on a die face, value 1..6. */
const CUBE_PIPS: Record<number, [number, number][]> = {
  1: [[50, 50]],
  2: [[28, 28], [72, 72]],
  3: [[24, 24], [50, 50], [76, 76]],
  4: [[28, 28], [72, 28], [28, 72], [72, 72]],
  5: [[26, 26], [74, 26], [50, 50], [26, 74], [74, 74]],
  6: [[28, 24], [28, 50], [28, 76], [72, 24], [72, 50], [72, 76]],
};
/** which value sits on which physical face (opposites sum to 7, as dice are made). */
const CUBE_FACES: { v: number; pos: "front" | "back" | "right" | "left" | "top" | "bottom" }[] = [
  { v: 1, pos: "front" },
  { v: 6, pos: "back" },
  { v: 2, pos: "right" },
  { v: 5, pos: "left" },
  { v: 3, pos: "top" },
  { v: 4, pos: "bottom" },
];
/** resting orientation per die (die 0 leans right, die 1 mirrors) so the rolled value faces the table. */
const CUBE_ORIENT: [Record<number, string>, Record<number, string>] = [
  { 1: "rotateX(-18deg) rotateY(14deg)", 6: "rotateX(-18deg) rotateY(194deg)", 2: "rotateX(-18deg) rotateY(-76deg)", 5: "rotateX(-18deg) rotateY(104deg)", 3: "rotateX(72deg) rotateY(14deg)", 4: "rotateX(-108deg) rotateY(14deg)" },
  { 1: "rotateX(-14deg) rotateY(-14deg)", 6: "rotateX(-14deg) rotateY(166deg)", 2: "rotateX(-14deg) rotateY(-104deg)", 5: "rotateX(-14deg) rotateY(76deg)", 3: "rotateX(76deg) rotateY(-14deg)", 4: "rotateX(-104deg) rotateY(-14deg)" },
];
/**
 * Result confetti: a deterministic scatter (LCG, fixed seed) so server and
 * client paint the identical burst — 36 paper squares, each popping in under
 * one staggered beat. Pure layout: no JS timers, ever.
 */
const CONFETTI: { l: number; t: number; d: number; h: number; r: number; s: number }[] = (() => {
  let seed = 20260923;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  return Array.from({ length: 36 }, () => ({
    l: Math.round(rnd() * 1000) / 10,
    t: Math.round(rnd() * 1000) / 10,
    d: Math.round(rnd() * 110) / 100,
    h: Math.floor(rnd() * 360),
    r: Math.round(rnd() * 540 - 270),
    s: Math.round(60 + rnd() * 40) / 10,
  }));
})();

/** The Estates coin. Original glyph, same in every amount. */
export const fmtCoin = (n: number): string => `◈${n}`;

function playerLabel(player: GamePlayerInfo | undefined, seat: number): string {
  if (!player) return `Player ${seat + 1}`;
  return player.displayName || player.name || player.username || `Player ${seat + 1}`;
}
function shortName(label: string): string {
  return label.split(" ")[0] ?? label;
}
function playerFor(players: GamePlayerInfo[], seat: number): GamePlayerInfo | undefined {
  return players.find((p) => p.seat === seat);
}

/* ── Tiles ────────────────────────────────────────────────────────────────── */

interface TileProps {
  index: number;
  space: Record<string, unknown>;
  deed?: { owner: number | null; houses: number; mortgaged: boolean } | null;
  flare: { key: number; kind: "land" | "salary" } | null;
  side: "bottom" | "left" | "top" | "right";
  corner: boolean;
  selected: boolean;
  onPick: (index: number) => void;
}

const KIND_GLYPH: Record<string, string> = {
  go: "→",
  rail: "✈",
  utility: "◇",
  tax: "⚖",
  draw: "✉",
  jail: "🔒",
  free: "⛲",
  "goto-jail": "⛔",
};

function Tile({ index, space, deed, side, corner, selected, flare, onPick }: TileProps) {
  const kind = space.kind as string;
  const name = (space.name as string) ?? (kind === "draw" ? "✉" : kind);
  const price = (space.price as number) ?? null;
  const amount = (space.amount as number) ?? null;
  const color = (space.color as string) ?? null;
  const owner = deed?.owner ?? null;
  return (
    <button
      type="button"
      data-testid="estates-tile"
      data-space={index}
      data-kind={kind}
      data-side={side}
      data-corner={corner ? "1" : undefined}
      onClick={() => onPick(index)}
      aria-label={name}
      title={name}
      className={[
        "estates-tile",
        `estates-tile-side-${side}`,
        `estates-tile-kind-${kind}`,
        corner ? "estates-tile-corner" : "",
        selected ? "estates-tile-selected" : "",
        flare !== null ? "estates-tile-flare" : "",
        deed?.mortgaged ? "estates-tile-liened" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {color && !corner && <i className="estates-tile-band" style={{ background: color }} aria-hidden />}
      <span className="estates-tile-face">
        {kind !== "property" && KIND_GLYPH[kind] && <span className="estates-tile-glyph" aria-hidden>{KIND_GLYPH[kind]}</span>}
        <span className="estates-tile-name">{kind === "draw" ? "✉ " + name : name}</span>
      </span>
      {price !== null && <span className="estates-tile-price">{fmtCoin(price)}</span>}
      {amount !== null && <span className="estates-tile-price">{fmtCoin(amount)}</span>}
      {owner !== null && (
        <span className="estates-tile-ownerchip" style={{ background: SEAT_HUES[owner % SEAT_HUES.length] }} aria-hidden>
          {SEAT_MASCOTS[owner % SEAT_MASCOTS.length]}
        </span>
      )}
      {deed && deed.houses > 0 && (
        <span key={`${index}-${deed.houses}`} className="estates-tile-houses" data-houses={deed.houses} aria-label={deed.houses === 5 ? "hotel" : `${deed.houses} houses`}>
          {deed.houses === 5 ? (
            <i className="est-hotel" aria-hidden />
          ) : (
            Array.from({ length: deed.houses }, (_, h) => <i key={h} className="est-house" aria-hidden />)
          )}
        </span>
      )}
      {deed?.mortgaged && <span className="estates-tile-lien" aria-hidden>⛓</span>}
      {flare !== null && <i key={flare.key} className={`estates-tile-flare-ring estates-flare-${flare.kind}`} aria-hidden />}
    </button>
  );
}

/* ── The travelling log ───────────────────────────────────────────────────── */

function sentenceOf(
  ev: EstatesLogView,
  game: EstatesView,
  players: GamePlayerInfo[]
): { icon: string; text: string } | null {
  const who = shortName(playerLabel(playerFor(players, ev.seat), ev.seat));
  const otherName = ev.other === undefined || ev.other === null ? null : shortName(playerLabel(playerFor(players, ev.other), ev.other));
  const spaceName = ev.space !== undefined ? ((game.spaces[ev.space]?.name as string) ?? `space ${ev.space}`) : null;
  const deckName = ev.deck ? (game.decks.find((d) => d.id === ev.deck)?.name ?? ev.deck) : null;
  const coin = ev.amount ?? 0;
  switch (ev.kind) {
    case "start": return { icon: "🏁", text: "The table sits down" };
    case "roll": return { icon: "🎲", text: `${who} rolled ${(ev.dice ?? []).join(" + ")}` };
    case "salary": return { icon: "↻", text: `${who} collected the ${fmtCoin(coin)} salary` };
    case "land": return spaceName ? { icon: "", text: `${who} landed on ${spaceName}` } : null; // folded into bigger news
    case "card": return { icon: "✉", text: `${who} drew from ${deckName ?? "the well"}${ev.card ? ` — ${game.cardTexts[ev.card] ?? ev.card}` : ""}` };
    case "buy": return { icon: "🔑", text: `${who} bought ${spaceName} for ${fmtCoin(coin)}` };
    case "pass": return { icon: "🕊", text: `${who} let ${spaceName} ride` };
    case "auction-open": return { icon: "🔨", text: `${spaceName} went on the block` };
    case "bid": return { icon: "⬆", text: `${who} bid ${fmtCoin(coin)}` };
    case "auction": return { icon: "🔨", text: `${who} took ${spaceName} for ${fmtCoin(coin)}` };
    case "rent": return { icon: "💸", text: `${who} paid ${fmtCoin(coin)} rent to ${otherName ?? "the bank"}` };
    case "tax": return { icon: "⚖", text: `${who} paid ${fmtCoin(coin)} on ${spaceName ?? "the levy"}` };
    case "jackpot": return { icon: "⛲", text: `${who} scooped ${fmtCoin(coin)} from the Fountain` };
    case "fine": return { icon: "🔒", text: `${who} paid ${fmtCoin(coin)} to walk out` };
    case "key": return { icon: "🗝", text: `${who} used a stamped key` };
    case "debt": return { icon: "📜", text: `${who} owes ${fmtCoin(coin)}${otherName ? ` to ${otherName}` : ""} — the floor opened` };
    case "settle": return { icon: "✅", text: `${who} settled ${fmtCoin(coin)}${otherName ? ` with ${otherName}` : " the charge"}` };
    case "build": return { icon: "🏗", text: `${who} built on ${spaceName}` };
    case "sell": return { icon: "🏚", text: `${who} sold lumber on ${spaceName} for ${fmtCoin(coin)}` };
    case "mortgage": return { icon: "⛓", text: `${who} put a lien on ${spaceName} for ${fmtCoin(coin)}` };
    case "redeem": return { icon: "🕊", text: `${who} lifted the lien on ${spaceName}` };
    case "trade-open": return { icon: "💼", text: `${who} laid an offer for ${otherName}` };
    case "trade": return { icon: "🤝", text: `${who} and ${otherName} shook on it` };
    case "trade-no": return { icon: "🙅", text: `${who} declined the offer` };
    case "concede": return { icon: "🏳", text: `${who} stood up from the table` };
    case "bankrupt": return { icon: "💥", text: `${who} went broke${otherName ? ` paying ${otherName}` : ""}` };
    case "finish": return { icon: "🏆", text: "The gavel fell one last time" };
    default: return null;
  }
}

/* ── The board ────────────────────────────────────────────────────────────── */

export function EstatesBoard({
  game,
  state,
  yourSeat,
  players,
  playable,
  onMove,
  size = "full",
}: {
  game: EstatesView;
  /** The raw redacted state — used ONLY for the hint list (estatesLegalMoves), never painted. */
  state: Record<string, unknown>;
  yourSeat: number | null;
  players: GamePlayerInfo[];
  playable: boolean;
  onMove: (move: EstatesMove) => void;
  size?: "card" | "full";
}) {
  const me = yourSeat;
  const you = me !== null ? game.players[me] : null;
  const finished = game.result !== null;
  const floor: number | null = finished
    ? null
    : game.phase.t === "auction"
      ? (game.phase.bidders[game.phase.cursor] ?? null)
      : game.phase.t === "trade"
        ? game.phase.offer.to
        : game.turn;
  const myTurn = playable && me !== null && !finished && floor === me;
  const full = size === "full";

  /** The honest hints — the same function plus the same state the server judges by. */
  let hints: ReturnType<typeof estatesLegalMoves> | null = null;
  try {
    hints = myTurn || game.phase.t === "trade" || game.phase.t === "debt"
      ? estatesLegalMoves(state as unknown as EstatesState)
      : null;
  } catch {
    hints = null;
  }
  const actions = hints && (hints.actor === floor || floor === null) ? hints.actions : [];
  const has = (action: EstatesMove["action"]) => actions.includes(action);

  // Selected space for the inspector.
  const [picked, setPicked] = useState<number | null>(null);
  const [hallOpen, setHallOpen] = useState<null | "city" | "log">(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [bidDraft, setBidDraft] = useState<number | null>(null);

  // Trade composer draft (the recipient's copy — accept/decline — is not a draft).
  const [tradeDraft, setTradeDraft] = useState<{
    to: number;
    giveMoney: number;
    takeMoney: number;
    giveSpaces: number[];
    takeSpaces: number[];
    giveKeys: number;
    takeKeys: number;
  } | null>(null);

  /* ── geometry: a loop of N on an N/4+1 ring ── */
  const n = game.spaces.length;
  const quarter = Math.floor(n / 4);
  const ring = n >= 4 && n % 4 === 0 ? quarter + 1 : 0;
  /** screen row/col (1-based) for a space index; departure sits bottom-right. */
  const tilePos = (index: number): { row: number; col: number } | null => {
    if (ring === 0) return null;
    if (index <= quarter) return { row: ring, col: ring - index }; // bottom row, right→left
    if (index <= 2 * quarter) return { row: ring - (index - quarter), col: 1 }; // left col, bottom→top
    if (index <= 3 * quarter) return { row: 1, col: index - 2 * quarter + 1 }; // top row, left→right
    return { row: index - 3 * quarter + 1, col: ring }; // right col, top→bottom
  };
  const tileSide = (index: number): "bottom" | "left" | "top" | "right" =>
    index <= quarter ? "bottom" : index <= 2 * quarter ? "left" : index <= 3 * quarter ? "top" : "right";
  const isCorner = (index: number) => ring > 0 && index % quarter === 0;


  /* ── helpers reused inside the shelves & overlays ── */
  const myDeedIndexes = (owner: number) =>
    game.deeds.map((d, i) => (d && d.owner === owner ? i : -1)).filter((i) => i >= 0);

  const sendTrade = () => {
    const d = tradeDraft;
    if (!d || me === null) return;
    onMove({
      action: "trade-offer",
      to: d.to,
      giveMoney: d.giveMoney || undefined,
      takeMoney: d.takeMoney || undefined,
      giveKeys: d.giveKeys || undefined,
      takeKeys: d.takeKeys || undefined,
      giveSpaces: d.giveSpaces.length ? d.giveSpaces : undefined,
      takeSpaces: d.takeSpaces.length ? d.takeSpaces : undefined,
    });
    setTradeDraft(null);
    setTradeOpen(false);
  };

  const tradeEmpty = (d: NonNullable<typeof tradeDraft>) =>
    d.giveMoney === 0 && d.takeMoney === 0 && d.giveKeys === 0 && d.takeKeys === 0 && d.giveSpaces.length === 0 && d.takeSpaces.length === 0;

  /** A compact terms sentence for an offer — used in the overlay and the log. */
  const offerText = (offer: EstatesTradeView): string => {
    const side = (money: number, spaces: number[], keys: number): string => {
      const bits: string[] = [];
      if (money > 0) bits.push(fmtCoin(money));
      for (const s of spaces) bits.push((game.spaces[s]?.name as string) ?? `space ${s}`);
      if (keys > 0) bits.push(`${keys} key${keys === 1 ? "" : "s"}`);
      return bits.length ? bits.join(" + ") : "nothing";
    };
    return `${side(offer.giveMoney, offer.giveSpaces, offer.giveKeys)}  ⇄  ${side(offer.takeMoney, offer.takeSpaces, offer.takeKeys)}`;
  };

  /* ── status line; the card reveal under the keep's arm ── */
  const floorName = floor !== null ? shortName(playerLabel(playerFor(players, floor), floor)) : "the table";
  const status = (() => {
    if (finished) return "";
    const ph = game.phase;
    if (ph.t === "debt") return `The floor is ${myTurn ? "yours" : `${shortName(playerLabel(playerFor(players, game.turn), game.turn))}'s`} — ${fmtCoin(ph.amount)} owed${ph.creditor !== null ? ` to ${shortName(playerLabel(playerFor(players, ph.creditor), ph.creditor))}` : ""} ; raise it or fall`;
    if (ph.t === "trade") {
      const o = ph.offer;
      const byName = shortName(playerLabel(playerFor(players, o.by), o.by));
      if (me === o.to) return `${byName} laid an offer on the table — yours to answer`;
      if (me === o.by) return "Waiting on the answer…";
      return `${byName} and ${shortName(playerLabel(playerFor(players, o.to), o.to))} are talking`;
    }
    if (ph.t === "auction") {
      const sp = (game.spaces[ph.space]?.name as string) ?? "the block";
      if (myTurn) return ph.topBidder === null ? `${sp} is on the block — open anywhere or fold` : `${sp} stands at ${fmtCoin(ph.topBid)} — raise or fold`;
      return `${sp} on the block; the gavel walks the ring`;
    }
    if (ph.t === "offer") {
      const sp = (game.spaces[ph.space]?.name as string) ?? "this street";
      if (myTurn) return `${sp} — buy it or let it ride`;
      return `${shortName(playerLabel(playerFor(players, game.turn), game.turn))} is weighing ${sp}`;
    }
    if (myTurn) return you?.inJail ? "You're in the Lockup — roll doubles, or buy your way out" : game.doubles > 0 ? "Doubles — roll again" : "Your turn";
    return `${floorName}'s turn`;
  })();

  const logSorted = [...game.log].sort((a, b) => b.n - a.n);
  const latestCard = logSorted.find((ev) => ev.kind === "card" && ev.card);
  const cardReveal =
    latestCard && latestCard.n > (logSorted.find((ev) => ev.kind === "roll")?.n ?? -1)
      ? { deckName: game.decks.find((d) => d.id === latestCard.deck)?.name ?? "the well", text: game.cardTexts[latestCard.card!] ?? latestCard.card!, seat: latestCard.seat, key: latestCard.n }
      : null;

  const logLines = logSorted
    .slice(0, 7)
    .map((ev) => ({ n: ev.n, ...sentenceOf(ev, game, players) }))
    .filter((l) => l.text)
    .slice(0, 5);

  /* ── the table lamp: the last tile somebody touched still glows ── */
  const lastLand = logSorted.find((ev) => ev.kind === "land" && ev.space !== undefined);
  const newest = logSorted[0]?.n ?? -1;
  const landFlare =
    !finished && lastLand && lastLand.n >= newest - 5
      ? { space: lastLand.space!, key: lastLand.n, kind: "land" as const }
      : null;
  /* ── and the salary glints at the departure the moment somebody collects ── */
  const lastSalary = logSorted.find((ev) => ev.kind === "salary");
  const salaryFlare =
    !finished && lastSalary && lastSalary.n >= newest - 3 && lastSalary.n > (lastLand?.n ?? -1)
      ? { space: 0, key: lastSalary.n, kind: "salary" as const }
      : null;
  const flareFor = (index: number): { key: number; kind: "land" | "salary" } | null =>
    salaryFlare && salaryFlare.space === index
      ? salaryFlare
      : landFlare && landFlare.space === index
        ? landFlare
        : null;

  const auction = game.phase.t === "auction" ? game.phase : null;

  /* ── render ── */
  return (
    <div className={`estates-shell ${full ? "" : "estates-shell-card"}`} data-estates-board="" data-seats={game.seats}>
      <div className="estates-aurora" aria-hidden />

      {/* ── the ring ── */}
      <div className="estates-stage">
        {ring > 0 ? (
          <div
            className="estates-ring"
            style={{ gridTemplateColumns: `repeat(${ring}, minmax(0,1fr))`, gridTemplateRows: `repeat(${ring}, minmax(0,1fr))` }}
            data-testid="estates-ring"
          >
            {game.spaces.map((space, index) => {
              const pos = tilePos(index);
              if (!pos) return null;
              return (
                <div key={index} style={{ gridRow: pos.row, gridColumn: pos.col }} className="estates-cell">
                  <Tile
                    index={index}
                    space={space}
                    deed={game.deeds[index]}
                    side={tileSide(index)}
                    corner={isCorner(index)}
                    selected={picked === index}
                    flare={flareFor(index)}
                    onPick={(i) => setPicked(i)}
                  />
                </div>
              );
            })}

            {/* the keep: name, wells, dice, fountain, status, headlines */}
            <div className="estates-keep" style={{ gridRow: `2 / ${ring}`, gridColumn: `2 / ${ring}` }}>
              <span className="estates-wordmark" aria-hidden><em>M·C</em><i /><u>ESTATES</u><i /></span>
              <div className="estates-keep-top">
                <span className="estates-table-name">{game.mapName}</span>
                <span className="estates-decks">
                  {game.decks.map((d) => (
                    <i key={d.id} className="estates-deck" title={`${d.name} pile`}>
                      <span className="estates-deck-stack" aria-hidden>
                        <b>{game.deckRemaining[d.id] ?? 0}</b>
                      </span>
                      {d.name} · {game.deckRemaining[d.id] ?? 0}
                    </i>
                  ))}
                </span>
              </div>
              {game.lastRoll && !finished && (
                <div
                  className="estates-dice"
                  data-testid="estates-dice"
                  aria-label={`last roll ${game.lastRoll.join(", ")}`}
                  key={game.log.length > 0 ? `${game.log[game.log.length - 1]!.n}-${game.lastRoll.join("")}` : game.lastRoll.join("")}
                >
                  {game.lastRoll.map((v, i) => (
                    <span key={i} className={`est-cube est-cube-${i}`} data-v={v} style={{ transform: CUBE_ORIENT[i > 0 ? 1 : 0][v ?? 1] }}>
                      {CUBE_FACES.map((f) => (
                        <i key={f.v} className={`est-cube-face est-cube-face-${f.pos} ${f.v === v ? "est-front" : ""}`}>
                          {CUBE_PIPS[f.v].map(([x, y], k) => (
                            <b key={k} style={{ left: `${x}%`, top: `${y}%` }} />
                          ))}
                        </i>
                      ))}
                    </span>
                  ))}
                </div>
              )}
              {cardReveal && !finished && full && (
                <p className="estates-reveal" data-testid="estates-reveal" key={cardReveal.key}>
                  <i aria-hidden>✉</i>
                  <span><b>{cardReveal.deckName}</b> says: {cardReveal.text}</span>
                </p>
              )}
              {game.pot > 0 && <p className="estates-pot" data-testid="estates-pot">⛲ {fmtCoin(game.pot)} waits at the rest</p>}
              {!finished && (
                <p className="estates-status" data-testid="estates-status" aria-live="polite">{status}</p>
              )}
              {logLines.length > 0 && (
                <ul className="estates-headlines" data-testid="estates-headlines">
                  {logLines.slice(0, 3).map((l) => (
                    <li key={l.n}>{l.icon ? `${l.icon} ` : ""}{l.text}</li>
                  ))}
                </ul>
              )}
            </div>

            {/* ── the runway: every chair's token stands where the engine last put it ── */}
            <div className="estates-runway" aria-hidden="true">
              {game.players.map((p, seat) => {
                const pos = tilePos(p.position);
                if (!pos) return null;
                const ox = (seat % 3) - 1;
                const oy = (Math.floor(seat / 3) % 3) - 1;
                /* which leg glides late is derived from the destination edge alone, so the
                   token walks the felt like the track — along one edge, then around the corner. */
                const edge = tileSide(p.position);
                return (
                  <i
                    key={seat}
                    data-testid="estates-token"
                    data-seat={seat}
                    data-space={p.position}
                    className={`estates-token-x ${edge === "top" || edge === "bottom" ? "tok-late-x" : ""}`}
                    style={{ left: `${(((pos.col - 0.5) / ring) * 100).toFixed(4)}%` }}
                  >
                    <i
                      className={`estates-token ${seat === floor && !p.eliminated ? "estates-token-active" : ""} ${p.eliminated ? "estates-token-ghost" : ""} ${!p.eliminated && p.inJail ? "estates-token-jailed" : ""}`}
                      style={{
                        top: `${(((pos.row - 0.5) / ring) * 100).toFixed(4)}%`,
                        background: SEAT_HUES[seat % SEAT_HUES.length],
                        ["--ox" as string]: `${ox * 30}%`,
                        ["--oy" as string]: `${oy * 30}%`,
                      }}
                    >
                      <span>{SEAT_MASCOTS[seat % SEAT_MASCOTS.length]}</span>
                    </i>
                  </i>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="estates-status">This map&rsquo;s loop needs a multiple of four to sit at a table.</p>
        )}
      </div>

      {/* ── the shelf: whose turn, what they may do ── */}
      {!finished && (
        <div className="estates-shelf" data-testid="estates-shelf">
          <div className="estates-shelf-actions">
            {game.phase.t === "decide" && myTurn && (
              <>
                <button type="button" data-testid="estates-roll" className="estates-btn estates-btn-primary" onClick={() => onMove({ action: "roll" })}>
                  {you?.inJail ? "Try for doubles" : "Roll the dice"}
                </button>
                {has("pay-fine") && (
                  <button type="button" data-testid="estates-pay-fine" className="estates-btn" onClick={() => onMove({ action: "pay-fine" })}>
                    Pay the {fmtCoin(game.rules.jailFine)} fine
                  </button>
                )}
                {has("use-key") && (
                  <button type="button" data-testid="estates-use-key" className="estates-btn" onClick={() => onMove({ action: "use-key" })}>
                    Use a key 🗝
                  </button>
                )}
              </>
            )}
            {game.phase.t === "offer" && myTurn && (
              <>
                {has("buy") && (
                  <button type="button" data-testid="estates-buy" className="estates-btn estates-btn-primary" onClick={() => onMove({ action: "buy" })}>
                    Buy {(game.spaces[game.phase.space]?.name as string) ?? "it"} · {fmtCoin((game.spaces[game.phase.space]?.price as number) ?? 0)}
                  </button>
                )}
                <button type="button" data-testid="estates-pass" className="estates-btn" onClick={() => onMove({ action: "pass" })}>
                  {game.rules.auctions ? "Send to auction" : "Let it ride"}
                </button>
              </>
            )}
            {game.phase.t === "end" && myTurn && (
              <button type="button" data-testid="estates-end" className="estates-btn estates-btn-primary" onClick={() => onMove({ action: "end" })}>
                End turn
              </button>
            )}

            {/* the ever-present drawers */}
            <span className="estates-shelf-tools">
              {has("trade-offer") && !finished && (
                <button
                  type="button"
                  data-testid="estates-open-trade"
                  className={`estates-btn estates-btn-ghost ${tradeOpen ? "estates-btn-lit" : ""}`}
                  onClick={() => {
                    const opening = !tradeOpen;
                    setTradeOpen(opening);
                    if (opening && me !== null && tradeDraft === null) {
                      const counterpart = (hints?.tradeableWith ?? game.players.map((p, s) => (p.eliminated || s === me ? -1 : s)).filter((s) => s >= 0))[0] ?? null;
                      if (counterpart !== null) {
                        setTradeDraft({ to: counterpart, giveMoney: 0, takeMoney: 0, giveSpaces: [], takeSpaces: [], giveKeys: 0, takeKeys: 0 });
                      }
                    }
                  }}
                >
                  💼 Trade
                </button>
              )}
              <button
                type="button"
                data-testid="estates-open-city"
                className={`estates-btn estates-btn-ghost ${hallOpen === "city" ? "estates-btn-lit" : ""}`}
                onClick={() => setHallOpen(hallOpen === "city" ? null : "city")}
              >
                🏦 City hall
              </button>
              <button
                type="button"
                data-testid="estates-open-log"
                className={`estates-btn estates-btn-ghost ${hallOpen === "log" ? "estates-btn-lit" : ""}`}
                onClick={() => setHallOpen(hallOpen === "log" ? null : "log")}
              >
                📜 Log
              </button>
            </span>
          </div>

          {game.phase.t === "debt" && game.turn === me && me !== null && (
            <p className="estates-debt-banner" data-testid="estates-debt-banner">
              📜 You owe {fmtCoin(game.phase.amount)}{game.phase.creditor !== null ? ` to ${shortName(playerLabel(playerFor(players, game.phase.creditor), game.phase.creditor))}` : " the bank"}.
              Sell lumber, lay a lien, or ask a friend — {fmtCoin(Math.max(0, game.phase.amount - (you?.cash ?? 0)))} to raise.
            </p>
          )}
        </div>
      )}

      {/* ── the rail of chairs ── */}
      <div className="estates-rail" data-testid="estates-rail">
        {players.map((player) => {
          const view = game.players[player.seat];
          if (!view) return null;
          const active = floor === player.seat;
          return (
            <div
              key={player.userId}
              data-testid="estates-seat"
              data-seat={player.seat}
              className={[
                "estates-seat",
                active ? "estates-seat-active" : "",
                view.eliminated ? "estates-seat-out" : "",
              ].filter(Boolean).join(" ")}
              style={{ ["--seat" as string]: SEAT_HUES[player.seat % SEAT_HUES.length] }}
            >
              <span className="estates-seat-mascot" aria-hidden>{SEAT_MASCOTS[player.seat % SEAT_MASCOTS.length]}</span>
              <b className="estates-seat-name">
                {player.seat === me ? "You" : shortName(playerLabel(player, player.seat))}
                {view.inJail && <span aria-label="in the lockup"> 🔒</span>}
              </b>
              <span className="estates-seat-fig" data-testid="estates-seat-cash">{view.eliminated ? "out" : fmtCoin(view.cash)}</span>
              <span className="estates-seat-meta">
                {myDeedIndexes(player.seat).length} deed{myDeedIndexes(player.seat).length === 1 ? "" : "s"}
                {view.jailFreeCards > 0 ? ` · 🗝${view.jailFreeCards}` : ""}
                {view.inJail ? ` · 🔒 try ${view.jailAttempts} of ${game.rules.jailTurns}` : ""}
              </span>
            </div>
          );
        })}
      </div>

      {/* ── drawers: city hall, the full log ── */}
      {hallOpen === "city" && me !== null && !finished && (
        <div className="estates-hall" data-testid="estates-hall">
          <HallView
            game={game}
            seat={me}
            actions={actions}
            hints={hints}
            picked={picked}
            onPick={setPicked}
            onMove={onMove}
          />
        </div>
      )}
      {hallOpen === "log" && !finished && (
        <div className="estates-log" data-testid="estates-log">
          <ul>
            {logSorted.map((ev) => {
              const s = sentenceOf(ev, game, players);
              if (!s) return null;
              return (
                <li key={ev.n} data-testid="estates-log-line">
                  <i aria-hidden>{s.icon}</i>
                  <span>{s.text}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* ── the inspector: one tile, read aloud ── */}
      {picked !== null && !finished && (
        <div className="estates-inspector" data-testid="estates-inspector" data-space={picked}>
          <div className="estates-inspector-card">
            <EstatesStreetCard view={game} players={players} index={picked} />
            {(() => {
              const ivDeed = game.deeds[picked] ?? null;
              const ivKind = (game.spaces[picked]?.kind as string) ?? "";
              const ivOpen =
                ivDeed !== null &&
                ivDeed.owner === me &&
                me !== null &&
                myTurn &&
                !finished &&
                (game.phase.t === "decide" || game.phase.t === "end");
              if (!ivOpen) return null;
              const ivCan = (dir: "build" | "sell" | "mortgage" | "redeem"): boolean => {
                if (!hints || !actions.includes(dir)) return false;
                const list =
                  dir === "build" ? hints.buildable
                  : dir === "sell" ? hints.sellable
                  : dir === "mortgage" ? hints.mortgageable
                  : hints.redeemable;
                return (list ?? []).includes(picked);
              };
              const verbs: { dir: "build" | "sell" | "mortgage" | "redeem"; label: string; testid: string }[] = [
                ...(ivKind === "property"
                  ? [
                      { dir: "build" as const, label: "Raise lumber", testid: "build" },
                      { dir: "sell" as const, label: "Sell lumber", testid: "sell" },
                    ]
                  : []),
                { dir: "mortgage" as const, label: "Lay lien", testid: "lien" },
                { dir: "redeem" as const, label: "Lift lien", testid: "lift" },
              ];
              if (!verbs.some((v) => ivCan(v.dir))) return null;
              return (
                <div className="estates-inspector-verbs" data-testid="estates-inspector-verbs">
                  {verbs.map((v) => (
                    <button
                      key={v.dir}
                      type="button"
                      className="estates-mini"
                      data-testid={`estates-iv-${v.testid}`}
                      disabled={!ivCan(v.dir)}
                      onClick={() => {
                        onMove({ action: v.dir, space: picked });
                        setPicked(null);
                      }}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              );
            })()}
            <button type="button" aria-label="Close" className="estates-inspector-x" onClick={() => setPicked(null)}>✕</button>
          </div>
        </div>
      )}

      {/* ── the auction overlay: the gavel in the middle of the board ── */}
      {auction && !finished && (
        <div className="estates-overlay" data-testid="estates-auction" role="dialog" aria-label="Auction">
          <div className="estates-overlay-card">
            <EstatesStreetCard view={game} players={players} index={auction.space} />
            <p className="estates-auction-cry" aria-live="polite">
              <span className="estates-gavel" key={`${auction.topBid}-${auction.topBidder ?? "x"}`} aria-hidden>⚒</span>
              {auction.topBid === 0
                ? "Opens anywhere — first coin sets the table"
                : `${fmtCoin(auction.topBid)} on the table`}
            </p>
            <div className="estates-auction-hands">
              {auction.bidders.map((seat) => (
                <span
                  key={seat}
                  className={`estates-auction-paddle ${auction.bidders[auction.cursor] === seat ? "estates-auction-paddle-up" : ""} ${auction.topBidder === seat ? "estates-auction-paddle-top" : ""}`}
                  style={{ ["--seat" as string]: SEAT_HUES[seat % SEAT_HUES.length] }}
                >
                  <i aria-hidden>{SEAT_MASCOTS[seat % SEAT_MASCOTS.length]}</i>
                  {shortName(playerLabel(playerFor(players, seat), seat))}
                  {auction.topBidder === seat && <b>{fmtCoin(auction.topBid)}</b>}
                </span>
              ))}
            </div>
            {myTurn ? (
              (() => {
                const min = hints?.bidMin ?? 1;
                const max = hints?.bidMax ?? 0;
                const draft = bidDraft ?? min;
                const clamped = Math.min(Math.max(draft, min), Math.max(min, max));
                return (
                  <div className="estates-bidbar" data-testid="estates-bidbar">
                    <button type="button" className="estates-btn estates-btn-step" disabled={max < min} onClick={() => setBidDraft(clamped + 10)}>+10</button>
                    <button type="button" className="estates-btn estates-btn-step" disabled={max < min} onClick={() => setBidDraft(clamped + 50)}>+50</button>
                    <button type="button" className="estates-btn estates-btn-step" disabled={max < min} onClick={() => setBidDraft(clamped - 10 > min ? clamped - 10 : min)}>−10</button>
                    <button
                      type="button"
                      data-testid="estates-bid"
                      className="estates-btn estates-btn-primary"
                      disabled={max < min}
                      onClick={() => { onMove({ action: "bid", amount: clamped }); setBidDraft(null); }}
                    >
                      Bid {fmtCoin(clamped)}
                    </button>
                    <button type="button" data-testid="estates-fold" className="estates-btn" onClick={() => { onMove({ action: "fold" }); setBidDraft(null); }}>
                      Fold
                    </button>
                  </div>
                );
              })()
            ) : (
              <p className="estates-auction-watch">
                {auction.topBid === 0
                  ? "Going quiet — someone's about to name an opener."
                  : `${shortName(playerLabel(playerFor(players, auction.topBidder!), auction.topBidder!))} holds it at ${fmtCoin(auction.topBid)}. Going once…`}
              </p>
            )}
          </div>
        </div>
      )}

      {/* ── the trade overlay: compose here, answer there ── */}
      {game.phase.t === "trade" && !tradeOpen && !finished && (
        <div className="estates-overlay" data-testid="estates-trade-overlay" role="dialog" aria-label="Trade">
          <div className="estates-overlay-card estates-overlay-card-trade">
            <p className="estates-overlay-kicker">💼 on the table</p>
            <TradeTerms game={game} offer={game.phase.offer} players={players} />
            {me === game.phase.offer.to ? (
              <div className="estates-trade-answers">
                <button type="button" data-testid="estates-trade-accept" className="estates-btn estates-btn-primary" onClick={() => onMove({ action: "trade-answer", accept: true })}>
                  Shake on it
                </button>
                <button type="button" data-testid="estates-trade-decline" className="estates-btn" onClick={() => onMove({ action: "trade-answer", accept: false })}>
                  Decline
                </button>
              </div>
            ) : me === game.phase.offer.by ? (
              <p className="estates-auction-watch">Waiting on the answer…</p>
            ) : (
              <p className="estates-auction-watch" data-testid="estates-trade-banner">An envelope between them — not yours to judge, only to watch flutter past.</p>
            )}
          </div>
        </div>
      )}

      {tradeOpen && tradeDraft !== null && me !== null && !finished && (
        <div className="estates-overlay" role="dialog" aria-label="Compose a trade">
          <div className="estates-overlay-card estates-overlay-card-trade" data-testid="estates-trade">
            <div className="estates-trade-head">
              <b>Offer to {shortName(playerLabel(playerFor(players, tradeDraft.to), tradeDraft.to))}</b>
              <span className="estates-trade-who">
                {game.players
                  .map((p, seat) => (p.eliminated || seat === me ? -1 : seat))
                  .filter((s) => s >= 0)
                  .map((seat) => (
                    <button
                      key={seat}
                      type="button"
                      data-testid="estates-trade-counterpart"
                      className={`estates-chip ${tradeDraft.to === seat ? "estates-chip-on" : ""}`}
                      style={{ ["--chip" as string]: SEAT_HUES[seat % SEAT_HUES.length] }}
                      onClick={() => setTradeDraft({ ...tradeDraft, to: seat, takeSpaces: tradeDraft.takeSpaces.filter((s) => myDeedIndexes(seat).includes(s)) })}
                    >
                      {SEAT_MASCOTS[seat % SEAT_MASCOTS.length]} {shortName(playerLabel(playerFor(players, seat), seat))}
                    </button>
                  ))}
              </span>
              <button type="button" aria-label="Close trade" className="estates-inspector-x" onClick={() => setTradeOpen(false)}>✕</button>
            </div>

            {/* the envelope grades itself: the sets each side would complete, warned aloud */}
            <div className="estates-trade-cols">
              {(["give", "take"] as const).map((dir) => {
                const seat = dir === "give" ? (me as number) : tradeDraft.to;
                const money = dir === "give" ? tradeDraft.giveMoney : tradeDraft.takeMoney;
                const keys = dir === "give" ? tradeDraft.giveKeys : tradeDraft.takeKeys;
                const pickedSpaces = dir === "give" ? tradeDraft.giveSpaces : tradeDraft.takeSpaces;
                const moneyCap = game.players[seat]?.cash ?? 0;
                const keyCap = game.players[seat]?.jailFreeCards ?? 0;
                return (
                  <div key={dir} className="estates-trade-col" data-dir={dir}>
                    <b className="estates-trade-col-name">
                      {dir === "give" ? "You offer" : `${shortName(playerLabel(playerFor(players, tradeDraft.to), tradeDraft.to))} offers`}
                    </b>
                    <div className="estates-trade-row">
                      <button type="button" className="estates-btn estates-btn-step" disabled={money <= 0}
                        onClick={() => setTradeDraft({ ...tradeDraft, [dir === "give" ? "giveMoney" : "takeMoney"]: Math.max(0, money - 10) })}>−</button>
                      <span data-testid={`estates-trade-${dir}-money`}>{fmtCoin(money)}</span>
                      <button type="button" className="estates-btn estates-btn-step" disabled={money >= moneyCap}
                        onClick={() => setTradeDraft({ ...tradeDraft, [dir === "give" ? "giveMoney" : "takeMoney"]: Math.min(moneyCap, money + 10) })}>+</button>
                      {keys > 0 || keyCap > 0 ? (
                        <span className="estates-trade-row">
                          <button type="button" className="estates-btn estates-btn-step" disabled={keys <= 0}
                            onClick={() => setTradeDraft({ ...tradeDraft, [dir === "give" ? "giveKeys" : "takeKeys"]: Math.max(0, keys - 1) })}>−</button>
                          <span data-testid={`estates-trade-${dir}-keys`}>🗝 {keys}</span>
                          <button type="button" className="estates-btn estates-btn-step" disabled={keys >= keyCap}
                            onClick={() => setTradeDraft({ ...tradeDraft, [dir === "give" ? "giveKeys" : "takeKeys"]: Math.min(keyCap, keys + 1) })}>+</button>
                        </span>
                      ) : null}
                    </div>
                    <div className="estates-trade-deeds">
                      {myDeedIndexes(seat).length === 0 && <span className="estates-trade-none">no deeds yet</span>}
                      {myDeedIndexes(seat).map((i) => {
                        const on = pickedSpaces.includes(i);
                        return (
                          <button
                            key={i}
                            type="button"
                            data-testid={`estates-trade-${dir}-deed`}
                            data-space={i}
                            className={`estates-chip ${on ? "estates-chip-on" : ""}`}
                            style={{ ["--chip" as string]: (game.spaces[i]?.color as string) ?? "#888" }}
                            onClick={() =>
                              setTradeDraft({
                                ...tradeDraft,
                                [dir === "give" ? "giveSpaces" : "takeSpaces"]: on
                                  ? pickedSpaces.filter((s) => s !== i)
                                  : [...pickedSpaces, i],
                              })
                            }
                          >
                            {(game.spaces[i]?.name as string) ?? `space ${i}`}
                          </button>
                        );
                      })}
                    </div>
                    {(() => {
                      const colForesight = foresightFor(game, [[me as number, tradeDraft.takeSpaces], [tradeDraft.to, tradeDraft.giveSpaces]]);
                      const gaining = dir === "give" ? colForesight.get(tradeDraft.to) : colForesight.get(me as number);
                      return (
                        <>
                          <ForesightChips badges={gaining ?? []} />
                          <small className="estates-trade-purse">purse after the coin · {fmtCoin(Math.max(0, moneyCap - money))}</small>
                        </>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
            <div className="estates-trade-foot">
              <span className="estates-trade-terms" data-testid="estates-trade-terms">
                {tradeEmpty(tradeDraft) ? "An envelope with nothing in it convinces nobody." : offerText({ by: me, to: tradeDraft.to, giveMoney: tradeDraft.giveMoney, giveSpaces: tradeDraft.giveSpaces, giveKeys: tradeDraft.giveKeys, takeMoney: tradeDraft.takeMoney, takeSpaces: tradeDraft.takeSpaces, takeKeys: tradeDraft.takeKeys })}
              </span>
              <button
                type="button"
                data-testid="estates-trade-send"
                className="estates-btn estates-btn-primary"
                disabled={tradeEmpty(tradeDraft)}
                onClick={sendTrade}
              >
                Lay it on the table
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── the gavel falls: results ── */}
      {finished && (
        <div className="estates-result" data-testid="estates-result">
          <div className="estates-result-card" key={game.log.length}>
            <span className="estates-confetti" aria-hidden>
              {CONFETTI.map((c, i) => (
                <b
                  key={i}
                  style={{
                    left: `${c.l}%`,
                    top: `${c.t}%`,
                    width: `${c.s}px`,
                    height: `${Math.max(3, c.s * 0.42)}px`,
                    background: `hsl(${c.h}, 82%, 64%)`,
                    animationDelay: `${c.d}s`,
                    ["--rz" as string]: `${c.r}deg`,
                  }}
                />
              ))}
            </span>
            <span className="estates-result-medal" aria-hidden>
              {game.result?.winner === null ? "🏙" : game.result?.winner === me ? "🏆" : "🏙"}
            </span>
            <b data-testid="estates-result-line">
              {game.result?.winner === null
                ? "The city holds nobody"
                : game.result?.winner === me
                  ? game.result.reason === "bankruptcy"
                    ? "You broke them all — the city is yours"
                    : game.result.reason === "resign"
                      ? "The table stood up — last one sitting wins"
                      : "The city is yours"
                  : game.result?.reason === "bankruptcy"
                    ? `${shortName(playerLabel(playerFor(players, game.result.winner), game.result.winner))} owns the city — the last purse fell`
                    : game.result?.reason === "resign"
                      ? `${shortName(playerLabel(playerFor(players, game.result.winner), game.result.winner))} takes the table — the others stood`
                      : `${shortName(playerLabel(playerFor(players, game.result!.winner!), game.result!.winner!))} takes the city`}
            </b>
            {game.result?.order && game.result.order.length > 1 && (
              <div className="estates-result-row" data-testid="estates-result-row">
                {game.result.order
                  .filter((seat) => players.some((p) => p.seat === seat))
                  .slice(0, 4)
                  .map((seat, place) => (
                    <span key={seat} data-place={place + 1}>
                      <i>{place === 0 ? "🥇" : place === 1 ? "🥈" : place === 2 ? "🥉" : `${place + 1}.`}</i>
                      <b>{seat === me ? "You" : shortName(playerLabel(playerFor(players, seat), seat))}</b>
                      <small>{game.result?.wealth ? fmtCoin(game.result.wealth[seat] ?? 0) : ""}</small>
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

/* ── Trade terms, read both directions with the map's own names ───────────── */

/**
 * Trade foresight: for every chair touched by a proposed exchange, which color
 * sets the deal would COMPLETE (before < size, after === size). Derived from
 * the redacted view alone — the same numbers any sharp player is counting in
 * their head, surfaced before anyone shakes on it.
 */
function foresightFor(
  view: EstatesView,
  /** [seat, deeds that seat would GAIN] — losses are read from current owners. */
  transfers: [number, number[]][]
): Map<number, { group: string; color: string }[]> {
  const sizes = new Map<string, number>();
  const members = new Map<string, { indexes: number[]; color: string }>();
  for (let i = 0; i < view.spaces.length; i++) {
    const sp = view.spaces[i] as { group?: string; color?: string } | undefined;
    if (!sp?.group) continue;
    sizes.set(sp.group, (sizes.get(sp.group) ?? 0) + 1);
    const entry = members.get(sp.group) ?? { indexes: [], color: sp.color ?? "#888" };
    entry.indexes.push(i);
    members.set(sp.group, entry);
  }
  const before = (seat: number, i: number) => view.deeds[i]?.owner === seat;
  const afterOwner = new Map<number, number | null>(view.deeds.map((d, i) => [i, d?.owner ?? null]));
  const involved = new Set<number>();
  for (const [seat, gained] of transfers) {
    involved.add(seat);
    for (const s of gained) {
      const prev = afterOwner.get(s);
      if (prev !== null && prev !== undefined && prev !== seat) involved.add(prev);
      afterOwner.set(s, seat);
    }
  }
  const out = new Map<number, { group: string; color: string }[]>();
  for (const seat of involved) {
    const completes: { group: string; color: string }[] = [];
    for (const [group, size] of sizes) {
      if (size < 2) continue;
      const idx = members.get(group)!.indexes;
      const had = idx.filter((i) => before(seat, i)).length;
      const will = idx.filter((i) => afterOwner.get(i) === seat).length;
      if (had < size && will === size) completes.push({ group, color: members.get(group)!.color });
    }
    if (completes.length > 0) out.set(seat, completes);
  }
  return out;
}

/** The little ⚡ chips a foresight map renders as, one per completed set. */
function ForesightChips({ badges }: { badges: { group: string; color: string }[] }) {
  if (badges.length === 0) return null;
  return (
    <div className="estates-trade-foresight" data-testid="estates-trade-foresight">
      {badges.map((b) => (
        <span key={b.group} className="estates-foresight-badge" style={{ ["--chip" as string]: b.color }}>
          ⚡ completes the {b.group} set
        </span>
      ))}
    </div>
  );
}

/**
 * The street card — rent ladder, price, holder. Shared by the auction overlay
 * (data-testid estates-auction) and the always-on inspector sticker.
 */
function EstatesStreetCard({ view, players, index }: { view: EstatesView; players: GamePlayerInfo[]; index: number }) {
  const sp = view.spaces[index] as Record<string, unknown>;
  const deed = view.deeds[index] ?? null;
  const kind = sp.kind as string;
  return (
    <div className="estates-streetcard" style={{ ["--chip" as string]: (sp.color as string) ?? "#888" }}>
      <div className="estates-streetcard-band" style={{ background: (sp.color as string) ?? "#666" }} aria-hidden />
      <b>{(sp.name as string) ?? kind}</b>
      {kind === "property" && Array.isArray(sp.rent) && (
        <ol className="estates-streetcard-ladder">
          {(sp.rent as number[]).map((r, i) => (
            <li key={i}>
              <i>{i === 5 ? "★ hotel" : i === 0 ? "empty" : "●".repeat(i)}</i>
              <b>{fmtCoin(r)}</b>
            </li>
          ))}
        </ol>
      )}
      {kind === "rail" && Array.isArray(sp.rent) && (
        <p className="estates-streetcard-note">rent by stations held: {(sp.rent as number[]).map((r, i) => `${i + 1}✈ ${fmtCoin(r)}`).join(" · ")}</p>
      )}
      {typeof sp.price === "number" && <p className="estates-streetcard-price">price {fmtCoin(sp.price)}</p>}
      {typeof sp.amount === "number" && <p className="estates-streetcard-price">levy {fmtCoin(sp.amount)}</p>}
      {deed && (
        <p className="estates-streetcard-deed">
          {deed.owner === null ? "unclaimed" : `held by ${shortName(playerLabel(playerFor(players, deed.owner), deed.owner))}`}
          {deed.mortgaged ? " · liened⛓" : ""}
        </p>
      )}
    </div>
  );
}

function TradeTerms({ game, offer, players }: { game: EstatesView; offer: EstatesTradeView; players: GamePlayerInfo[] }) {
  const foresight = foresightFor(game, [
    [offer.by, offer.takeSpaces],
    [offer.to, offer.giveSpaces],
  ]);
  /* after-coin purse per side: what hands over costs, what comes back saves */
  const purseAfter = (seat: number): number => {
    if (seat === offer.by) return (game.players[seat]?.cash ?? 0) - offer.giveMoney + offer.takeMoney;
    if (seat === offer.to) return (game.players[seat]?.cash ?? 0) + offer.giveMoney - offer.takeMoney;
    return game.players[seat]?.cash ?? 0;
  };
  const strip = (seat: number, money: number, spaces: number[], keys: number, dir: "hands over" | "receives") => (
    <div className="estates-terms-side">
      <b>
        <i aria-hidden>{SEAT_MASCOTS[seat % SEAT_MASCOTS.length]}</i> {shortName(playerLabel(playerFor(players, seat), seat))}
        <small>{dir}</small>
      </b>
      <div className="estates-terms-bits">
        {money > 0 && <span className="estates-chip estates-chip-on" style={{ ["--chip" as string]: "#e8c76a" }}>{fmtCoin(money)}</span>}
        {spaces.map((s) => (
          <span key={s} className="estates-chip estates-chip-on" style={{ ["--chip" as string]: (game.spaces[s]?.color as string) ?? "#888" }}>
            {(game.spaces[s]?.name as string) ?? `space ${s}`}
          </span>
        ))}
        {keys > 0 && <span className="estates-chip estates-chip-on" style={{ ["--chip" as string]: "#8a7bff" }}>🗝 {keys}</span>}
        {money === 0 && spaces.length === 0 && keys === 0 && <span className="estates-trade-none">nothing</span>}
      </div>
      <ForesightChips badges={foresight.get(seat) ?? []} />
      <small className="estates-terms-purse">purse after the coin · {fmtCoin(purseAfter(seat))}</small>
    </div>
  );
  return (
    <div className="estates-terms" data-testid="estates-terms">
      {strip(offer.by, offer.giveMoney, offer.giveSpaces, offer.giveKeys, "hands over")}
      <div className="estates-terms-mid" aria-hidden>⇄</div>
      {strip(offer.to, offer.takeMoney, offer.takeSpaces, offer.takeKeys, "hands over")}
    </div>
  );
}

/* ── City hall: one seat's streets, with the verbs the engine listed ───────── */

function HallView({
  game,
  seat,
  actions,
  hints,
  picked,
  onPick,
  onMove,
}: {
  game: EstatesView;
  seat: number;
  actions: EstatesMove["action"][];
  hints: ReturnType<typeof estatesLegalMoves> | null;
  picked: number | null;
  onPick: (i: number | null) => void;
  onMove: (m: EstatesMove) => void;
}) {
  const deedIndexes = game.deeds.map((d, i) => (d && d.owner === seat ? i : -1)).filter((i) => i >= 0);
  const byGroup = new Map<string, number[]>();
  const others: number[] = [];
  for (const i of deedIndexes) {
    const g = (game.spaces[i]?.group as string) ?? null;
    if (g) byGroup.set(g, [...(byGroup.get(g) ?? []), i]);
    else others.push(i);
  }
  const act = (dir: "build" | "sell" | "mortgage" | "redeem", space: number) => {
    onMove({ action: dir, space });
    onPick(null);
  };
  const can = (dir: "build" | "sell" | "mortgage" | "redeem", space: number): boolean => {
    if (!actions.includes(dir) || !hints) return false;
    const list =
      dir === "build" ? hints.buildable
      : dir === "sell" ? hints.sellable
      : dir === "mortgage" ? hints.mortgageable
      : hints.redeemable;
    return (list ?? []).includes(space);
  };
  const title = (dir: "build" | "sell" | "mortgage" | "redeem", i: number): string => {
    const sp = game.spaces[i] as { houseCost?: number; price?: number };
    if (dir === "build") return `◈${sp.houseCost}` + (game.rules.evenBuild ? " · the street rises together" : "");
    if (dir === "sell") return `gets ◈${Math.floor((sp.houseCost ?? 0) / 2)} back`;
    if (dir === "mortgage") return `raises ◈${Math.floor((sp.price ?? 0) / 2)}`;
    return `pays ◈${Math.ceil(Math.floor((sp.price ?? 0) / 2) * 1.1)} to lift it`;
  };
  return (
    <>
      <div className="estates-hall-head">
        <b>Your streets</b>
        <span className="estates-hall-hint">liens and lumber, per the engine&rsquo;s own list</span>
      </div>
      {deedIndexes.length === 0 && <p className="estates-hall-empty">No deeds yet — the city is still open.</p>}
      {[...byGroup.entries()].map(([group, indexes]) => (
        <div key={group} className="estates-hall-group" data-testid="estates-hall-group">
          <b className="estates-hall-group-name" style={{ ["--chip" as string]: (game.spaces[indexes[0]!]?.color as string) ?? "#888" }}>
            {group}
          </b>
          {indexes.map((i) => {
            const deed = game.deeds[i]!;
            const sp = game.spaces[i] as { name?: string };
            return (
              <div key={i} className="estates-hall-deed" data-testid="estates-hall-deed" data-space={i}>
                <i className="estates-hall-band" style={{ background: (game.spaces[i]?.color as string) ?? "#888" }} aria-hidden />
                <span className="estates-hall-name">
                  {sp.name}
                  {deed.houses > 0 && <em>{deed.houses === 5 ? " ★" : " " + "●".repeat(deed.houses)}</em>}
                  {deed.mortgaged && <em className="estates-hall-lien"> ⛓ liened</em>}
                </span>
                <span className="estates-hall-verbs">
                  <button type="button" className="estates-mini" data-testid="estates-verb-build" disabled={!can("build", i)}
                    title={title("build", i)}
                    onClick={() => act("build", i)}>Build</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-sell" disabled={!can("sell", i)}
                    title={title("sell", i)}
                    onClick={() => act("sell", i)}>Sell</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-lien" disabled={!can("mortgage", i)}
                    title={title("mortgage", i)}
                    onClick={() => act("mortgage", i)}>Lien</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-lift" disabled={!can("redeem", i)}
                    title={title("redeem", i)}
                    onClick={() => act("redeem", i)}>Lift</button>
                </span>
              </div>
            );
          })}
        </div>
      ))}
      {others.length > 0 && (
        <div className="estates-hall-group" data-testid="estates-hall-group" data-group="other">
          <b className="estates-hall-group-name">holdings</b>
          {others.map((i) => {
            const deed = game.deeds[i]!;
            const sp = game.spaces[i] as { name?: string; kind?: string };
            return (
              <div key={i} className="estates-hall-deed" data-testid="estates-hall-deed" data-space={i}>
                <span className="estates-hall-name">
                  {sp.kind === "rail" ? "✈ " : "◇ "}{sp.name}
                  {deed.mortgaged && <em className="estates-hall-lien"> ⛓ liened</em>}
                </span>
                <span className="estates-hall-verbs">
                  <button type="button" className="estates-mini" data-testid="estates-verb-lien" disabled={!can("mortgage", i)}
                    title={title("mortgage", i)}
                    onClick={() => act("mortgage", i)}>Lien</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-lift" disabled={!can("redeem", i)}
                    title={title("redeem", i)}
                    onClick={() => act("redeem", i)}>Lift</button>
                </span>
              </div>
            );
          })}
        </div>
      )}
      {picked !== null && (
        <p className="estates-hall-picked">Reading tile #{picked} — the inspector closes when you act on it.</p>
      )}
    </>
  );
}
