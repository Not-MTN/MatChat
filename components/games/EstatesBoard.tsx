"use client";

import React, { useState } from "react";
import type { GamePlayerInfo } from "@/lib/games/client";
import type { Seat } from "@/lib/games/types";
import { estatesLegalMoves, estatesNetWorth, type EstatesState, type EstatesMove } from "@/lib/games/estates/engine";
import type { EstatesView, EstatesTradeView, EstatesLogView } from "./game-ui";

/**
 * MatChat Estates — the reference-picture edition.
 *
 * The screen is one dark gaming chrome around one classic table:
 *   ┌ top bar ─────────────────────────────────────────────────────┐
 *   │ title · [Board Properties Trade Cards Settings] · your turn │
 *   ├ players ─┬────────── the board on a lamplit desk ─┬ inspector┤
 *   │ + table  │   felt · MONOPOLY badge · decks · dice │  deed ·  │
 *   │   talk   ├────────── floating action pill ────────┤ info · cards│
 *   └──────────┴────────────────────────────────────────┴──────────┘
 * Everything is drawn from the redacted view and the shared map module;
 * client legality is the engine's own hint function, so a button that
 * cannot be answered by the engine does not exist here.
 *
 * Verification contract preserved: every data-testid, the runway/cube/flare
 * markup, and the pure-render promise (no timers, no effects, no storage,
 * no fetching — the SSE frames do the driving).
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
  { 1: "rotateX(-20deg) rotateY(24deg)", 6: "rotateX(-20deg) rotateY(204deg)", 2: "rotateX(-20deg) rotateY(-66deg)", 5: "rotateX(-20deg) rotateY(114deg)", 3: "rotateX(-66deg) rotateY(24deg)", 4: "rotateX(114deg) rotateY(24deg)" },
  { 1: "rotateX(-16deg) rotateY(20deg)", 6: "rotateX(-16deg) rotateY(200deg)", 2: "rotateX(-16deg) rotateY(-70deg)", 5: "rotateX(-16deg) rotateY(110deg)", 3: "rotateX(-70deg) rotateY(20deg)", 4: "rotateX(110deg) rotateY(20deg)" },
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

export const fmtCoin = (n: number): string => `$${Math.round(n).toLocaleString("en-US")}`;

/** The one icon language of the chrome — thin white line glyphs, no font. */
function EstIcon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    dice: (
      <>
        <rect x="4" y="4" width="16" height="16" rx="4" />
        <circle cx="9" cy="9" r="1.15" fill="currentColor" stroke="none" />
        <circle cx="15" cy="9" r="1.15" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.15" fill="currentColor" stroke="none" />
        <circle cx="9" cy="15" r="1.15" fill="currentColor" stroke="none" />
        <circle cx="15" cy="15" r="1.15" fill="currentColor" stroke="none" />
      </>
    ),
    home: <path d="M4 11.2 12 4.5l8 6.7M6.2 9.8V19h11.6V9.8" />,
    homeplus: (
      <>
        <path d="M4 11.2 12 4.5l8 6.7M6.2 9.8V19h11.6V9.8" />
        <path d="M12 12.6v4.2M9.9 14.7h4.2" />
      </>
    ),
    hotel: (
      <>
        <path d="M5.5 19V5.5h13V19" />
        <path d="M9 9.2h.9M12 9.2h.9M15 9.2h.9M9 12.4h.9M12 12.4h.9M15 12.4h.9M9.5 19v-3.6h5V19" />
        <path d="M3.5 19h17" />
      </>
    ),
    swap: <path d="M7.5 8.2H19M16 5l3 3.2-3 3M16.5 15.8H5M8 19l-3-3.2 3-3" />,
    cards: (
      <>
        <rect x="4" y="6.4" width="10.6" height="13.6" rx="2" />
        <path d="M9.4 4h8.4a2 2 0 0 1 2 2v11.4" />
      </>
    ),
    gear: (
      <>
        <circle cx="12" cy="12" r="3.1" />
        <path d="M12 3.4v2.4M12 18.2v2.4M3.4 12h2.4M18.2 12h2.4M5.9 5.9l1.7 1.7M16.4 16.4l1.7 1.7M18.1 5.9l-1.7 1.7M7.6 16.4l-1.7 1.7" />
      </>
    ),
    dots: (
      <>
        <circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />
      </>
    ),
    chevron: <path d="M6.5 9.5 12 15l5.5-5.5" />,
    end: <path d="M4 12h12.4M12.8 6.4 18.4 12l-5.6 5.6M20.4 5.6v12.8" />,
    close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
    scroll: (
      <>
        <path d="M6.5 3.5h9l3 3v14h-12z" />
        <path d="M9.5 8.5h6M9.5 12h6M9.5 15.5h3.6" />
      </>
    ),
    briefcase: (
      <>
        <rect x="4" y="7.6" width="16" height="12" rx="2" />
        <path d="M9.2 7.6V6.2a2 2 0 0 1 2-2h1.6a2 2 0 0 1 2 2v1.4M4 12.6h16" />
      </>
    ),
    gavel: <path d="M8.6 5.4 12 2l9.4 9.4-3.4 3.4zM13 8.4 5.8 15.6M4 20h9M3.2 16.6l4.2 4.2" />,
    send: <path d="M4.4 11 20 4l-6.6 16-2.4-6.4z" />,
    key: (
      <>
        <circle cx="8" cy="12" r="3.2" />
        <path d="M11.2 12H20M17 12v3M20 12v2.2" />
      </>
    ),
    coin: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 7.4v9.2M14.8 9.4c-2.6-1.7-5.9-.4-5.6 1.4.3 1.9 5.4.5 5.5 2.4.1 1.8-3.3 2.9-5.5 1.4" />
      </>
    ),
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      {paths[name] ?? null}
    </svg>
  );
}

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

/**
 * THE CUBES' CHOREOGRAPHY — one performance per cast.
 *
 * The old tumble was the same 600ms script every time, so two casts of the
 * same table (or the next player's cast) spun identically and read as "the
 * dice repeated". This derives the spin, the toss height and the drift from
 * the cast itself: the table's cast counter and the faces that came up. It is
 * a pure function — no `Math.random`, no clock — so the server and the
 * browser paint byte-identical markup, and no two consecutive casts can look
 * alike.
 */
function tumbleOf(rolls: number, dice: number[]): React.CSSProperties {
  const seed = dice.reduce((sum, die, i) => (sum + die * (i + 1) * 97) % 1_000_003, rolls * 2654435761);
  const spin = 720 + 360 * (seed % 3) + (seed % 97);
  const drift = ((seed >>> 3) % 71) - 35;
  const toss = 18 + ((seed >>> 5) % 17);
  return {
    ["--cast-spin" as string]: `${spin}deg`,
    ["--cast-drift" as string]: `${drift}deg`,
    ["--cast-toss" as string]: `${toss}px`,
  };
}

interface TileProps {
  index: number;
  space: Record<string, unknown>;
  deed?: { owner: number | null; houses: number; mortgaged: boolean } | null;
  ownerName?: string;
  flare: { key: number; kind: "land" | "salary" } | null;
  side: "bottom" | "left" | "top" | "right";
  corner: boolean;
  selected: boolean;
  /** The viewer's own token stands on this tile — seat-ringed so "you are HERE" reads at a glance. */
  here?: boolean;
  /** The seat hue of the viewer, for the here-ring. */
  hereHue?: string;
  /** The map-declared picture of the tile's group (the little tile illustration). */
  glyph?: string | null;
  /** The draw well's deck color ("estates-tile-deck-blue" / "…-orange"). */
  deckClass?: string | null;
  onPick: (index: number) => void;
}

