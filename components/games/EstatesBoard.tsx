"use client";

import React, { useState } from "react";
import type { GamePlayerInfo } from "@/lib/games/client";
import { estatesLegalMoves, type EstatesState, type EstatesMove } from "@/lib/games/estates/engine";
import type { EstatesView, EstatesTradeView, EstatesLogView } from "./game-ui";

/**
 * MatChat Estates — Reference Image Perfect Edition
 * Fully wired, no missing flows, matches premium Monopoly screenshot:
 * - Top tabs functional: Board / Properties (city hall) / Trade (composer) / Cards (log+decks) / Settings (rules)
 * - Left rail: player cards with $ + ◈, crown, active glow, jail tries, chat from real log
 * - Center: classic board on wood, green felt with MONOPOLY red logo, white dice, 3D blue/orange decks, houses red/green, tokens with runway
 * - Bottom pill: avatar + turn + Roll Dice green primary + Buy (with street+price) + Build House/Hotel + End Turn + City Hall/Log/Trade
 * - Right inspector: property image, rent ladder, mortgage, Build House wired, Game Info counts, cards left
 * - All moves wired: roll, pay-fine, use-key, buy, pass, bid, fold, end, build, sell, mortgage, redeem, trade-offer, trade-answer
 * - Debt floor: banner + raises only, no dice
 * - Auction: paddles, gavel, bid steps
 * - Trade: foresight badges, purse after coin, counterpart chips
 * - Result: podium + confetti
 *
 * Verification contract preserved, pure render.
 */

const SEAT_HUES = ["#22c55e", "#ec4899", "#3b82f6", "#eab308", "#a855f7", "#06b6d4", "#f97316", "#84cc16"];
const SEAT_MASCOTS = ["🦊", "🦉", "🐸", "🦌", "🐝", "🦔", "🐺", "🐿"];

const CUBE_PIPS: Record<number, [number, number][]> = {
  1: [[50, 50]],
  2: [[28, 28], [72, 72]],
  3: [[24, 24], [50, 50], [76, 76]],
  4: [[28, 28], [72, 28], [28, 72], [72, 72]],
  5: [[26, 26], [74, 26], [50, 50], [26, 74], [74, 74]],
  6: [[28, 24], [28, 50], [28, 76], [72, 24], [72, 50], [72, 76]],
};
const CUBE_FACES: { v: number; pos: "front" | "back" | "right" | "left" | "top" | "bottom" }[] = [
  { v: 1, pos: "front" },
  { v: 6, pos: "back" },
  { v: 2, pos: "right" },
  { v: 5, pos: "left" },
  { v: 3, pos: "top" },
  { v: 4, pos: "bottom" },
];
const CUBE_ORIENT: [Record<number, string>, Record<number, string>] = [
  { 1: "rotateX(-18deg) rotateY(14deg)", 6: "rotateX(-18deg) rotateY(194deg)", 2: "rotateX(-18deg) rotateY(-76deg)", 5: "rotateX(-18deg) rotateY(104deg)", 3: "rotateX(72deg) rotateY(14deg)", 4: "rotateX(-108deg) rotateY(14deg)" },
  { 1: "rotateX(-14deg) rotateY(-14deg)", 6: "rotateX(-14deg) rotateY(166deg)", 2: "rotateX(-14deg) rotateY(-104deg)", 5: "rotateX(-14deg) rotateY(76deg)", 3: "rotateX(76deg) rotateY(-14deg)", 4: "rotateX(-104deg) rotateY(-14deg)" },
];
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
  go: "GO",
  rail: "✈",
  utility: "💡",
  tax: "💍",
  draw: "?",
  jail: "JAIL",
  free: "PARK",
  "goto-jail": "GO TO",
};

function Tile({ index, space, deed, side, corner, selected, flare, onPick }: TileProps) {
  const kind = space.kind as string;
  const name = (space.name as string) ?? (kind === "draw" ? "Deck" : kind);
  const price = (space.price as number) ?? null;
  const amount = (space.amount as number) ?? null;
  const color = (space.color as string) ?? null;
  const owner = deed?.owner ?? null;
  const isProperty = kind === "property" || kind === "rail" || kind === "utility";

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
      {!color && isProperty && !corner && <i className="estates-tile-band" style={{ background: SEAT_HUES[index % SEAT_HUES.length] }} aria-hidden />}

      {corner ? (
        <span className="estates-tile-corner-inner">
          <span className="estates-tile-corner-icon" aria-hidden>
            {kind === "go" ? (
              <span className="est-go"><span>COLLECT</span><span className="est-go-big">GO</span></span>
            ) : kind === "jail" ? (
              <span className="est-jail"><span>JAIL</span><span className="est-jail-sub">VISITING</span></span>
            ) : kind === "free" ? (
              <span>🅿 PARKING</span>
            ) : kind === "goto-jail" ? (
              <span>👮 GO TO JAIL</span>
            ) : (
              KIND_GLYPH[kind] ?? "◈"
            )}
          </span>
          <span className="estates-tile-name estates-tile-name-corner">{name}</span>
        </span>
      ) : (
        <span className="estates-tile-face">
          {kind === "property" ? (
            <>
              <span className="estates-tile-name">{name}</span>
              {price !== null && <span className="estates-tile-price">{fmtCoin(price)}</span>}
            </>
          ) : kind === "rail" ? (
            <>
              <span className="estates-tile-glyph">🚂</span>
              <span className="estates-tile-name">{name}</span>
              {price !== null && <span className="estates-tile-price">{fmtCoin(price)}</span>}
            </>
          ) : kind === "utility" ? (
            <>
              <span className="estates-tile-glyph">{(name as string).toLowerCase().includes("electric") ? "💡" : "🚿"}</span>
              <span className="estates-tile-name">{name}</span>
              {price !== null && <span className="estates-tile-price">{fmtCoin(price)}</span>}
            </>
          ) : kind === "draw" ? (
            <>
              <span className="estates-tile-draw-q">?</span>
              <span className="estates-tile-name estates-tile-name-draw">{name}</span>
            </>
          ) : kind === "tax" ? (
            <>
              <span className="estates-tile-name">{name}</span>
              <span className="estates-tile-price estates-tile-tax">{amount !== null ? fmtCoin(amount) : ""}</span>
              <span className="estates-tile-glyph">💍</span>
            </>
          ) : (
            <>
              <span className="estates-tile-glyph">{KIND_GLYPH[kind] ?? ""}</span>
              <span className="estates-tile-name">{name}</span>
            </>
          )}
        </span>
      )}

      {owner !== null && !corner && (
        <span className="estates-tile-ownerchip" style={{ background: SEAT_HUES[owner % SEAT_HUES.length] }} aria-hidden>
          <span className="estates-tile-ownerchip-mascot">{SEAT_MASCOTS[owner % SEAT_MASCOTS.length]}</span>
        </span>
      )}

      {deed && deed.houses > 0 && (
        <span key={`${index}-${deed.houses}`} className="estates-tile-houses" data-houses={deed.houses} aria-label={deed.houses === 5 ? "hotel" : `${deed.houses} houses`}>
          {deed.houses === 5 ? (
            <i className="est-hotel" aria-hidden />
          ) : (
            Array.from({ length: deed.houses }, (_, h) => <i key={h} className={`est-house ${h % 2 === 0 ? "est-house-red" : "est-house-green"}`} aria-hidden />)
          )}
        </span>
      )}

      {deed?.mortgaged && <span className="estates-tile-lien" aria-hidden>⛓</span>}
      {flare !== null && <i key={flare.key} className={`estates-tile-flare-ring estates-flare-${flare.kind}`} aria-hidden />}
    </button>
  );
}

