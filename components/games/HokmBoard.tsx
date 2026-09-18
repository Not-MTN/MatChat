"use client";
import React from "react";
import type { GamePlayerInfo } from "@/lib/games/client";
import type { HokmCard } from "@/lib/games/hokm";

const SUITS = ["♣", "♦", "♥", "♠"];
const suitColor = (s: number) => s === 1 || s === 2 ? "text-red-500" : "text-slate-900";
const label = (r: number) => r === 14 ? "A" : r === 13 ? "K" : r === 12 ? "Q" : r === 11 ? "J" : String(r);

export function HokmBoard({ state, yourSeat, turnSeat, players, playable, onMove, size = "full" }: {
  state: Record<string, unknown>; yourSeat: number | null; turnSeat: number | null;
  players: GamePlayerInfo[]; playable: boolean; onMove: (move: Record<string, unknown>) => void;
  size?: "card" | "full";
}) {
  const s = state as { phase?: string; trump?: number | null; hands?: HokmCard[][]; trick?: { seat: number; card: HokmCard }[]; score?: number[]; tricks?: number[]; ledSuit?: number | null };
  const hand = yourSeat !== null ? s.hands?.[yourSeat] ?? [] : [];
  const choose = s.phase === "choose-trump" && playable;
  const cardButton = (card: HokmCard, i: number) => (
    <button key={`${card.suit}-${card.rank}-${i}`} type="button" disabled={!playable}
      onClick={() => onMove({ action: "play", card })}
      className={`grid h-20 w-14 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-xl shadow-sm transition-transform hover:-translate-y-1 disabled:opacity-60 ${suitColor(card.suit)}`}>
      <span className="text-sm font-bold">{label(card.rank)}</span><span>{SUITS[card.suit]}</span>
    </button>
  );
  return <div className={`rounded-2xl bg-emerald-950 p-3 text-white ${size === "card" ? "max-w-[330px]" : "mx-auto max-w-[680px]"}`}>
    <div className="flex items-center justify-between text-xs text-white/75">
      <span>Hokm · teams {"0 & 2"} vs {"1 & 3"}</span><span>Score {s.score?.[0] ?? 0}–{s.score?.[1] ?? 0}</span>
    </div>
    <div className="mt-3 grid min-h-32 place-items-center rounded-xl bg-emerald-900/70 p-3">
      <div className="text-center text-sm"><div className="text-white/65">Tricks</div><strong>{s.tricks?.[0] ?? 0} – {s.tricks?.[1] ?? 0}</strong>
        <div className="mt-2 flex min-h-12 items-center justify-center gap-2">{(s.trick ?? []).map((t) => <span key={t.seat} className={`rounded bg-white px-2 py-1 text-lg ${suitColor(t.card.suit)}`}>{label(t.card.rank)}{SUITS[t.card.suit]} <small className="text-[9px] text-slate-500">P{t.seat + 1}</small></span>)}</div>
      </div>
    </div>
    <div className="mt-3 flex flex-wrap justify-center gap-2 text-xs">{players.map((p) => <span key={p.userId} className={`rounded-full px-2 py-1 ${p.seat === turnSeat ? "bg-amber-300 text-emerald-950" : "bg-white/10"}`}>P{p.seat + 1}{p.seat === yourSeat ? " · You" : ""}</span>)}</div>
    {choose ? <div className="mt-4"><p className="mb-2 text-center text-sm">You are hakem. Choose trump.</p><div className="flex justify-center gap-2">{SUITS.map((suit, i) => <button key={suit} type="button" onClick={() => onMove({ action: "trump", suit: i })} className={`rounded-lg bg-white px-4 py-2 text-xl ${suitColor(i)}`}>{suit}</button>)}</div></div> : <>
      <p className="mt-3 text-center text-xs text-white/65">{s.trump == null ? "Trump not chosen" : `Trump: ${SUITS[s.trump]}`} · {playable ? "Your play" : `Waiting for player ${(turnSeat ?? 0) + 1}`}</p>
      <div className="mt-3 flex justify-center gap-1 overflow-x-auto pb-1">{hand.map(cardButton)}</div>
    </>}
  </div>;
}