const KIND_GLYPH: Record<string, string> = {
  go: "GO",
  rail: "🚂",
  utility: "💡",
  tax: "💍",
  draw: "?",
  jail: "JAIL",
  free: "PARK",
  "goto-jail": "GO TO",
};

function Tile({ index, space, deed, side, corner, selected, flare, ownerName, glyph, deckClass, here, hereHue, onPick }: TileProps) {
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
      aria-label={`${name}${owner !== null ? ` — owned by ${ownerName ?? `Player ${owner + 1}`}` : isProperty ? " — available" : ""}${deed?.mortgaged ? " — mortgaged" : ""}${here ? " — you are here" : ""}`}
      title={`${name}${owner !== null ? ` · ${ownerName}` : ""}${here ? " · you are here" : ""}`}
      data-owner={owner ?? undefined}
      style={{
        ...(owner !== null ? { ["--owner" as string]: SEAT_HUES[owner % SEAT_HUES.length] } : {}),
        ...(here ? { ["--here" as string]: hereHue ?? "#eab308" } : {}),
      }}
      className={[
        "estates-tile",
        `estates-tile-side-${side}`,
        `estates-tile-kind-${kind}`,
        corner ? "estates-tile-corner" : "",
        selected ? "estates-tile-selected" : "",
        here ? "estates-tile-here" : "",
        flare !== null ? "estates-tile-flare" : "",
        flare !== null ? "estates-tile-recent" : "",
        deed?.mortgaged ? "estates-tile-liened" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {color && !corner && <i className="estates-tile-band" style={{ background: color }} aria-hidden />}
      {!color && isProperty && !corner && <i className="estates-tile-band" style={{ background: "#64748b" }} aria-hidden />}

      {corner ? (
        <span className="estates-tile-corner-inner">
          {kind === "go" ? (
            <span className="est-go" aria-hidden><span>COLLECT</span><span className="est-go-big">GO</span></span>
          ) : kind === "jail" ? (
            <span className="est-jail" aria-hidden>
              <i className="est-jail-window" />
              <span className="est-jail-word">JAIL</span>
              <span className="est-jail-sub">JUST VISITING</span>
            </span>
          ) : kind === "free" ? (
            <span className="est-free" aria-hidden>
              <i className="est-free-sign">P</i>
              <span className="est-free-word">PARKING</span>
            </span>
          ) : kind === "goto-jail" ? (
            <span className="est-goto-jail" aria-hidden>
              <i className="est-officer">👮</i>
              <span>GO TO</span>
              <span className="est-goto-jail-word">JAIL</span>
            </span>
          ) : (
            <span className="estates-tile-corner-icon" aria-hidden>{KIND_GLYPH[kind] ?? "◈"}</span>
          )}
          <span className="estates-tile-name estates-tile-name-corner">{name}</span>
        </span>
      ) : (
        <span className="estates-tile-face">
          {kind === "property" ? (
            <>
              {glyph && <span className="estates-tile-glyph-group" aria-hidden>{glyph}</span>}
              <span className="estates-tile-name">{name}</span>
              {price !== null && <span className="estates-tile-price">{fmtCoin(price)}</span>}
            </>
          ) : kind === "rail" ? (
            <>
              <span className="estates-tile-glyph" aria-hidden>🚂</span>
              <span className="estates-tile-name">{name}</span>
              {price !== null && <span className="estates-tile-price">{fmtCoin(price)}</span>}
            </>
          ) : kind === "utility" ? (
            <>
              <span className="estates-tile-glyph" aria-hidden>{(name as string).toLowerCase().includes("electric") || (name as string).toLowerCase().includes("power") ? "💡" : "🚿"}</span>
              <span className="estates-tile-name">{name}</span>
              {price !== null && <span className="estates-tile-price">{fmtCoin(price)}</span>}
            </>
          ) : kind === "draw" ? (
            <>
              <span className={`estates-tile-draw-q ${deckClass ?? ""}`} aria-hidden>?</span>
              <span className="estates-tile-name estates-tile-name-draw">{name}</span>
            </>
          ) : kind === "tax" ? (
            <>
              <span className="estates-tile-glyph" aria-hidden>💍</span>
              <span className="estates-tile-name">{name}</span>
              {amount !== null && <span className="estates-tile-price estates-tile-tax">{fmtCoin(amount)}</span>}
            </>
          ) : (
            <>
              <span className="estates-tile-glyph" aria-hidden>{KIND_GLYPH[kind] ?? ""}</span>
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
  const [infoOpen, setInfoOpen] = useState(true);
  const [portfolioSeat, setPortfolioSeat] = useState<number | null>(null);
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
    if (myTurn && ph.t === "end") return "Manage properties or end your turn";
    if (myTurn) return you?.inJail ? "In the Lockup — roll doubles or buy your way out" : game.doubles > 0 ? "Doubles — roll again" : "Roll the dice and move";
    return `${floorName}'s turn`;
  })();

  const logSorted = [...game.log].sort((a, b) => b.n - a.n);
  const latestRoll = logSorted.find((ev) => ev.kind === "roll");
  // The recent casts, newest first: four seats' worth of proof that the dice
  // are the table's dice, not the last player's. A cast is identified by the
  // log's own monotonic sequence number, so the strip can never repeat a row.
  const castHistory = logSorted
    .filter((ev): ev is typeof ev & { dice: number[] } => ev.kind === "roll" && (ev.dice?.length ?? 0) > 0)
    .slice(0, 4);
  // THE TRAY RENDERS THE LOG — the same newest cast the chronicle and the
  // table talk print. `lastRoll` is the engine's live pointer and it is
  // cleared at every handoff; reading it alone meant the tray could vanish
  // (or, before, disagree) while the chat kept naming numbers. The log is
  // the table's one memory, so the cubes and the chat can never part ways.
  const shownRoll: number[] | null = (latestRoll?.dice?.length ? latestRoll.dice : null) ?? game.lastRoll;
  // The engine clears `lastRoll` at handoff — while it stands, the cast is
  // still the table's business ("roll again" belongs to the thrower alone);
  // once it leaves, the tray keeps the faces but stops claiming the turn.
  const castLive = game.lastRoll !== null;
  const rollTotal = shownRoll ? shownRoll.reduce((a, b) => a + b, 0) : 0;
  const rollDoubles = shownRoll ? shownRoll.every((d) => d === shownRoll[0]) : false;
  // The rules' round clock, as a viewer reads it: turns handed on, divided by
  // the table, plus the round being played.
  const round = Math.floor(game.turns / Math.max(1, game.seats)) + 1;
  const latestCard = logSorted.find((ev) => ev.kind === "card" && ev.card);
  const cardReveal = (() => {
    if (!latestCard || latestCard.n <= (logSorted.find((ev) => ev.kind === "roll")?.n ?? -1)) return null;
    const deckIndex = game.decks.findIndex((d) => d.id === latestCard.deck);
    return {
      deckName: game.decks[deckIndex]?.name ?? "the well",
      deckClass: deckIndex === 1 ? "estates-reveal-orange" : "estates-reveal-blue",
      text: game.cardTexts[latestCard.card!] ?? latestCard.card!,
      seat: latestCard.seat,
      key: latestCard.n,
    };
  })();

  const logLines = logSorted.slice(0, 7).map((ev) => ({ n: ev.n, ...sentenceOf(ev, game, players) })).filter((l) => l.text).slice(0, 5);

  const lastLand = logSorted.find((ev) => ev.kind === "land" && ev.space !== undefined);
  const newest = logSorted[0]?.n ?? -1;
  const landFlare = !finished && lastLand && lastLand.n >= newest - 5 ? { space: lastLand.space!, key: lastLand.n, kind: "land" as const } : null;
  const lastSalary = logSorted.find((ev) => ev.kind === "salary");
  const salaryFlare = !finished && lastSalary && lastSalary.n >= newest - 3 && lastSalary.n > (lastLand?.n ?? -1) ? { space: 0, key: lastSalary.n, kind: "salary" as const } : null;
  const flareFor = (index: number): { key: number; kind: "land" | "salary" } | null => (salaryFlare && salaryFlare.space === index ? salaryFlare : landFlare && landFlare.space === index ? landFlare : null);

  /**
   * The last cast's walk — a dot on every tile between the throw and the
   * landing, so the table can see WHERE a roll went, not just where it ended.
   * It is drawn from the log's own arithmetic and only while the story is
   * still true: the newest cast, its arrival still the seat's position, and
   * nothing between them but the two events a walk may pass through (the
   * Departure salary, the Lockup fine). Anything else — a card that moved
   * them further, a newer cast — and the trail goes dark rather than lie.
   */
  const castTrail = (() => {
    if (!latestRoll || !lastLand || lastLand.n <= latestRoll.n || lastLand.space === undefined) return null;
    if (lastLand.seat !== latestRoll.seat || latestRoll.n < newest - 5) return null;
    const between = logSorted.filter((e) => e.n > latestRoll.n && e.n < lastLand.n);
    if (between.some((e) => e.kind !== "salary" && e.kind !== "fine")) return null;
    const seat = lastLand.seat;
    const to = game.players[seat]?.position ?? -1;
    if (to !== lastLand.space) return null;
    const total = (latestRoll.dice ?? []).reduce((a, b) => a + b, 0);
    if (total <= 1) return null;
    const steps: number[] = [];
    for (let k = 1; k < total; k++) steps.push((((to - total + k) % n) + n) % n);
    return { seat, steps };
  })();

  /** Who stands on each tile — the runway clusters tokens from this alone. */
  const seatsAt = new Map<number, number[]>();
  game.players.forEach((p, s) => {
    seatsAt.set(p.position, [...(seatsAt.get(p.position) ?? []), s]);
  });

  const auction = game.phase.t === "auction" ? game.phase : null;

  // The inspector's showcase: the picked tile, or — until a tile is picked —
  // the priciest street on the board, the way a title card faces the table.
  const showcase = picked ?? (game.phase.t === "offer" || game.phase.t === "auction" ? game.phase.space : lastLand?.space) ?? game.spaces.reduce((best, sp, i) => {
    const price = typeof sp.price === "number" ? sp.price : -1;
    const bestPrice = typeof game.spaces[best]?.price === "number" ? (game.spaces[best]?.price as number) : -1;
    const isDeedKind = sp.kind === "property" || sp.kind === "rail" || sp.kind === "utility";
    const bestIsDeed = best === -1 ? false : (() => { const k = game.spaces[best]?.kind; return k === "property" || k === "rail" || k === "utility"; })();
    if (isDeedKind && (!bestIsDeed || price > bestPrice)) return i;
    return best;
  }, -1);
  const activeDeed = showcase >= 0 ? game.spaces[showcase] : null;

  /**
   * Net worth, read from the ENGINE rather than re-derived here: the same
   * function that ranks the final table is the one the rail quotes, so a
   * player can never be shown two different versions of their own standing.
   */
  const worthSeat = (seat: number): number => {
    try {
      return estatesNetWorth(state as unknown as EstatesState, seat as Seat);
    } catch {
      return game.players[seat]?.cash ?? 0;
    }
  };

  const totalDeeds = game.deeds.filter(Boolean).length;
  const myHouses = me !== null ? game.deeds.reduce((s, d) => s + (d?.owner === me && d.houses > 0 && d.houses < 5 ? d.houses : 0), 0) : 0;
  const myHotels = me !== null ? game.deeds.reduce((s, d) => s + (d?.owner === me && d.houses === 5 ? 1 : 0), 0) : 0;
  const myMortgaged = me !== null ? game.deeds.filter((d) => d?.owner === me && d.mortgaged).length : 0;

  // Helpers for build/sell/mortgage availability
  const buildOnShowcase = myTurn && showcase >= 0 && hints?.buildable?.includes(showcase);
  const canBuildAny = myTurn && (hints?.buildable?.length ?? 0) > 0;
  const hotelTarget = hints?.buildable?.find((s) => game.deeds[s]?.houses === 4) ?? null;

  const counterpartChips = (hints?.tradeableWith ?? game.players.map((p, s) => (p.eliminated || s === me ? -1 : s)).filter((s) => s >= 0));

  // On narrow screens the inspector column is a bottom sheet; any panel tab
  // (and City Hall / the chronicle) slides it over the board. "Board" closes.
  const panelOpen = activeTab !== "board" || hallOpen !== null;
  const viewingSeat = portfolioSeat ?? me ?? players[0]?.seat ?? 0;
  const canTrade = myTurn && has("trade-offer") && counterpartChips.length > 0;
  const composingTrade = tradeOpen && canTrade;
  const showInspector = activeTab === "board" || (activeTab === "properties" && picked !== null);
  const tradeExplanation = finished ? "This game has ended. You can still review properties and activity."
    : me === null ? "Only seated players can propose trades."
    : you?.eliminated ? "You are out of this game, but you can still inspect everyone's properties."
    : game.phase.t === "trade" ? "An offer is already on the table. Wait for its recipient to answer."
    : !myTurn ? `Wait for your turn to propose a trade. ${floorName} is playing.`
    : !canTrade ? "Finish the current purchase or auction first. You can trade before rolling, after landing, or while raising a debt."
    : "Exchange cash, properties, and release cards with another player. Nothing changes hands until they accept.";
  const closePanel = () => {
    setActiveTab("board");
    setHallOpen(null);
    setTradeOpen(false);
  };

  const handleTab = (tab: typeof activeTab) => {
    setActiveTab(tab);
    setHallOpen(null);
    setTradeOpen(false);
    if (tab === "properties") { setHallOpen("city"); setPicked(null); }
    else if (tab === "cards") setHallOpen("log");
    else if (tab === "trade" && canTrade) {
      if (me !== null && tradeDraft === null) {
        const counterpart = counterpartChips[0] ?? null;
        if (counterpart !== null && counterpart >= 0) setTradeDraft({ to: counterpart, giveMoney: 0, takeMoney: 0, giveSpaces: [], takeSpaces: [], giveKeys: 0, takeKeys: 0 });
      }
      setTradeOpen(true);
    } else if (tab === "board") {
      setHallOpen(null);
      setTradeOpen(false);
    }
  };

  const inspectorCard = activeDeed ? (
    <div className="estates-inspector-card" data-testid="estates-inspector-card">
      <EstatesStreetCard view={game} players={players} index={showcase} />
      <button
        type="button"
        className="estates-btn estates-btn-build"
        disabled={!buildOnShowcase}
        title={buildOnShowcase ? "Build on this property" : "Own the complete set, build evenly, and keep enough cash. Building is available on your turn."}
        onClick={() => {
          if (buildOnShowcase && showcase >= 0) onMove({ action: "build", space: showcase });
        }}
      >
        <EstIcon name="homeplus" size={16} /> {game.deeds[showcase]?.houses === 4 ? "Build Hotel" : "Build House"}{buildOnShowcase ? ` · ${fmtCoin((game.spaces[showcase]?.houseCost as number) ?? 0)}` : ""}
      </button>
      {(() => {
        const ivDeed = picked !== null ? (game.deeds[picked] ?? null) : null;
        const ivKind = picked !== null ? ((game.spaces[picked]?.kind as string) ?? "") : "";
        const ivOpen = ivDeed !== null && ivDeed.owner === me && me !== null && myTurn && !finished && (game.phase.t === "decide" || game.phase.t === "end" || game.phase.t === "debt");
        if (!ivOpen || picked === null) return null;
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
      {picked !== null && (
        <button type="button" aria-label="Close" className="estates-inspector-x" onClick={() => { setPicked(null); if (hallOpen !== "city") closePanel(); }}>
          <EstIcon name="close" size={13} />
        </button>
      )}
    </div>
  ) : null;

  return (
    <div className={`estates-shell ${full ? "" : "estates-shell-card"} ${panelOpen ? "estates-panel-open" : ""}`} data-estates-board="" data-seats={game.seats}>
      <div className="estates-aurora" aria-hidden />
      <div className="estates-shell-inner">
        {/* ── Top bar ─────────────────────────────────────────────────── */}
        <div className="estates-topbar">
          <div className="estates-topbar-left">
            <span className="estates-topbar-avatar" aria-hidden>🎩</span>
            <span className="estates-topbar-title">
              <b>MatChat Estates</b>
              <small>
                {game.mapName} · {game.seats} players
                {game.rules.roundLimit > 0 ? ` · Round ${round} of ${game.rules.roundLimit}` : ` · Round ${round}`}
              </small>
            </span>
          </div>
          <nav className="estates-topbar-tabs" aria-label="Game panels">
            <button type="button" aria-label="Board panel" className={`estates-tab ${activeTab === "board" ? "estates-tab-active" : ""}`} aria-pressed={activeTab === "board"} data-testid="estates-tab-board" onClick={() => handleTab("board")}><EstIcon name="dice" size={15} /> <span className="estates-tab-label">Board</span></button>
            <button type="button" aria-label="Properties panel" className={`estates-tab ${activeTab === "properties" ? "estates-tab-active" : ""}`} aria-pressed={activeTab === "properties"} data-testid="estates-tab-properties" onClick={() => handleTab("properties")}><EstIcon name="home" size={15} /> <span className="estates-tab-label">Properties</span></button>
            <button type="button" aria-label="Trade panel" className={`estates-tab ${activeTab === "trade" ? "estates-tab-active" : ""}`} aria-pressed={activeTab === "trade"} data-testid="estates-tab-trade" onClick={() => handleTab("trade")}><EstIcon name="swap" size={15} /> <span className="estates-tab-label">Trade</span></button>
            <button type="button" aria-label="Activity panel" className={`estates-tab ${activeTab === "cards" ? "estates-tab-active" : ""}`} aria-pressed={activeTab === "cards"} data-testid="estates-tab-cards" onClick={() => handleTab("cards")}><EstIcon name="cards" size={15} /> <span className="estates-tab-label">Activity</span></button>
            <button type="button" aria-label="Rules panel" className={`estates-tab ${activeTab === "settings" ? "estates-tab-active" : ""}`} aria-pressed={activeTab === "settings"} data-testid="estates-tab-settings" onClick={() => handleTab("settings")}><EstIcon name="gear" size={15} /> <span className="estates-tab-label">Rules</span></button>
          </nav>
          <div className="estates-topbar-right">
            <span className="estates-yourturn-badge" data-testid="estates-turnflag"><i /> {finished ? "Game over" : myTurn ? "Your turn" : `${floorName}'s turn`}</span>
          </div>
        </div>

        <div className="estates-main">
          {/* ── Left: the players, then the table talk ──────────────────── */}
          <aside className="estates-left">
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
                    <span className="estates-seat-avatar" style={{ background: SEAT_HUES[player.seat % SEAT_HUES.length] }}>
                      <span aria-hidden>{SEAT_MASCOTS[player.seat % SEAT_MASCOTS.length]}</span>
                    </span>
                    <span className="estates-seat-body">
                      <b className="estates-seat-name">
                        {isYou ? "You" : shortName(playerLabel(player, player.seat))}
                        {isYou && <span className="estates-seat-crown" aria-hidden>👑</span>}
                      </b>
                      <span className="estates-seat-fig" data-testid="estates-seat-cash">
                        {view.eliminated ? "OUT" : fmtCoin(view.cash)}
                        {!view.eliminated && (
                          <small className="estates-seat-worth" title="Net worth — purse plus deeds plus lumber. The game is ranked by this.">
                            ≈{fmtCoin(worthSeat(player.seat))}
                          </small>
                        )}
                      </span>
                      <span className="estates-seat-meta">
                        <span className="estates-seat-meta-deeds">{myDeedIndexes(player.seat).length} deeds</span>
                        <span>{(game.spaces[view.position]?.name as string) ?? `Space ${view.position}`}</span>
                        {view.jailFreeCards > 0 && <span>🗝{view.jailFreeCards}</span>}
                        {view.inJail && <span className="estates-seat-meta-jail">try {view.jailAttempts} of {game.rules.jailTurns}</span>}
                      </span>
                      <span className="estates-seat-portfolio" aria-label={`${playerLabel(player, player.seat)} properties`}>
                        {myDeedIndexes(player.seat).map((index) => (
                          <button key={index} type="button" className="estates-portfolio-deed"
                            aria-label={`Inspect ${game.spaces[index]?.name}${game.deeds[index]?.mortgaged ? " (mortgaged)" : ""}`}
                            title={`${game.spaces[index]?.name}${game.deeds[index]?.mortgaged ? " · mortgaged" : ""}`}
                            style={{ background: (game.spaces[index]?.color as string) ?? "#64748b" }}
                            onClick={() => { setPicked(index); setActiveTab("properties"); setHallOpen(null); }}>
                            {game.deeds[index]?.mortgaged ? "×" : game.deeds[index]?.houses === 5 ? "H" : game.deeds[index]?.houses || ""}
                          </button>
                        ))}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>

            <p className="estates-ownership-key">Tile stripe = property set. Colored outline + animal = owner. Tap a tile for rent and actions.</p>
            {full && !finished && (
              <div className="estates-chat">
                <div className="estates-chat-log">
                  {logLines.slice(0, 4).map((l) => (
                    <div key={l.n} className="estates-chat-line">
                      <span className="estates-chat-avatar" aria-hidden>{l.icon || "🏙"}</span>
                      <span>
                        <b>{l.text?.split(" ")[0]}</b> <small>just now</small>
                        <br />
                        {l.text}
                      </span>
                    </div>
                  ))}
                  {logLines.length === 0 && (
                    <div className="estates-chat-line">
                      <span className="estates-chat-avatar" aria-hidden>🎩</span>
                      <span>
                        <b>The table</b> <small>just now</small>
                        <br />
                        Your turn, {me !== null ? shortName(playerLabel(playerFor(players, me), me)) : "player"}!
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </aside>

          {/* ── Center: the lamplit desk, the board, the action pill ────── */}
          <section className="estates-stage-wrap">
            <div className="estates-stage">
              {ring > 0 ? (
                <div className="estates-ring" style={{ gridTemplateColumns: `repeat(${ring}, minmax(0,1fr))`, gridTemplateRows: `repeat(${ring}, minmax(0,1fr))` }} data-testid="estates-ring">
                  {game.spaces.map((space, index) => {
                    const pos = tilePos(index);
                    if (!pos) return null;
                    const spKind = space.kind as string;
                    const spGroup = spKind === "property" ? ((space.group as string) ?? null) : null;
                    return (
                      <div key={index} style={{ gridRow: pos.row, gridColumn: pos.col }} className="estates-cell">
                        <Tile
                          index={index}
                          space={space}
                          deed={game.deeds[index]}
                          ownerName={game.deeds[index]?.owner != null ? playerLabel(playerFor(players, game.deeds[index]!.owner!), game.deeds[index]!.owner!) : undefined}
                          side={tileSide(index)}
                          corner={isCorner(index)}
                          selected={picked === index}
                          here={me !== null && game.players[me]?.position === index}
                          hereHue={me !== null ? SEAT_HUES[me % SEAT_HUES.length] : undefined}
                          flare={flareFor(index)}
                          glyph={spGroup ? (game.glyphs[spGroup] ?? null) : null}
                          deckClass={spKind === "draw" ? (game.decks.findIndex((d) => d.id === (space.deck as string)) === 1 ? "estates-tile-deck-orange" : "estates-tile-deck-blue") : null}
                          onPick={(i) => { setPicked(i); setActiveTab("properties"); setHallOpen(null); }}
                        />
                      </div>
                    );
                  })}

                  <div className="estates-keep" style={{ gridRow: `2 / ${ring}`, gridColumn: `2 / ${ring}` }}>
                    <i className="estates-lamp" aria-hidden />
                    <div className="estates-keep-inner">
                      <div className="estates-monopoly-logo">
                        <span className="estates-logo-hat" aria-hidden>🎩</span>
                        <span className="estates-logo-text">ESTATES</span>
                      </div>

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

                      {shownRoll && !finished && (
                        <div
                          className="estates-dice"
                          data-testid="estates-dice"
                          aria-label={`last roll ${shownRoll.join(", ")}`}
                          key={`cast-${game.rolls}`}
                          data-roll={latestRoll?.n}
                          data-cast={game.rolls}
                          data-seat={latestRoll?.seat ?? undefined}
                          data-doubles={castLive && rollDoubles ? "1" : undefined}
                          style={tumbleOf(game.rolls, shownRoll)}
                        >
                          <div className="estates-dice-tray">
                            {shownRoll.map((v, i) => (
                              <span
                                key={i}
                                className={`est-cube est-cube-${i}`}
                                data-v={v}
                                style={{
                                  transform: CUBE_ORIENT[i > 0 ? 1 : 0][v ?? 1],
                                  ["--rest" as string]: CUBE_ORIENT[i > 0 ? 1 : 0][v ?? 1],
                                  ["--cast-slot" as string]: `${i * 90}ms`,
                                }}
                              >
                                {CUBE_FACES.map((f) => (
                                  <i key={f.v} className={`est-cube-face est-cube-face-${f.pos} ${f.v === v ? "est-front" : ""}`}>
                                    {CUBE_PIPS[f.v].map(([x, y], k) => (
                                      <b key={k} style={{ left: `${x}%`, top: `${y}%` }} />
                                    ))}
                                  </i>
                                ))}
                                <i className="est-cube-sheen" aria-hidden />
                              </span>
                            ))}
                            <span className="estates-dice-sum" aria-hidden>
                              <small>total</small>
                              {rollTotal}
                            </span>
                          </div>
                          <p className="estates-dice-caption" aria-live="polite">
                            {latestRoll ? (
                              <b className="estates-dice-who" style={{ ["--seat" as string]: SEAT_HUES[latestRoll.seat % SEAT_HUES.length] }}>
                                <i aria-hidden>{SEAT_MASCOTS[latestRoll.seat % SEAT_MASCOTS.length]}</i>
                                {shortName(playerLabel(playerFor(players, latestRoll.seat), latestRoll.seat))}
                              </b>
                            ) : (
                              <b className="estates-dice-who">The table</b>
                            )}
                            <span className="estates-dice-math">
                              {shownRoll.join(" + ")} = {rollTotal}
                            </span>
                            {castLive && rollDoubles && (
                              <em className="estates-dice-doubles">
                                {shownRoll.length > 2 ? "Triplet" : "Doubles"} — roll again
                              </em>
                            )}
                          </p>
                          {castHistory.length > 0 && (
                            <ol className="estates-casts" data-testid="estates-casts" aria-label="Recent casts">
                              {castHistory.map((cast, i) => (
                                <li
                                  key={cast.n}
                                  data-seat={cast.seat}
                                  data-latest={i === 0 ? "1" : undefined}
                                  style={{ ["--seat" as string]: SEAT_HUES[cast.seat % SEAT_HUES.length] }}
                                >
                                  <i aria-hidden>{SEAT_MASCOTS[cast.seat % SEAT_MASCOTS.length]}</i>
                                  <span>{cast.dice.join(" + ")}</span>
                                  <b>{cast.dice.reduce((a, b) => a + b, 0)}</b>
                                </li>
                              ))}
                            </ol>
                          )}
                        </div>
                      )}

                      {game.pot > 0 && <div className="estates-pot" data-testid="estates-pot"><span>⛲</span><b>{fmtCoin(game.pot)}</b><small> waits at the rest</small></div>}

                      {cardReveal && !finished && full && (
                        <div className={`estates-reveal ${cardReveal.deckClass}`} data-testid="estates-reveal" key={cardReveal.key}>
                          <span className="estates-reveal-card" aria-hidden>
                            <i className="estates-reveal-corner tl" /><i className="estates-reveal-corner tr" /><i className="estates-reveal-corner bl" /><i className="estates-reveal-corner br" />
                            <b>{cardReveal.deckName}</b>
                          </span>
                          <span className="estates-reveal-text">{cardReveal.text}</span>
                        </div>
                      )}

                      {!finished && (
                        <div className="estates-status-wrap">
                          <p key={status} className="estates-status" data-testid="estates-status" aria-live="polite">{status}</p>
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
                    {castTrail &&
                      castTrail.steps.map((space) => {
                        const pos = tilePos(space);
                        if (!pos) return null;
                        return (
                          <i
                            key={`trail-${space}`}
                            data-testid="estates-trail-dot"
                            data-space={space}
                            className="estates-trail-dot"
                            style={{
                              left: `${(((pos.col - 0.5) / ring) * 100).toFixed(4)}%`,
                              top: `${(((pos.row - 0.5) / ring) * 100).toFixed(4)}%`,
                              ["--trail" as string]: SEAT_HUES[castTrail.seat % SEAT_HUES.length],
                            }}
                          />
                        );
                      })}
                    {game.players.map((p, seat) => {
                      const pos = tilePos(p.position);
                      if (!pos) return null;
                      // Tokens sharing a tile fan out around its centre — one on
                      // the middle, pairs stacked, trios and quartets in a ring —
                      // so every pawn stays visible no matter who visits.
                      const cluster = seatsAt.get(p.position) ?? [seat];
                      const k = Math.max(0, cluster.indexOf(seat));
                      const c = cluster.length;
                      const radius = c === 1 ? 0 : c <= 4 ? 42 : 54;
                      const angle = ((-90 + (360 * k)) / c) * (Math.PI / 180);
                      const ox = Math.round(Math.cos(angle) * radius * 10) / 10;
                      const oy = Math.round(Math.sin(angle) * radius * 10) / 10;
                      const scale = c === 1 ? 1 : c <= 3 ? 0.88 : 0.76;
                      const edge = tileSide(p.position);
                      return (
                        <i key={seat} data-testid="estates-token" data-seat={seat} data-space={p.position} className={`estates-token-x ${edge === "top" || edge === "bottom" ? "tok-late-x" : ""}`} style={{ left: `${(((pos.col - 0.5) / ring) * 100).toFixed(4)}%` }}>
                          <i
                            className={`estates-token ${seat === floor && !p.eliminated ? "estates-token-active" : ""} ${p.eliminated ? "estates-token-ghost" : ""} ${!p.eliminated && p.inJail ? "estates-token-jailed" : ""}`}
                            style={{
                              top: `${(((pos.row - 0.5) / ring) * 100).toFixed(4)}%`,
                              background: SEAT_HUES[seat % SEAT_HUES.length],
                              ["--ox" as string]: `${ox}%`,
                              ["--oy" as string]: `${oy}%`,
                              ["--tok-scale" as string]: `${scale}`,
                            }}
                          >
                            <span className="estates-token-mascot">{SEAT_MASCOTS[seat % SEAT_MASCOTS.length]}</span>
                            {seat === me && !p.eliminated && <span className="estates-token-tag">YOU</span>}
                            <span className="estates-token-base" aria-hidden />
                          </i>
                        </i>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <p className="estates-status">This map&apos;s loop needs a multiple of four.</p>
              )}
            </div>

            {/* ── The floating action pill ────────────────────────────────── */}
            {!finished && (
              <div className="estates-shelf" data-testid="estates-shelf">
                <div className="estates-shelf-left">
                  <span className="estates-shelf-avatar" aria-hidden>{me !== null ? SEAT_MASCOTS[me % SEAT_MASCOTS.length] : "🎩"}</span>
                  <span className="estates-shelf-turn">
                    <b>{myTurn ? "Your turn" : `${floorName}'s turn`}</b>
                    <small>{myTurn ? status : status}</small>
                  </span>
                </div>
                <div className="estates-shelf-actions">
                  {game.phase.t === "decide" && myTurn && (
                    <>
                      <button
                        type="button"
                        data-testid="estates-roll"
                        className="estates-btn estates-btn-primary estates-btn-roll"
                        data-your-turn="1"
                        title="The server throws the dice; every client sees the same cast, and every cast is its own throw."
                        onClick={() => onMove({ action: "roll" })}
                      >
                        <EstIcon name="dice" size={18} />
                        <span className="estates-btn-text">{shownRoll && shownRoll.length > 2 ? "Roll Three" : "Roll Dice"}</span>
                        <span className="estates-btn-kbd" aria-hidden>{game.doubles > 0 ? "again" : `${game.seats}`}</span>
                      </button>
                      {has("pay-fine") && <button type="button" data-testid="estates-pay-fine" className="estates-btn estates-btn-gold" onClick={() => onMove({ action: "pay-fine" })}><EstIcon name="coin" size={15} /> <span className="estates-btn-text">Pay {fmtCoin(game.rules.jailFine)}</span></button>}
                      {has("use-key") && <button type="button" data-testid="estates-use-key" className="estates-btn estates-btn-ghost" onClick={() => onMove({ action: "use-key" })}><EstIcon name="key" size={15} /> <span className="estates-btn-text">Use key</span></button>}
                    </>
                  )}
                  {game.phase.t === "offer" && myTurn && (
                    <>
                      {has("buy") && (
                        <button type="button" data-testid="estates-buy" className="estates-btn estates-btn-primary" onClick={() => onMove({ action: "buy" })}>
                          <EstIcon name="home" size={16} /> <span className="estates-btn-text">Buy {(game.spaces[game.phase.space]?.name as string) ?? "Property"} · {fmtCoin((game.spaces[game.phase.space]?.price as number) ?? 0)}</span>
                        </button>
                      )}
                      <button type="button" data-testid="estates-pass" className="estates-btn estates-btn-ghost" onClick={() => onMove({ action: "pass" })}><span className="estates-btn-text">{game.rules.auctions ? "Send to auction" : "Let it ride"}</span></button>
                    </>
                  )}
                  {game.phase.t === "end" && myTurn && (
                    <button type="button" data-testid="estates-end" className="estates-btn estates-btn-primary" onClick={() => onMove({ action: "end" })}><EstIcon name="end" size={16} /> <span className="estates-btn-text">End Turn</span></button>
                  )}

                  {myTurn && <button type="button" className="estates-btn estates-btn-ghost" onClick={() => handleTab("properties")}>
                    <EstIcon name="homeplus" size={18} /> <span className="estates-btn-text">Manage properties{canBuildAny ? " · Build available" : ""}{hotelTarget !== null ? " · Hotel available" : ""}</span>
                  </button>}

                  <span className="estates-shelf-tools">
                    <button type="button" data-testid="estates-open-city" className={`estates-btn estates-btn-tool ${hallOpen === "city" ? "estates-btn-lit" : ""}`} aria-label="City Hall — your portfolio" title="City Hall — your portfolio" onClick={() => handleTab(hallOpen === "city" ? "board" : "properties")}>
                      <EstIcon name="briefcase" size={16} />
                    </button>
                    <button type="button" data-testid="estates-open-log" className={`estates-btn estates-btn-tool ${hallOpen === "log" ? "estates-btn-lit" : ""}`} aria-label="The city chronicle" title="The city chronicle" onClick={() => handleTab(hallOpen === "log" ? "board" : "cards")}>
                      <EstIcon name="scroll" size={16} />
                    </button>
                    {has("trade-offer") && !finished && (
                      <button
                        type="button"
                        data-testid="estates-open-trade"
                        className={`estates-btn estates-btn-tool ${tradeOpen ? "estates-btn-lit" : ""}`}
                        aria-label="Propose a trade"
                        title="Propose a trade"
                        onClick={() => handleTab(composingTrade ? "board" : "trade")}
                      >
                        <EstIcon name="swap" size={16} />
                      </button>
                    )}
                  </span>
                </div>
                {game.phase.t === "debt" && game.turn === me && me !== null && (
                  <div className="estates-debt-banner" data-testid="estates-debt-banner">
                    <span className="estates-debt-icon" aria-hidden>📜</span>
                    <span>You owe {fmtCoin(game.phase.amount)}{game.phase.creditor !== null ? ` to ${shortName(playerLabel(playerFor(players, game.phase.creditor), game.phase.creditor))}` : " the bank"} · sell, lien, or trade — {fmtCoin(Math.max(0, game.phase.amount - (you?.cash ?? 0)))} to raise</span>
                  </div>
                )}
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
                  <b data-testid="estates-result-line">{game.result?.winner === null ? "The city holds nobody" : game.result?.winner === me ? (game.result.reason === "bankruptcy" ? "You broke them all — the city is yours" : game.result.reason === "resign" ? "Last one sitting wins" : game.result.reason === "round-limit" ? "The gavel fell — the richest purse is yours" : "The city is yours") : game.result?.reason === "bankruptcy" ? `${shortName(playerLabel(playerFor(players, game.result.winner), game.result.winner))} owns the city` : game.result?.reason === "resign" ? `${shortName(playerLabel(playerFor(players, game.result.winner), game.result.winner))} takes the table` : game.result?.reason === "round-limit" ? `${shortName(playerLabel(playerFor(players, game.result.winner), game.result.winner))} leads the richest purse at the gavel` : `${shortName(playerLabel(playerFor(players, game.result!.winner!), game.result!.winner!))} takes the city`}</b>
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
          </section>

          {/* ── Right: the deed card, the count, the wells ────────────────── */}
          <aside className={`estates-right ${panelOpen ? "estates-right-open" : ""}`} aria-label={activeTab === "settings" ? "Table rules" : activeTab === "cards" ? "Game activity" : activeTab === "trade" ? "Trading" : "Properties and game information"}>
            <span className="estates-sheet-handle" aria-hidden />
            <button type="button" className="estates-right-close" data-testid="estates-panel-close" onClick={closePanel}>
              <EstIcon name="chevron" size={15} /> Back to the board
            </button>
            {showInspector && (inspectorCard ?? (
              <div className="estates-inspector-card" data-testid="estates-inspector-empty">
                <div className="estates-inspector-header">
                  <span className="estates-inspector-img" style={{ background: "linear-gradient(180deg,#33415e,#202b45)" }}>
                    <b aria-hidden>🏙</b>
                  </span>
                  <div className="estates-inspector-title">
                    <b>The city awaits</b>
                    <small>Tap any tile to read its deed</small>
                  </div>
                </div>
              </div>
            ))}

            {activeTab === "board" && <><div className="estates-gameinfo">
              <button type="button" className="estates-gameinfo-head" data-testid="estates-gameinfo-head" aria-expanded={infoOpen} onClick={() => setInfoOpen((v) => !v)}>
                <EstIcon name="scroll" size={15} /> Game Info
                <span className={infoOpen ? "" : "estates-gameinfo-caret"}><EstIcon name="chevron" size={13} /></span>
              </button>
              {infoOpen && (
                <>
                  <div className="estates-gameinfo-row"><span>Total Properties</span><b>{totalDeeds}</b></div>
                  <div className="estates-gameinfo-row"><span>Houses</span><b>{myHouses}</b></div>
                  <div className="estates-gameinfo-row"><span>Hotels</span><b>{myHotels}</b></div>
                  <div className="estates-gameinfo-row"><span>Mortgaged</span><b>{myMortgaged}</b></div>
                </>
              )}
            </div>

            <div className="estates-cardsleft">
              <div className="estates-cardsleft-head">
                <span className="estates-cardsleft-icon" aria-hidden><EstIcon name="cards" size={15} /></span>
                <span>{game.decks.map((d) => d.name).join(" / ")}<br /><small>{Object.values(game.deckRemaining).reduce((a, b) => a + b, 0)} cards left</small></span>
              </div>
              <div className="estates-cardsleft-preview"><span className="est-card-mini est-card-orange">?</span><span className="est-card-mini est-card-blue">🃏</span></div>
            </div>

            </>}

            {activeTab === "trade" && (
              <section className="estates-settings" data-testid="estates-trade-help">
                <h3>Trade with a player</h3>
                <p>{tradeExplanation}</p>
                <p>Properties with buildings cannot be traded. Sell the buildings across their color set first. Review both players’ cash and the set-completion warnings before accepting.</p>
                {canTrade && <button type="button" className="estates-btn estates-btn-primary" onClick={() => handleTab("trade")}>Compose an offer</button>}
                <button type="button" className="estates-btn estates-btn-ghost" onClick={() => handleTab("properties")}>Compare portfolios</button>
              </section>
            )}

            {activeTab === "settings" && (
              <div className="estates-settings">
                <b>Table Rules</b>
                <p>Rules are fixed when the game starts. Rent and salary are paid automatically.</p>
                <p>Buy an unowned property when you land on it{game.rules.auctions ? ", or send it to auction. Players bid in turn; folding leaves that auction" : "; passing leaves it with the bank"}.</p>
                <p>Own a complete color set to build. {game.rules.evenBuild ? "Build and sell evenly across the set. " : ""}Four houses can become a hotel. Mortgaged properties collect no rent.</p>
                <p>Doubles grant another roll; three consecutive doubles send you to jail. In jail, roll doubles, pay {fmtCoin(game.rules.jailFine)}, or use a release card.</p>
                <p>Manage and trade on your turn. During debt, sell buildings or mortgage properties to raise cash; payment resumes automatically.</p>
                <div className="estates-settings-row"><span>Parking jackpot</span><b>{game.rules.freeParkingJackpot ? "On" : "Off"}</b></div>
                <div className="estates-settings-row"><span>Ending</span><b>{game.rules.endOnFirstBankruptcy ? "First bankruptcy" : "Last surviving side"}</b></div>
                <div className="estates-settings-row"><span>Round limit</span><b>{game.rules.roundLimit > 0 ? `${game.rules.roundLimit} rounds · round ${round}` : "None — play it out"}</b></div>
                <div className="estates-settings-row"><span>Auctions</span><b>{game.rules.auctions ? "On" : "Off"}</b></div>
                <div className="estates-settings-row"><span>Even Build</span><b>{game.rules.evenBuild ? "On" : "Off"}</b></div>
                <div className="estates-settings-row"><span>Jail Fine</span><b>{fmtCoin(game.rules.jailFine)}</b></div>
                <div className="estates-settings-row"><span>Salary</span><b>{fmtCoin(game.salary)}</b></div>
                <div className="estates-settings-row"><span>Map</span><b>{game.mapName}</b></div>
              </div>
            )}

            {hallOpen === "city" && (
              <div className="estates-hall" data-testid="estates-hall">
                <div className="estates-portfolio-picker" aria-label="Whose properties">
                  {players.map((player) => <button key={player.seat} type="button" className="estates-chip"
                    aria-pressed={viewingSeat === player.seat} data-testid="estates-portfolio-player"
                    onClick={() => { setPortfolioSeat(player.seat); setPicked(null); }}>
                    {SEAT_MASCOTS[player.seat % SEAT_MASCOTS.length]} {player.seat === me ? "You" : shortName(playerLabel(player, player.seat))}
                  </button>)}
                </div>
                <p className="estates-hall-empty">{finished ? "Final holdings — this game has ended." : viewingSeat !== me ? "Viewing another player's holdings. Select a deed to inspect its rent." : !myTurn ? "You can inspect your deeds now. Manage them on your turn." : "Select a deed for its rent. Build, sell, or mortgage with the actions below."}</p>
                <HallView game={game} seat={viewingSeat} label={viewingSeat === me ? "Your Portfolio" : `${playerLabel(playerFor(players, viewingSeat), viewingSeat)}’s Portfolio`}
                  actions={myTurn && viewingSeat === me ? actions : []} hints={myTurn && viewingSeat === me ? hints : null}
                  picked={picked} onPick={setPicked} onMove={onMove} />
              </div>
            )}
            {hallOpen === "log" && (
              <div className="estates-log" data-testid="estates-log">
                <div className="estates-log-header"><b>Game Activity</b><span>{logSorted.length} recent events</span></div>
                <p className="estates-hall-empty">Newest first · rolls, purchases, rent, cards, and trades. Older events may leave this recent history.</p>
                {logSorted.length === 0 && <p className="estates-hall-empty">No moves yet. Activity will appear when play begins.</p>}
                <ul>
                  {logSorted.map((ev) => {
                    const s = sentenceOf(ev, game, players);
                    if (!s) return null;
                    return <li key={ev.n} data-testid="estates-log-line"><i aria-hidden>{s.icon}</i><span>{s.text}</span></li>;
                  })}
                </ul>
              </div>
            )}
          </aside>
        </div>
      </div>

      {auction && !finished && (
        <div className="estates-overlay" data-testid="estates-auction" role="dialog" aria-label="Auction">
          <div className="estates-overlay-card">
            <div className="estates-overlay-kicker"><span aria-hidden><EstIcon name="gavel" size={15} /></span> Auction</div>
            <EstatesStreetCard view={game} players={players} index={auction.space} />
            <p className="estates-auction-cry" aria-live="polite">
              <span className="estates-gavel" key={`${auction.topBid}-${auction.topBidder ?? "x"}`} aria-hidden><EstIcon name="gavel" size={17} /></span>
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

      {game.phase.t === "trade" && !composingTrade && !finished && (
        <div className="estates-overlay" data-testid="estates-trade-overlay" role="dialog" aria-label="Trade">
          <div className="estates-overlay-card estates-overlay-card-trade">
            <p className="estates-overlay-kicker"><span aria-hidden><EstIcon name="briefcase" size={15} /></span> Trade Offer</p>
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

      {composingTrade && tradeDraft !== null && me !== null && !finished && (
        <div className="estates-overlay" role="dialog" aria-label="Compose a trade">
          <div className="estates-overlay-card estates-overlay-card-trade" data-testid="estates-trade">
            <div className="estates-trade-head">
              <b>Offer to {shortName(playerLabel(playerFor(players, tradeDraft.to), tradeDraft.to))}</b>
              <span className="estates-trade-who">
                {counterpartChips.map((seat) => (
                  <button key={seat} type="button" data-testid="estates-trade-counterpart" className={`estates-chip ${tradeDraft.to === seat ? "estates-chip-on" : ""}`} style={{ ["--chip" as string]: SEAT_HUES[seat % SEAT_HUES.length] }} onClick={() => setTradeDraft({ ...tradeDraft, to: seat, takeSpaces: tradeDraft.takeSpaces.filter((s) => myDeedIndexes(seat).includes(s)) })}>
                    {SEAT_MASCOTS[seat % SEAT_MASCOTS.length]} {shortName(playerLabel(playerFor(players, seat), seat))}
                  </button>
                ))}
              </span>
              <button type="button" aria-label="Close trade" className="estates-inspector-x" onClick={() => { setTradeOpen(false); setActiveTab("board"); }}>
                <EstIcon name="close" size={13} />
              </button>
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

/**
 * The title deed — the classic board's one true card, in MatChat's dress:
 * a cream sheet, the set's band across the top with the street's name and
 * price, the ward's postcard in the middle, and the rent ladder below.
 * The inspector shows it for whatever tile the table is looking at; the
 * auction lays the same card on the felt for the block.
 */
function EstatesStreetCard({ view, players, index }: { view: EstatesView; players: GamePlayerInfo[]; index: number }) {
  const sp = view.spaces[index] as Record<string, unknown>;
  const deed = view.deeds[index] ?? null;
  const kind = sp.kind as string;
  const group = (sp.group as string) ?? null;
  const price = typeof sp.price === "number" ? sp.price : null;
  const art = group ? (view.art[group] ?? null) : null;
  const glyph = group ? (view.glyphs[group] ?? null) : null;
  return (
    <div className="estates-streetcard" style={{ ["--chip" as string]: (sp.color as string) ?? "#888" }}>
      <div className="estates-streetcard-band" style={{ background: (sp.color as string) ?? "#666" }} aria-hidden>
        <b>{(sp.name as string) ?? kind}</b>
        {price !== null && <span className="estates-streetcard-price-tag">{fmtCoin(price)}</span>}
      </div>
      <div className="estates-streetcard-photo">
        {/* Local asset, lazy: the deed postcard rides inside a card that may
            render twice on one screen (inspector + auction) — next/image's
            optimizer would fan that out into server work for a small file. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {art ? <img className="estates-streetcard-img" src={art} alt="" loading="lazy" /> : (
          <b aria-hidden>{kind === "rail" ? "🚂" : kind === "utility" ? "💡" : kind === "tax" ? "💍" : kind === "draw" ? "?" : glyph ?? "◈"}</b>
        )}
      </div>
      <div className="estates-streetcard-head">
        <span className="estates-streetcard-house">MatChat Estates</span>
        {group && (
          <span className="estates-streetcard-group">
            <i aria-hidden />
            {group.charAt(0).toUpperCase() + group.slice(1)}
            <small>
              {view.deeds.filter((d, i) => d?.owner !== null && (view.spaces[i] as { group?: string } | undefined)?.group === group).length}
              /
              {view.spaces.filter((s) => (s as { group?: string } | undefined)?.group === group).length}
            </small>
          </span>
        )}
      </div>
      {kind === "property" && Array.isArray(sp.rent) && (
        <ol className="estates-streetcard-ladder">
          {(sp.rent as number[]).map((r, i) => (
            <li key={i} className={deed && deed.houses === i ? "estates-streetcard-ladder-active" : ""}>
              <i>{i === 5 ? "With Hotel" : i === 0 ? "Rent" : `With ${i} House${i > 1 ? "s" : ""}`}</i>
              <b>{fmtCoin(r)}</b>
            </li>
          ))}
          <li className="estates-streetcard-ladder-mortgage"><i>Mortgage Value</i><b>{fmtCoin(Math.floor(((sp.price as number) ?? 0) / 2))}</b></li>
        </ol>
      )}
      {kind === "rail" && Array.isArray(sp.rent) && <p className="estates-streetcard-note">Rent by stations: {(sp.rent as number[]).map((r, i) => `${i + 1}× ${fmtCoin(r)}`).join(" · ")}</p>}
      {kind === "utility" && <p className="estates-streetcard-note">Rent = dice × {view.spaces.filter((s) => (s as { kind?: string }).kind === "utility").length === 2 ? "10" : "4"} (×10 if both owned)</p>}
      {typeof sp.amount === "number" && <p className="estates-streetcard-price">Pay <b>{fmtCoin(sp.amount)}</b></p>}
      <p className="estates-streetcard-deed">
        {deed
          ? deed.owner === null
            ? "Unowned"
            : <>Owned by <b>{shortName(playerLabel(playerFor(players, deed.owner), deed.owner))}</b></>
          : "On the market"}
        {deed?.mortgaged ? " · mortgaged ⛓" : ""}
        {deed && deed.houses > 0 ? ` · ${deed.houses === 5 ? "hotel" : `${deed.houses} houses`}` : ""}
      </p>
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
  label,
  game,
  seat,
  actions,
  hints,
  picked,
  onPick,
  onMove,
}: {
  label: string;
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
    if (dir === "build") return `${fmtCoin(sp.houseCost ?? 0)}` + (game.rules.evenBuild ? " · even build" : "");
    if (dir === "sell") return `gets ${fmtCoin(Math.floor((sp.houseCost ?? 0) / 2))} back`;
    if (dir === "mortgage") return `raises ${fmtCoin(Math.floor((sp.price ?? 0) / 2))}`;
    return `pays ${fmtCoin(Math.ceil(Math.floor((sp.price ?? 0) / 2) * 1.1))}`;
  };
  return (
    <>
      <div className="estates-hall-head"><b>{label}</b><span className="estates-hall-hint">{deedIndexes.length} deeds · {fmtCoin(game.players[seat]?.cash ?? 0)}</span></div>
      {deedIndexes.length === 0 && <p className="estates-hall-empty">No properties owned yet. Buy an unowned property when you land on it, win an auction, or arrange a trade.</p>}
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
                <button type="button" className="estates-hall-name estates-deed-link" onClick={() => onPick(i)}>{sp.name}{deed.houses > 0 && <em>{deed.houses === 5 ? " ★ Hotel" : ` · ${"●".repeat(deed.houses)}`}</em>}{deed.mortgaged && <em className="estates-hall-lien"> ⛓ mortgaged</em>}</button>
                {hints !== null && <span className="estates-hall-verbs">
                  <button type="button" className="estates-mini" data-testid="estates-verb-build" disabled={!can("build", i)} title={title("build", i)} onClick={() => act("build", i)}>Build</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-sell" disabled={!can("sell", i)} title={title("sell", i)} onClick={() => act("sell", i)}>Sell</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-lien" disabled={!can("mortgage", i)} title={title("mortgage", i)} onClick={() => act("mortgage", i)}>Mortgage</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-lift" disabled={!can("redeem", i)} title={title("redeem", i)} onClick={() => act("redeem", i)}>Lift</button>
                </span>}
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
                <button type="button" className="estates-hall-name estates-deed-link" onClick={() => onPick(i)}>{sp.kind === "rail" ? "🚂 " : "◍ "}{sp.name}{deed.mortgaged && <em className="estates-hall-lien"> ⛓ mortgaged</em>}</button>
                {hints !== null && <span className="estates-hall-verbs">
                  <button type="button" className="estates-mini" data-testid="estates-verb-lien" disabled={!can("mortgage", i)} title={title("mortgage", i)} onClick={() => act("mortgage", i)}>Mortgage</button>
                  <button type="button" className="estates-mini" data-testid="estates-verb-lift" disabled={!can("redeem", i)} title={title("redeem", i)} onClick={() => act("redeem", i)}>Lift</button>
                </span>}
              </div>
            );
          })}
        </div>
      )}
      {picked !== null && <p className="estates-hall-picked">Tile #{picked} selected — close inspector to return.</p>}
    </>
  );
}