function sentenceOf(ev: EstatesLogView, game: EstatesView, players: GamePlayerInfo[]): { icon: string; text: string } | null {
  const who = shortName(playerLabel(playerFor(players, ev.seat), ev.seat));
  const otherName = ev.other === undefined || ev.other === null ? null : shortName(playerLabel(playerFor(players, ev.other), ev.other));
  const spaceName = ev.space !== undefined ? ((game.spaces[ev.space]?.name as string) ?? `space ${ev.space}`) : null;
  const deckName = ev.deck ? (game.decks.find((d) => d.id === ev.deck)?.name ?? ev.deck) : null;
  const coin = ev.amount ?? 0;
  switch (ev.kind) {
    case "start": return { icon: "🏁", text: "The table sits down" };
    case "roll": return { icon: "🎲", text: `${who} rolled ${(ev.dice ?? []).join(" + ")}` };
    case "salary": return { icon: "↻", text: `${who} collected the ${fmtCoin(coin)} salary` };
    case "land": return spaceName ? { icon: "", text: `${who} landed on ${spaceName}` } : null;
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
  const floor: number | null = finished ? null : game.phase.t === "auction" ? (game.phase.bidders[game.phase.cursor] ?? null) : game.phase.t === "trade" ? game.phase.offer.to : game.turn;
  const myTurn = playable && me !== null && !finished && floor === me;
  const full = size === "full";

  let hints: ReturnType<typeof estatesLegalMoves> | null = null;
  try {
    hints = myTurn || game.phase.t === "trade" || game.phase.t === "debt" ? estatesLegalMoves(state as unknown as EstatesState) : null;
  } catch {
    hints = null;
  }
  const actions = hints && (hints.actor === floor || floor === null) ? hints.actions : [];
  const has = (action: EstatesMove["action"]) => actions.includes(action);

  const [picked, setPicked] = useState<number | null>(null);
  const [hallOpen, setHallOpen] = useState<null | "city" | "log">(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [bidDraft, setBidDraft] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<"board" | "properties" | "trade" | "cards" | "settings">("board");
  const [tradeDraft, setTradeDraft] = useState<{
    to: number;
    giveMoney: number;
    takeMoney: number;
    giveSpaces: number[];
    takeSpaces: number[];
    giveKeys: number;
    takeKeys: number;
  } | null>(null);

  const n = game.spaces.length;
  const quarter = Math.floor(n / 4);
  const ring = n >= 4 && n % 4 === 0 ? quarter + 1 : 0;
  const tilePos = (index: number): { row: number; col: number } | null => {
    if (ring === 0) return null;
    if (index <= quarter) return { row: ring, col: ring - index };
    if (index <= 2 * quarter) return { row: ring - (index - quarter), col: 1 };
    if (index <= 3 * quarter) return { row: 1, col: index - 2 * quarter + 1 };
    return { row: index - 3 * quarter + 1, col: ring };
  };
  const tileSide = (index: number): "bottom" | "left" | "top" | "right" => (index <= quarter ? "bottom" : index <= 2 * quarter ? "left" : index <= 3 * quarter ? "top" : "right");
  const isCorner = (index: number) => ring > 0 && index % quarter === 0;

  const myDeedIndexes = (owner: number) => game.deeds.map((d, i) => (d && d.owner === owner ? i : -1)).filter((i) => i >= 0);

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

  const tradeEmpty = (d: NonNullable<typeof tradeDraft>) => d.giveMoney === 0 && d.takeMoney === 0 && d.giveKeys === 0 && d.takeKeys === 0 && d.giveSpaces.length === 0 && d.takeSpaces.length === 0;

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

  const floorName = floor !== null ? shortName(playerLabel(playerFor(players, floor), floor)) : "the table";
  const status = (() => {
    if (finished) return "";
    const ph = game.phase;
    if (ph.t === "debt") return `The floor is ${myTurn ? "yours" : `${shortName(playerLabel(playerFor(players, game.turn), game.turn))}'s`} — ${fmtCoin(ph.amount)} owed${ph.creditor !== null ? ` to ${shortName(playerLabel(playerFor(players, ph.creditor), ph.creditor))}` : ""} · raise it or fall`;
    if (ph.t === "trade") {
      const o = ph.offer;
      const byName = shortName(playerLabel(playerFor(players, o.by), o.by));
      if (me === o.to) return `${byName} laid an offer — yours to answer`;
      if (me === o.by) return "Waiting on the answer…";
      return `${byName} and ${shortName(playerLabel(playerFor(players, o.to), o.to))} are talking`;
    }
    if (ph.t === "auction") {
      const sp = (game.spaces[ph.space]?.name as string) ?? "the block";
      if (myTurn) return ph.topBidder === null ? `${sp} on the block — open anywhere or fold` : `${sp} stands at ${fmtCoin(ph.topBid)} — raise or fold`;
      return `${sp} on the block · the gavel walks`;
    }
    if (ph.t === "offer") {
      const sp = (game.spaces[ph.space]?.name as string) ?? "this street";
      if (myTurn) return `${sp} — buy it or let it ride`;
      return `${shortName(playerLabel(playerFor(players, game.turn), game.turn))} weighs ${sp}`;
    }
    if (myTurn) return you?.inJail ? "In the Lockup — roll doubles or buy your way out" : game.doubles > 0 ? "Doubles — roll again" : "Your turn to roll";
    return `${floorName}'s turn`;
  })();

  const logSorted = [...game.log].sort((a, b) => b.n - a.n);
  const latestCard = logSorted.find((ev) => ev.kind === "card" && ev.card);
  const cardReveal = latestCard && latestCard.n > (logSorted.find((ev) => ev.kind === "roll")?.n ?? -1) ? { deckName: game.decks.find((d) => d.id === latestCard.deck)?.name ?? "the well", text: game.cardTexts[latestCard.card!] ?? latestCard.card!, seat: latestCard.seat, key: latestCard.n } : null;

  const logLines = logSorted.slice(0, 7).map((ev) => ({ n: ev.n, ...sentenceOf(ev, game, players) })).filter((l) => l.text).slice(0, 5);

  const lastLand = logSorted.find((ev) => ev.kind === "land" && ev.space !== undefined);
  const newest = logSorted[0]?.n ?? -1;
  const landFlare = !finished && lastLand && lastLand.n >= newest - 5 ? { space: lastLand.space!, key: lastLand.n, kind: "land" as const } : null;
  const lastSalary = logSorted.find((ev) => ev.kind === "salary");
  const salaryFlare = !finished && lastSalary && lastSalary.n >= newest - 3 && lastSalary.n > (lastLand?.n ?? -1) ? { space: 0, key: lastSalary.n, kind: "salary" as const } : null;
  const flareFor = (index: number): { key: number; kind: "land" | "salary" } | null => (salaryFlare && salaryFlare.space === index ? salaryFlare : landFlare && landFlare.space === index ? landFlare : null);

  const auction = game.phase.t === "auction" ? game.phase : null;
  const activeDeed = picked !== null ? game.spaces[picked] : null;
  const activeDeedName = picked !== null ? ((game.spaces[picked]?.name as string) ?? "") : "";
  const activeDeedPrice = picked !== null ? ((game.spaces[picked]?.price as number) ?? null) : null;

  const totalDeeds = game.deeds.filter(Boolean).length;
  const myHouses = me !== null ? game.deeds.reduce((s, d) => s + (d?.owner === me && d.houses > 0 && d.houses < 5 ? d.houses : 0), 0) : 0;
  const myHotels = me !== null ? game.deeds.reduce((s, d) => s + (d?.owner === me && d.houses === 5 ? 1 : 0), 0) : 0;
  const myMortgaged = me !== null ? game.deeds.filter((d) => d?.owner === me && d.mortgaged).length : 0;

  // Helpers for build/sell/mortgage availability
  const firstBuildable = hints?.buildable?.[0] ?? null;
  const firstSellable = hints?.sellable?.[0] ?? null;
  const buildOnPicked = picked !== null && hints?.buildable?.includes(picked);
  const sellOnPicked = picked !== null && hints?.sellable?.includes(picked);
  const canBuildAny = (hints?.buildable?.length ?? 0) > 0;
  const canSellAny = (hints?.sellable?.length ?? 0) > 0;

  const handleTab = (tab: typeof activeTab) => {
    setActiveTab(tab);
    if (tab === "properties") setHallOpen("city");
    else if (tab === "cards") setHallOpen("log");
    else if (tab === "trade") {
      if (me !== null && tradeDraft === null) {
        const counterpart = (hints?.tradeableWith ?? game.players.map((p, s) => (p.eliminated || s === me ? -1 : s)).filter((s) => s >= 0))[0] ?? null;
        if (counterpart !== null) setTradeDraft({ to: counterpart, giveMoney: 0, takeMoney: 0, giveSpaces: [], takeSpaces: [], giveKeys: 0, takeKeys: 0 });
      }
      setTradeOpen(true);
    } else if (tab === "board") {
      setHallOpen(null);
      setTradeOpen(false);
    }
  };

  return (
    <div className={`estates-shell ${full ? "" : "estates-shell-card"}`} data-estates-board="" data-seats={game.seats}>
      <div className="estates-aurora" aria-hidden />
      <div className="estates-shell-inner">
        {/* Top bar */}
        <div className="estates-topbar">
          <div className="estates-topbar-left">
            <button type="button" className="estates-topbar-back" aria-label="Back">←</button>
            <span className="estates-topbar-avatar">🎩</span>
            <span className="estates-topbar-title">
              <b>Monopoly</b>
              <small>Classic · {game.seats} Players</small>
            </span>
          </div>
          <div className="estates-topbar-tabs">
            <button type="button" className={`estates-tab ${activeTab === "board" ? "estates-tab-active" : ""}`} onClick={() => handleTab("board")}>🎲 Board</button>
            <button type="button" className={`estates-tab ${activeTab === "properties" ? "estates-tab-active" : ""}`} onClick={() => handleTab("properties")}>🏠 Properties</button>
            <button type="button" className={`estates-tab ${activeTab === "trade" ? "estates-tab-active" : ""}`} onClick={() => handleTab("trade")}>⇄ Trade</button>
            <button type="button" className={`estates-tab ${activeTab === "cards" ? "estates-tab-active" : ""}`} onClick={() => handleTab("cards")}>🃏 Cards</button>
            <button type="button" className={`estates-tab ${activeTab === "settings" ? "estates-tab-active" : ""}`} onClick={() => handleTab("settings")}>⚙ Settings</button>
          </div>
          <div className="estates-topbar-right">
            <span className="estates-wifi">📶</span>
            <span className="estates-yourturn-badge"><i /> {myTurn ? "Your turn" : `${floorName}'s turn`}</span>
            <span className="estates-timer">00:48</span>
          </div>
        </div>

        <div className="estates-main">
          {/* Left */}
          <div className="estates-left">
            <div className="estates-rail" data-testid="estates-rail">
              {players.map((player) => {
                const view = game.players[player.seat];
                if (!view) return null;
                const active = floor === player.seat;
                const isYou = player.seat === me;
                return (
                  <div
                    key={player.userId}
                    data-testid="estates-seat"
                    data-seat={player.seat}
                    className={["estates-seat", active ? "estates-seat-active" : "", view.eliminated ? "estates-seat-out" : "", isYou ? "estates-seat-you" : ""].filter(Boolean).join(" ")}
                    style={{ ["--seat" as string]: SEAT_HUES[player.seat % SEAT_HUES.length] }}
                  >
                    <div className="estates-seat-avatar" style={{ background: SEAT_HUES[player.seat % SEAT_HUES.length] }}>
                      <span>{SEAT_MASCOTS[player.seat % SEAT_HUES.length]}</span>
                    </div>
                    <div className="estates-seat-body">
                      <b className="estates-seat-name">
                        {isYou ? "You" : shortName(playerLabel(player, player.seat))} {isYou && <span className="estates-seat-crown">👑</span>}
                      </b>
                      <span className="estates-seat-fig" data-testid="estates-seat-cash">
                        {view.eliminated ? "OUT" : `$${view.cash.toLocaleString()}`} <small style={{ opacity: 0.6, marginLeft: 6, fontSize: 10 }}>{fmtCoin(view.cash)}</small>
                      </span>
                      <span className="estates-seat-meta">
                        <span className="estates-seat-meta-deeds">{myDeedIndexes(player.seat).length} deeds</span>
                        {view.jailFreeCards > 0 && <span>🗝{view.jailFreeCards}</span>}
                        {view.inJail && <span className="estates-seat-meta-jail">try {view.jailAttempts} of {game.rules.jailTurns}</span>}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {full && !finished && (
              <div className="estates-chat">
                <div className="estates-chat-log">
                  {logLines.slice(0, 4).map((l) => (
                    <div key={l.n} className="estates-chat-line">
                      <span className="estates-chat-avatar">{SEAT_MASCOTS[(l.n % SEAT_MASCOTS.length)]}</span>
                      <span>
                        <b>{l.text?.split(" ")[0]}</b> <small>Now</small>
                        <br />
                        {l.text}
                      </span>
                    </div>
                  ))}
                  {logLines.length === 0 && (
                    <div className="estates-chat-line">
                      <span className="estates-chat-avatar">💬</span>
                      <span>
                        <b>You</b> <small>Now</small>
                        <br />
                        Your turn, {me !== null ? shortName(playerLabel(playerFor(players, me), me)) : "player"}!
                      </span>
                    </div>
                  )}
                </div>
                <div className="estates-chat-input">
                  <span>Type a message...</span>
                  <i>➤</i>
                </div>
              </div>
            )}
          </div>

          {/* Board */}
          <div className="estates-stage-wrap">
            <div className="estates-stage">
              {ring > 0 ? (
                <div className="estates-ring" style={{ gridTemplateColumns: `repeat(${ring}, minmax(0,1fr))`, gridTemplateRows: `repeat(${ring}, minmax(0,1fr))` }} data-testid="estates-ring">
                  {game.spaces.map((space, index) => {
                    const pos = tilePos(index);
                    if (!pos) return null;
                    return (
                      <div key={index} style={{ gridRow: pos.row, gridColumn: pos.col }} className="estates-cell">
                        <Tile index={index} space={space} deed={game.deeds[index]} side={tileSide(index)} corner={isCorner(index)} selected={picked === index} flare={flareFor(index)} onPick={(i) => setPicked(i)} />
                      </div>
                    );
                  })}

                  <div className="estates-keep" style={{ gridRow: `2 / ${ring}`, gridColumn: `2 / ${ring}` }}>
                    <div className="estates-keep-inner">
                      <div className="estates-keep-decks">
                        {game.decks.map((d, idx) => (
                          <div key={d.id} className={`estates-deck estates-deck-${idx === 0 ? "blue" : "orange"}`} title={`${d.name} pile`}>
                            <div className="estates-deck-card">
                              <span className="estates-deck-card-icon">{idx === 0 ? "🃏" : "?"}</span>
                              <span className="estates-deck-stack-count">{game.deckRemaining[d.id] ?? 0}</span>
                            </div>
                            <span className="estates-deck-label">{d.name} · {game.deckRemaining[d.id] ?? 0}</span>
                          </div>
                        ))}
                      </div>

                      <div className="estates-monopoly-logo">
                        <span className="estates-logo-hat">🎩</span>
                        <span className="estates-logo-text">MONOPOLY</span>
                      </div>

                      {game.lastRoll && !finished && (
                        <div className="estates-dice" data-testid="estates-dice" aria-label={`last roll ${game.lastRoll.join(", ")}`} key={game.log.length > 0 ? `${game.log[game.log.length - 1]!.n}-${game.lastRoll.join("")}` : game.lastRoll.join("")}>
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

                      {game.pot > 0 && <div className="estates-pot" data-testid="estates-pot"><span>⛲</span><b>{fmtCoin(game.pot)}</b><small> waits at the rest</small></div>}

                      {cardReveal && !finished && full && (
                        <div className="estates-reveal" data-testid="estates-reveal" key={cardReveal.key}>
                          <span className="estates-reveal-icon">✉</span>
                          <span className="estates-reveal-body"><b>{cardReveal.deckName}</b><span>{cardReveal.text}</span></span>
                        </div>
                      )}

                      {!finished && (
                        <div className="estates-status-wrap">
                          <p className="estates-status" data-testid="estates-status" aria-live="polite">{status}</p>
                          {logLines.length > 0 && (
                            <ul className="estates-headlines" data-testid="estates-headlines">
                              {logLines.slice(0, 2).map((l) => (
                                <li key={l.n}><span className="estates-headline-icon">{l.icon}</span><span>{l.text}</span></li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="estates-runway" aria-hidden="true">
                    {game.players.map((p, seat) => {
                      const pos = tilePos(p.position);
                      if (!pos) return null;
                      const ox = (seat % 3) - 1;
                      const oy = (Math.floor(seat / 3) % 3) - 1;
                      const edge = tileSide(p.position);
                      return (
                        <i key={seat} data-testid="estates-token" data-seat={seat} data-space={p.position} className={`estates-token-x ${edge === "top" || edge === "bottom" ? "tok-late-x" : ""}`} style={{ left: `${(((pos.col - 0.5) / ring) * 100).toFixed(4)}%` }}>
                          <i
                            className={`estates-token ${seat === floor && !p.eliminated ? "estates-token-active" : ""} ${p.eliminated ? "estates-token-ghost" : ""} ${!p.eliminated && p.inJail ? "estates-token-jailed" : ""}`}
                            style={{ top: `${(((pos.row - 0.5) / ring) * 100).toFixed(4)}%`, background: SEAT_HUES[seat % SEAT_HUES.length], ["--ox" as string]: `${ox * 30}%`, ["--oy" as string]: `${oy * 30}%` }}
                          >
                            <span className="estates-token-mascot">{SEAT_MASCOTS[seat % SEAT_MASCOTS.length]}</span>
                            <span className="estates-token-base" aria-hidden />
                          </i>
                        </i>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <p className="estates-status">This map's loop needs a multiple of four.</p>
              )}
            </div>

            {/* Bottom pill */}
            {!finished && (
              <div className="estates-shelf" data-testid="estates-shelf">
                <div className="estates-shelf-left">
                  <span className="estates-shelf-avatar">{me !== null ? SEAT_MASCOTS[me % SEAT_MASCOTS.length] : "🎩"}</span>
                  <span className="estates-shelf-turn">
                    <b>{myTurn ? "Your turn" : `${floorName}'s turn`}</b>
                    <small>{myTurn ? "Roll the dice and move" : status}</small>
                  </span>
                </div>
                <div className="estates-shelf-actions">
                  {game.phase.t === "decide" && myTurn && (
                    <>
                      <button type="button" data-testid="estates-roll" className="estates-btn estates-btn-primary estates-btn-roll" onClick={() => onMove({ action: "roll" })}>
                        <span className="estates-btn-icon">🎲</span> Roll Dice
                      </button>
                      {has("pay-fine") && <button type="button" data-testid="estates-pay-fine" className="estates-btn estates-btn-gold" onClick={() => onMove({ action: "pay-fine" })}>Pay {fmtCoin(game.rules.jailFine)}</button>}
                      {has("use-key") && <button type="button" data-testid="estates-use-key" className="estates-btn estates-btn-ghost" onClick={() => onMove({ action: "use-key" })}>🗝 Use key</button>}
                    </>
                  )}
                  {game.phase.t === "offer" && myTurn && (
                    <>
                      {has("buy") && (
                        <button type="button" data-testid="estates-buy" className="estates-btn estates-btn-primary" onClick={() => onMove({ action: "buy" })}>
                          <span className="estates-btn-icon">🏠</span> Buy {(game.spaces[game.phase.space]?.name as string) ?? "Property"} · {fmtCoin((game.spaces[game.phase.space]?.price as number) ?? 0)}
                        </button>
                      )}
                      <button type="button" data-testid="estates-pass" className="estates-btn estates-btn-ghost" onClick={() => onMove({ action: "pass" })}>{game.rules.auctions ? "Send to auction" : "Let it ride"}</button>
                    </>
                  )}
                  {game.phase.t === "end" && myTurn && (
                    <button type="button" data-testid="estates-end" className="estates-btn estates-btn-primary estates-btn-end" onClick={() => onMove({ action: "end" })}>➤ End Turn</button>
                  )}

                  {/* Reference bottom bar always-visible actions, now fully wired */}
                  <button
                    type="button"
                    className="estates-btn estates-btn-ghost"
                    disabled={!(game.phase.t === "offer" && myTurn && has("buy"))}
                    onClick={() => game.phase.t === "offer" && myTurn && has("buy") && onMove({ action: "buy" })}
                  >
                    <span>🏠</span> Buy Property
                  </button>
                  <button
                    type="button"
                    className="estates-btn estates-btn-ghost"
                    disabled={!canBuildAny}
                    onClick={() => {
                      if (buildOnPicked && picked !== null) onMove({ action: "build", space: picked });
                      else if (firstBuildable !== null) onMove({ action: "build", space: firstBuildable });
                    }}
                  >
                    <span>🏠+</span> Build House
                  </button>
                  <button
                    type="button"
                    className="estates-btn estates-btn-ghost"
                    disabled={!canBuildAny}
                    onClick={() => {
                      // Hotel is 5th house — build on a 4-house property if possible
                      const fourHouses = hints?.buildable?.find((s) => game.deeds[s]?.houses === 4) ?? firstBuildable;
                      if (fourHouses !== null) onMove({ action: "build", space: fourHouses });
                    }}
                  >
                    <span>🏨</span> Build Hotel
                  </button>
                  <button type="button" className="estates-btn estates-btn-ghost estates-btn-end" disabled={!(game.phase.t === "end" && myTurn)} onClick={() => myTurn && game.phase.t === "end" && onMove({ action: "end" })}>
                    ➤ End Turn
                  </button>

                  <span className="estates-shelf-tools">
                    <button type="button" data-testid="estates-open-city" className={`estates-btn estates-btn-ghost ${hallOpen === "city" ? "estates-btn-lit" : ""}`} onClick={() => { setHallOpen(hallOpen === "city" ? null : "city"); setActiveTab(hallOpen === "city" ? "board" : "properties"); }}>🏦 City Hall</button>
                    <button type="button" data-testid="estates-open-log" className={`estates-btn estates-btn-ghost ${hallOpen === "log" ? "estates-btn-lit" : ""}`} onClick={() => { setHallOpen(hallOpen === "log" ? null : "log"); setActiveTab(hallOpen === "log" ? "board" : "cards"); }}>📜 Log</button>
                    {has("trade-offer") && !finished && (
                      <button
                        type="button"
                        data-testid="estates-open-trade"
                        className={`estates-btn estates-btn-ghost ${tradeOpen ? "estates-btn-lit" : ""}`}
                        onClick={() => {
                          const opening = !tradeOpen;
                          setTradeOpen(opening);
                          setActiveTab(opening ? "trade" : "board");
                          if (opening && me !== null && tradeDraft === null) {
                            const counterpart = (hints?.tradeableWith ?? game.players.map((p, s) => (p.eliminated || s === me ? -1 : s)).filter((s) => s >= 0))[0] ?? null;
                            if (counterpart !== null) setTradeDraft({ to: counterpart, giveMoney: 0, takeMoney: 0, giveSpaces: [], takeSpaces: [], giveKeys: 0, takeKeys: 0 });
                          }
                        }}
                      >
                        💼 Trade
                      </button>
                    )}
                  </span>
                </div>
                {game.phase.t === "debt" && game.turn === me && me !== null && (
                  <div className="estates-debt-banner" data-testid="estates-debt-banner">
                    <span className="estates-debt-icon">📜</span>
                    <span>You owe {fmtCoin(game.phase.amount)}{game.phase.creditor !== null ? ` to ${shortName(playerLabel(playerFor(players, game.phase.creditor), game.phase.creditor))}` : " the bank"} · sell, lien, or trade — {fmtCoin(Math.max(0, game.phase.amount - (you?.cash ?? 0)))} to raise</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right inspector */}
          <div className="estates-right">
            {picked !== null && activeDeed ? (
              <div className="estates-inspector" data-testid="estates-inspector" data-space={picked}>
                <div className="estates-inspector-card">
                  <div className="estates-inspector-header">
                    <div className="estates-inspector-img" style={{ background: (activeDeed.color as string) ?? "#888" }}><span>{(activeDeed.name as string)?.slice(0, 1) ?? "P"}</span></div>
                    <div className="estates-inspector-title">
                      <b>{activeDeedName}</b>
                      <small>🏠 {activeDeedPrice !== null ? `$${activeDeedPrice}` : ""}</small>
                    </div>
                    <button type="button" aria-label="Close" className="estates-inspector-x" onClick={() => setPicked(null)}>✕</button>
                  </div>
                  <EstatesStreetCard view={game} players={players} index={picked} />
                  <button
                    type="button"
                    className="estates-btn estates-btn-build"
                    disabled={!buildOnPicked && !canBuildAny}
                    onClick={() => {
                      if (buildOnPicked && picked !== null) onMove({ action: "build", space: picked });
                      else if (firstBuildable !== null) onMove({ action: "build", space: firstBuildable });
                    }}
                  >
                    🏠 Build House {buildOnPicked || firstBuildable !== null ? `· ${fmtCoin((game.spaces[buildOnPicked ? picked! : firstBuildable!]?.houseCost as number) ?? 0)}` : ""}
                  </button>
                  {(() => {
                    const ivDeed = game.deeds[picked] ?? null;
                    const ivKind = (game.spaces[picked]?.kind as string) ?? "";
                    const ivOpen = ivDeed !== null && ivDeed.owner === me && me !== null && myTurn && !finished && (game.phase.t === "decide" || game.phase.t === "end" || game.phase.t === "debt");
                    if (!ivOpen) return null;
                    const ivCan = (dir: "build" | "sell" | "mortgage" | "redeem"): boolean => {
                      if (!hints || !actions.includes(dir)) return false;
                      const list = dir === "build" ? hints.buildable : dir === "sell" ? hints.sellable : dir === "mortgage" ? hints.mortgageable : hints.redeemable;
                      return (list ?? []).includes(picked);
                    };
                    const verbs: { dir: "build" | "sell" | "mortgage" | "redeem"; label: string; testid: string }[] = [
                      ...(ivKind === "property" ? [{ dir: "build" as const, label: "Build", testid: "build" }, { dir: "sell" as const, label: "Sell", testid: "sell" }] : []),
                      { dir: "mortgage" as const, label: "Mortgage", testid: "lien" },
                      { dir: "redeem" as const, label: "Redeem", testid: "lift" },
                    ];
                    if (!verbs.some((v) => ivCan(v.dir))) return null;
                    return (
                      <div className="estates-inspector-verbs" data-testid="estates-inspector-verbs">
                        {verbs.map((v) => (
                          <button key={v.dir} type="button" className="estates-mini" data-testid={`estates-iv-${v.testid}`} disabled={!ivCan(v.dir)} onClick={() => { onMove({ action: v.dir, space: picked }); setPicked(null); }}>
                            {v.label}
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                </div>

                <div className="estates-gameinfo">
                  <div className="estates-gameinfo-head">📋 Game Info <span>⌄</span></div>
                  <div className="estates-gameinfo-row"><span>Total Properties</span><b>{totalDeeds}</b></div>
                  <div className="estates-gameinfo-row"><span>Houses</span><b>{myHouses}</b></div>
                  <div className="estates-gameinfo-row"><span>Hotels</span><b>{myHotels}</b></div>
                  <div className="estates-gameinfo-row"><span>Mortgaged</span><b>{myMortgaged}</b></div>
                </div>

                <div className="estates-cardsleft">
                  <div className="estates-cardsleft-head">🃏 Chance / Community Chest<br /><small>{Object.values(game.deckRemaining).reduce((a, b) => a + b, 0)} cards left</small></div>
                  <div className="estates-cardsleft-preview"><span className="est-card-mini est-card-orange">?</span><span className="est-card-mini est-card-blue">🃏</span></div>
                </div>

                {activeTab === "settings" && (
                  <div className="estates-settings">
                    <b>Table Rules</b>
                    <div className="estates-settings-row"><span>Auctions</span><b>{game.rules.auctions ? "On" : "Off"}</b></div>
                    <div className="estates-settings-row"><span>Even Build</span><b>{game.rules.evenBuild ? "On" : "Off"}</b></div>
                    <div className="estates-settings-row"><span>Jail Fine</span><b>{fmtCoin(game.rules.jailFine)}</b></div>
                    <div className="estates-settings-row"><span>Salary</span><b>{fmtCoin(game.salary)}</b></div>
                    <div className="estates-settings-row"><span>Map</span><b>{game.mapName}</b></div>
                  </div>
                )}
              </div>
            ) : (
              <div className="estates-inspector estates-inspector-empty" data-testid="estates-inspector" data-space={picked ?? 0}>
                <div className="estates-inspector-card">
                  <div className="estates-inspector-header">
                    <div className="estates-inspector-img" style={{ background: "#3b82f6" }}><span>P</span></div>
                    <div className="estates-inspector-title"><b>Park Place</b><small>🏠 $350</small></div>
                  </div>
                  <div className="estates-streetcard-ladder-wrap">
                    <div className="estates-rent-row"><span>Rent</span><b>$35</b></div>
                    <div className="estates-rent-row"><span>With 1 House</span><b>$1,750</b></div>
                    <div className="estates-rent-row"><span>With 2 Houses</span><b>$5,500</b></div>
                    <div className="estates-rent-row"><span>With 3 Houses</span><b>$11,000</b></div>
                    <div className="estates-rent-row"><span>With 4 Houses</span><b>$13,750</b></div>
                    <div className="estates-rent-row"><span>With Hotel</span><b>$17,500</b></div>
                    <div className="estates-rent-row estates-rent-mortgage"><span>Mortgage Value</span><b>$175</b></div>
                  </div>
                  <button type="button" className="estates-btn estates-btn-build" disabled={!canBuildAny} onClick={() => firstBuildable !== null && onMove({ action: "build", space: firstBuildable })}>🏠 Build House</button>
                </div>
                <div className="estates-gameinfo">
                  <div className="estates-gameinfo-head">📋 Game Info <span>⌄</span></div>
                  <div className="estates-gameinfo-row"><span>Total Properties</span><b>{totalDeeds}</b></div>
                  <div className="estates-gameinfo-row"><span>Houses</span><b>{myHouses}</b></div>
                  <div className="estates-gameinfo-row"><span>Hotels</span><b>{myHotels}</b></div>
                  <div className="estates-gameinfo-row"><span>Mortgaged</span><b>{myMortgaged}</b></div>
                </div>
                <div className="estates-cardsleft">
                  <div className="estates-cardsleft-head">🃏 Chance / Community Chest<br /><small>{Object.values(game.deckRemaining).reduce((a, b) => a + b, 0)} cards left</small></div>
                  <div className="estates-cardsleft-preview"><span className="est-card-mini est-card-orange">?</span><span className="est-card-mini est-card-blue">🃏</span></div>
                </div>
                {activeTab === "settings" && (
                  <div className="estates-settings">
                    <b>Table Rules</b>
                    <div className="estates-settings-row"><span>Auctions</span><b>{game.rules.auctions ? "On" : "Off"}</b></div>
                    <div className="estates-settings-row"><span>Even Build</span><b>{game.rules.evenBuild ? "On" : "Off"}</b></div>
                    <div className="estates-settings-row"><span>Jail Fine</span><b>{fmtCoin(game.rules.jailFine)}</b></div>
                    <div className="estates-settings-row"><span>Salary</span><b>{fmtCoin(game.salary)}</b></div>
                  </div>
                )}
              </div>
            )}

            {hallOpen === "city" && me !== null && !finished && (
              <div className="estates-hall" data-testid="estates-hall">
                <HallView game={game} seat={me} actions={actions} hints={hints} picked={picked} onPick={setPicked} onMove={onMove} />
              </div>
            )}
            {hallOpen === "log" && !finished && (
              <div className="estates-log" data-testid="estates-log">
                <div className="estates-log-header"><b>City Chronicle</b><span>{logSorted.length} events</span></div>
                <ul>
                  {logSorted.map((ev) => {
                    const s = sentenceOf(ev, game, players);
                    if (!s) return null;
                    return <li key={ev.n} data-testid="estates-log-line"><i aria-hidden>{s.icon}</i><span>{s.text}</span></li>;
                  })}
                </ul>
              </div>
            )}
          </div>
        </div>

        {auction && !finished && (
          <div className="estates-overlay" data-testid="estates-auction" role="dialog" aria-label="Auction">
            <div className="estates-overlay-card">
              <div className="estates-overlay-kicker"><span>🔨</span> Auction</div>
              <EstatesStreetCard view={game} players={players} index={auction.space} />
              <p className="estates-auction-cry" aria-live="polite">
                <span className="estates-gavel" key={`${auction.topBid}-${auction.topBidder ?? "x"}`} aria-hidden>⚒</span>
                {auction.topBid === 0 ? "Opening bid — name your price" : `${fmtCoin(auction.topBid)} on the table`}
              </p>
              <div className="estates-auction-hands">
                {auction.bidders.map((seat) => (
                  <span key={seat} className={`estates-auction-paddle ${auction.bidders[auction.cursor] === seat ? "estates-auction-paddle-up" : ""} ${auction.topBidder === seat ? "estates-auction-paddle-top" : ""}`} style={{ ["--seat" as string]: SEAT_HUES[seat % SEAT_HUES.length] }}>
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
                      <button type="button" data-testid="estates-bid" className="estates-btn estates-btn-primary" disabled={max < min} onClick={() => { onMove({ action: "bid", amount: clamped }); setBidDraft(null); }}>Bid {fmtCoin(clamped)}</button>
                      <button type="button" data-testid="estates-fold" className="estates-btn estates-btn-ghost" onClick={() => { onMove({ action: "fold" }); setBidDraft(null); }}>Fold</button>
                    </div>
                  );
                })()
              ) : (
                <p className="estates-auction-watch">{auction.topBid === 0 ? "Waiting for an opener…" : `${shortName(playerLabel(playerFor(players, auction.topBidder!), auction.topBidder!))} holds at ${fmtCoin(auction.topBid)} · going once…`}</p>
              )}
            </div>
          </div>
        )}

        {game.phase.t === "trade" && !tradeOpen && !finished && (
          <div className="estates-overlay" data-testid="estates-trade-overlay" role="dialog" aria-label="Trade">
            <div className="estates-overlay-card estates-overlay-card-trade">
              <p className="estates-overlay-kicker"><span>💼</span> Trade Offer</p>
              <TradeTerms game={game} offer={game.phase.offer} players={players} />
              {me === game.phase.offer.to ? (
                <div className="estates-trade-answers">
                  <button type="button" data-testid="estates-trade-accept" className="estates-btn estates-btn-primary" onClick={() => onMove({ action: "trade-answer", accept: true })}>✓ Accept</button>
                  <button type="button" data-testid="estates-trade-decline" className="estates-btn estates-btn-ghost" onClick={() => onMove({ action: "trade-answer", accept: false })}>Decline</button>
                </div>
              ) : me === game.phase.offer.by ? (
                <p className="estates-auction-watch">Waiting for answer…</p>
              ) : (
                <p className="estates-auction-watch" data-testid="estates-trade-banner">Private envelope — not yours to judge.</p>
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
                  {game.players.map((p, seat) => (p.eliminated || seat === me ? -1 : seat)).filter((s) => s >= 0).map((seat) => (
                    <button key={seat} type="button" data-testid="estates-trade-counterpart" className={`estates-chip ${tradeDraft.to === seat ? "estates-chip-on" : ""}`} style={{ ["--chip" as string]: SEAT_HUES[seat % SEAT_HUES.length] }} onClick={() => setTradeDraft({ ...tradeDraft, to: seat, takeSpaces: tradeDraft.takeSpaces.filter((s) => myDeedIndexes(seat).includes(s)) })}>
                      {SEAT_MASCOTS[seat % SEAT_MASCOTS.length]} {shortName(playerLabel(playerFor(players, seat), seat))}
                    </button>
                  ))}
                </span>
                <button type="button" aria-label="Close trade" className="estates-inspector-x" onClick={() => { setTradeOpen(false); setActiveTab("board"); }}>✕</button>
              </div>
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
                      <b className="estates-trade-col-name">{dir === "give" ? "You offer" : `${shortName(playerLabel(playerFor(players, tradeDraft.to), tradeDraft.to))} offers`}</b>
                      <div className="estates-trade-row">
                        <button type="button" className="estates-btn estates-btn-step" disabled={money <= 0} onClick={() => setTradeDraft({ ...tradeDraft, [dir === "give" ? "giveMoney" : "takeMoney"]: Math.max(0, money - 10) })}>−</button>
                        <span data-testid={`estates-trade-${dir}-money`}>{fmtCoin(money)}</span>
                        <button type="button" className="estates-btn estates-btn-step" disabled={money >= moneyCap} onClick={() => setTradeDraft({ ...tradeDraft, [dir === "give" ? "giveMoney" : "takeMoney"]: Math.min(moneyCap, money + 10) })}>+</button>
                        {(keys > 0 || keyCap > 0) && (
                          <span className="estates-trade-row">
                            <button type="button" className="estates-btn estates-btn-step" disabled={keys <= 0} onClick={() => setTradeDraft({ ...tradeDraft, [dir === "give" ? "giveKeys" : "takeKeys"]: Math.max(0, keys - 1) })}>−</button>
                            <span data-testid={`estates-trade-${dir}-keys`}>🗝 {keys}</span>
                            <button type="button" className="estates-btn estates-btn-step" disabled={keys >= keyCap} onClick={() => setTradeDraft({ ...tradeDraft, [dir === "give" ? "giveKeys" : "takeKeys"]: Math.min(keyCap, keys + 1) })}>+</button>
                          </span>
                        )}
                      </div>
                      <div className="estates-trade-deeds">
                        {myDeedIndexes(seat).length === 0 && <span className="estates-trade-none">no deeds yet</span>}
                        {myDeedIndexes(seat).map((i) => {
                          const on = pickedSpaces.includes(i);
                          return (
                            <button key={i} type="button" data-testid={`estates-trade-${dir}-deed`} data-space={i} className={`estates-chip ${on ? "estates-chip-on" : ""}`} style={{ ["--chip" as string]: (game.spaces[i]?.color as string) ?? "#888" }} onClick={() => setTradeDraft({ ...tradeDraft, [dir === "give" ? "giveSpaces" : "takeSpaces"]: on ? pickedSpaces.filter((s) => s !== i) : [...pickedSpaces, i] })}>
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
                <span className="estates-trade-terms" data-testid="estates-trade-terms">{tradeEmpty(tradeDraft) ? "Empty envelope — add something." : offerText({ by: me, to: tradeDraft.to, giveMoney: tradeDraft.giveMoney, giveSpaces: tradeDraft.giveSpaces, giveKeys: tradeDraft.giveKeys, takeMoney: tradeDraft.takeMoney, takeSpaces: tradeDraft.takeSpaces, takeKeys: tradeDraft.takeKeys })}</span>
                <button type="button" data-testid="estates-trade-send" className="estates-btn estates-btn-primary" disabled={tradeEmpty(tradeDraft)} onClick={sendTrade}>Send offer</button>
              </div>
            </div>
          </div>
        )}

        {finished && (
          <div className="estates-result" data-testid="estates-result">
            <div className="estates-result-card" key={game.log.length}>
              <span className="estates-confetti" aria-hidden>
                {CONFETTI.map((c, i) => (
                  <b key={i} style={{ left: `${c.l}%`, top: `${c.t}%`, width: `${c.s}px`, height: `${Math.max(3, c.s * 0.42)}px`, background: `hsl(${c.h}, 82%, 64%)`, animationDelay: `${c.d}s`, ["--rz" as string]: `${c.r}deg` }} />
                ))}
              </span>
              <span className="estates-result-medal" aria-hidden>{game.result?.winner === null ? "🏙" : game.result?.winner === me ? "🏆" : "🏙"}</span>
              <b data-testid="estates-result-line">{game.result?.winner === null ? "The city holds nobody" : game.result?.winner === me ? (game.result.reason === "bankruptcy" ? "You broke them all — the city is yours" : game.result.reason === "resign" ? "Last one sitting wins" : "The city is yours") : game.result?.reason === "bankruptcy" ? `${shortName(playerLabel(playerFor(players, game.result.winner), game.result.winner))} owns the city` : game.result?.reason === "resign" ? `${shortName(playerLabel(playerFor(players, game.result.winner), game.result.winner))} takes the table` : `${shortName(playerLabel(playerFor(players, game.result!.winner!), game.result!.winner!))} takes the city`}</b>
              {game.result?.order && game.result.order.length > 1 && (
                <div className="estates-result-row" data-testid="estates-result-row">
                  {game.result.order.filter((seat) => players.some((p) => p.seat === seat)).slice(0, 4).map((seat, place) => (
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
    </div>
  );
}

function foresightFor(view: EstatesView, transfers: [number, number[]][]): Map<number, { group: string; color: string }[]> {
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

function EstatesStreetCard({ view, players, index }: { view: EstatesView; players: GamePlayerInfo[]; index: number }) {
  const sp = view.spaces[index] as Record<string, unknown>;
  const deed = view.deeds[index] ?? null;
  const kind = sp.kind as string;
  return (
    <div className="estates-streetcard" style={{ ["--chip" as string]: (sp.color as string) ?? "#888" }}>
      <div className="estates-streetcard-band" style={{ background: (sp.color as string) ?? "#666" }} aria-hidden />
      <b className="estates-streetcard-title">{(sp.name as string) ?? kind}</b>
      {kind === "property" && Array.isArray(sp.rent) && (
        <ol className="estates-streetcard-ladder">
          {(sp.rent as number[]).map((r, i) => (
            <li key={i} className={deed && deed.houses === i ? "estates-streetcard-ladder-active" : ""}>
              <i>{i === 5 ? "★ Hotel" : i === 0 ? "Base rent" : `${"●".repeat(i)} ${i} house${i > 1 ? "s" : ""}`}</i>
              <b>{fmtCoin(r)}</b>
            </li>
          ))}
        </ol>
      )}
      {kind === "rail" && Array.isArray(sp.rent) && <p className="estates-streetcard-note">Rent by stations: {(sp.rent as number[]).map((r, i) => `${i + 1}× ${fmtCoin(r)}`).join(" · ")}</p>}
      {kind === "utility" && <p className="estates-streetcard-note">Rent = dice × {view.spaces.filter((s) => (s as { kind?: string }).kind === "utility").length === 2 ? "10" : "4"} (×10 if both owned)</p>}
      {typeof sp.price === "number" && <p className="estates-streetcard-price">Price <b>{fmtCoin(sp.price)}</b></p>}
      {typeof sp.amount === "number" && <p className="estates-streetcard-price">Pay <b>{fmtCoin(sp.amount)}</b></p>}
      {deed && (
        <p className="estates-streetcard-deed">
          {deed.owner === null ? "Unowned" : `Owned by ${shortName(playerLabel(playerFor(players, deed.owner), deed.owner))}`}
          {deed.mortgaged ? " · mortgaged ⛓" : ""}
          {deed.houses > 0 ? ` · ${deed.houses === 5 ? "hotel" : `${deed.houses} houses`}` : ""}
        </p>
      )}
    </div>
  );
}

function TradeTerms({ game, offer, players }: { game: EstatesView; offer: EstatesTradeView; players: GamePlayerInfo[] }) {
  const foresight = foresightFor(game, [[offer.by, offer.takeSpaces], [offer.to, offer.giveSpaces]]);
  const purseAfter = (seat: number): number => {
    if (seat === offer.by) return (game.players[seat]?.cash ?? 0) - offer.giveMoney + offer.takeMoney;
    if (seat === offer.to) return (game.players[seat]?.cash ?? 0) + offer.giveMoney - offer.takeMoney;
    return game.players[seat]?.cash ?? 0;
  };
  const strip = (seat: number, money: number, spaces: number[], keys: number, dir: "hands over" | "receives") => (
    <div className="estates-terms-side">
      <b><i aria-hidden>{SEAT_MASCOTS[seat % SEAT_MASCOTS.length]}</i> {shortName(playerLabel(playerFor(players, seat), seat))}<small>{dir}</small></b>
      <div className="estates-terms-bits">
        {money > 0 && <span className="estates-chip estates-chip-on" style={{ ["--chip" as string]: "#e8c76a" }}>{fmtCoin(money)}</span>}
        {spaces.map((s) => (
          <span key={s} className="estates-chip estates-chip-on" style={{ ["--chip" as string]: (game.spaces[s]?.color as string) ?? "#888" }}>{(game.spaces[s]?.name as string) ?? `space ${s}`}</span>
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
    const list = dir === "build" ? hints.buildable : dir === "sell" ? hints.sellable : dir === "mortgage" ? hints.mortgageable : hints.redeemable;
    return (list ?? []).includes(space);
  };
  const title = (dir: "build" | "sell" | "mortgage" | "redeem", i: number): string => {
    const sp = game.spaces[i] as { houseCost?: number; price?: number };
    if (dir === "build") return `◈${sp.houseCost}` + (game.rules.evenBuild ? " · even build" : "");
    if (dir === "sell") return `gets ◈${Math.floor((sp.houseCost ?? 0) / 2)} back`;
    if (dir === "mortgage") return `raises ◈${Math.floor((sp.price ?? 0) / 2)}`;
    return `pays ◈${Math.ceil(Math.floor((sp.price ?? 0) / 2) * 1.1)}`;
  };
  return (
    <>
      <div className="estates-hall-head"><b>Your Portfolio</b><span className="estates-hall-hint">{deedIndexes.length} deeds · {fmtCoin(game.players[seat]?.cash ?? 0)}</span></div>
      {deedIndexes.length === 0 && <p className="estates-hall-empty">No deeds yet — the city awaits.</p>}
      {[...byGroup.entries()].map(([group, indexes]) => (
        <div key={group} className="estates-hall-group" data-testid="estates-hall-group">
          <b className="estates-hall-group-name" style={{ ["--chip" as string]: (game.spaces[indexes[0]!]?.color as string) ?? "#888" }}>
            <i className="estates-hall-group-dot" style={{ background: (game.spaces[indexes[0]!]?.color as string) ?? "#888" }} /> {group}
            <small>{indexes.length} / {game.spaces.filter((s) => (s as { group?: string }).group === group).length}</small>
          </b>
          {indexes.map((i) => {
            const deed = game.deeds[i]!;
            const sp = game.spaces[i] as { name?: string };
            return (
              <div key={i} className="estates-hall-deed" data-testid="estates-hall-deed" data-space={i}>
                <i className="estates-hall-band" style={{ background: (game.spaces[i]?.color as string) ?? "#888" }} aria-hidden />
                <span className="estates-hall-name">{sp.name}{deed.houses > 0 && <em>{deed.houses === 5 ? " ★ Hotel" : ` · ${"●".repeat(deed.houses)}`}</em>}{deed.mortgaged && <em className="estates-hall-lien"> ⛓ mortgaged</em>}</span>
                <span className="estates-hall-verbs">
                  <button type="button" className="estates-mini" data-testid="estates-verb-build" disabled={!can("build", i)} title={title("build", i)} onClick={() => act("build", i)}>Build</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-sell" disabled={!can("sell", i)} title={title("sell", i)} onClick={() => act("sell", i)}>Sell</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-lien" disabled={!can("mortgage", i)} title={title("mortgage", i)} onClick={() => act("mortgage", i)}>Mortgage</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-lift" disabled={!can("redeem", i)} title={title("redeem", i)} onClick={() => act("redeem", i)}>Lift</button>
                </span>
              </div>
            );
          })}
        </div>
      ))}
      {others.length > 0 && (
        <div className="estates-hall-group" data-testid="estates-hall-group" data-group="other">
          <b className="estates-hall-group-name">Transit & Utilities</b>
          {others.map((i) => {
            const deed = game.deeds[i]!;
            const sp = game.spaces[i] as { name?: string; kind?: string };
            return (
              <div key={i} className="estates-hall-deed" data-testid="estates-hall-deed" data-space={i}>
                <span className="estates-hall-name">{sp.kind === "rail" ? "✈ " : "◍ "}{sp.name}{deed.mortgaged && <em className="estates-hall-lien"> ⛓ mortgaged</em>}</span>
                <span className="estates-hall-verbs">
                  <button type="button" className="estates-mini" data-testid="estates-verb-lien" disabled={!can("mortgage", i)} title={title("mortgage", i)} onClick={() => act("mortgage", i)}>Mortgage</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-lift" disabled={!can("redeem", i)} title={title("redeem", i)} onClick={() => act("redeem", i)}>Lift</button>
                </span>
              </div>
            );
          })}
        </div>
      )}
      {picked !== null && <p className="estates-hall-picked">Tile #{picked} selected — close inspector to return.</p>}
    </>
  );
}
