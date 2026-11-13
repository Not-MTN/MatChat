"use client";
import React, { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/components/ui/Modal";
import { Field, inputClass } from "@/components/ui/Field";
import { chatTitle } from "@/lib/chat-format";
import { useChats } from "@/lib/chat-queries";
import { useCurrentUserId } from "@/lib/current-user";
import { GAME_KINDS, ENGINES, kindLabel } from "@/lib/games";
import { subscribeRealtime } from "@/lib/realtime-client";
import type { TournamentPlayer, TournamentRound } from "@/lib/games-arena";

type Tournament = { id: string; title: string; gameKind: string; status: string; size: number; creatorId: string; participants: TournamentPlayer[]; rounds: TournamentRound[] };
type PartyKind = "music_quiz" | "word_duel" | "sketch_guess";
type Party = { id: string; hostId: string; kind: PartyKind; status: string; round: number; totalRounds: number; scores: Record<string, { name: string; points: number }>; state: { audioUrl: string | null; options: string[]; hintLength: number; drawerId: string | null; drawerPrompt: string | null; revealedAnswer: string | null; guesses: { name: string; guess: string; feedback?: string[] }[]; strokes: { color: string; width: number; points: [number, number][] }[] } };
const names: Record<PartyKind, string> = { music_quiz: "Music quiz", word_duel: "Word duel", sketch_guess: "Sketch and guess" };
const actionClass = "min-h-11 rounded-lg border border-line px-3 py-2 text-sm font-semibold text-ink hover:bg-hover disabled:opacity-50";

async function request<T>(url: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(url, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof result?.error === "string" ? result.error : "Could not update games. Try again.");
  return result as T;
}

/** Tournaments and party rooms belong to a real chat, never a global lobby. */
export function ChatArenaSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const chats = useChats();
  const userId = useCurrentUserId();
  const qc = useQueryClient();
  const [chatId, setChatId] = useState("");
  const [title, setTitle] = useState("");
  const [gameKind, setGameKind] = useState("chess");
  const [size, setSize] = useState<4 | 8>(4);
  const [partyKind, setPartyKind] = useState<PartyKind>("word_duel");
  const [guess, setGuess] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const points = useRef<[number, number][]>([]);
  const eligible = (chats.data ?? []).filter((chat) => chat.type !== "secret");
  const selected = eligible.some((chat) => chat.id === chatId) ? chatId : "";
  const tournamentsKey = ["chat-tournaments", selected];
  const roomsKey = ["chat-party-rooms", selected];
  const tournaments = useQuery({ queryKey: tournamentsKey, enabled: open && !!selected, queryFn: () => request<{ tournaments: Tournament[] }>(`/api/tournaments?chatId=${encodeURIComponent(selected)}`) });
  const rooms = useQuery({ queryKey: roomsKey, enabled: open && !!selected, queryFn: () => request<{ rooms: Party[] }>(`/api/party-games?chatId=${encodeURIComponent(selected)}`) });
  useEffect(() => {
    if (!open || !selected) return;
    return subscribeRealtime((event) => {
      if (event.chatId !== selected) return;
      void qc.invalidateQueries({ queryKey: ["chat-tournaments", selected] });
      void qc.invalidateQueries({ queryKey: ["chat-party-rooms", selected] });
    });
  }, [open, selected, qc]);

  const act = async (url: string, method: "POST" | "PATCH", body: object) => {
    if (!selected || busy) return;
    setBusy(true); setError("");
    try {
      await request(url, method, { chatId: selected, ...body });
      await Promise.all([qc.invalidateQueries({ queryKey: ["chat-tournaments", selected] }), qc.invalidateQueries({ queryKey: ["chat-party-rooms", selected] })]);
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : "Could not update games."); return false; }
    finally { setBusy(false); }
  };
  const draw = (room: Party, e: React.PointerEvent<SVGSVGElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
    if (points.current.length < 200) points.current.push([x, y]);
    if (e.type === "pointerup" && points.current.length) {
      const stroke = { color: "#222222", width: 3, points: points.current };
      points.current = [];
      void act("/api/party-games", "PATCH", { roomId: room.id, action: "draw", stroke });
    }
  };

  return <Modal open={open} onClose={onClose} size="lg" label="Chat tournaments and party games">
    {open && <div className="space-y-4 p-5">
      <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-bold">Chat games</h2><button type="button" className={actionClass} onClick={onClose}>Close</button></div>
      <p className="text-sm text-mist">Choose a conversation. Only its members can see and play its games; secret chats are excluded.</p>
      <Field label="Conversation"><select className={inputClass} value={selected} onChange={(e) => { setChatId(e.target.value); setError(""); }}><option value="">Choose a chat</option>{eligible.map((chat) => <option key={chat.id} value={chat.id}>{chatTitle(chat)}</option>)}</select></Field>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {selected && <>
        <section className="space-y-3 border-t border-line pt-4"><h3 className="font-bold">Tournaments</h3>
          <div className="grid gap-2 sm:grid-cols-2"><Field label="Tournament name"><input className={inputClass} maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} /></Field><Field label="Game"><select className={inputClass} value={gameKind} onChange={(e) => setGameKind(e.target.value)}>{GAME_KINDS.filter((kind) => ENGINES[kind].uiPlayable !== false).map((kind) => <option value={kind} key={kind}>{kindLabel(kind)}</option>)}</select></Field><Field label="Bracket size"><select className={inputClass} value={size} onChange={(e) => setSize(Number(e.target.value) === 8 ? 8 : 4)}><option value={4}>4 players</option><option value={8}>8 players</option></select></Field></div>
          <button type="button" className={actionClass} disabled={busy || !title.trim()} onClick={() => void act("/api/tournaments", "POST", { title: title.trim(), gameKind, size }).then((ok) => { if (ok) setTitle(""); })}>Create tournament</button>
          {tournaments.isPending ? <p role="status">Loading tournaments…</p> : tournaments.isError ? <p role="alert">Could not load tournaments.</p> : (tournaments.data?.tournaments ?? []).map((tournament) => <div key={tournament.id} className="space-y-2 rounded-lg border border-line p-3">
            <p className="font-semibold">{tournament.title} · {kindLabel(tournament.gameKind)} · {tournament.status}</p>
            <p className="text-sm text-mist">{tournament.participants.length}/{tournament.size}: {tournament.participants.map((player) => player.name).join(", ")}</p>
            {tournament.status === "open" && <div className="flex flex-wrap gap-2"><button type="button" className={actionClass} disabled={busy || tournament.participants.some((player) => player.userId === userId)} onClick={() => void act("/api/tournaments", "PATCH", { tournamentId: tournament.id, action: "join" })}>Join</button><button type="button" className={actionClass} disabled={busy} onClick={() => void act("/api/tournaments", "PATCH", { tournamentId: tournament.id, action: "start" })}>Start bracket</button></div>}
            {tournament.rounds.map((round) => <div key={round.roundIndex}><p className="text-sm font-semibold">{round.label}</p>{round.matches.map((match) => <div key={match.id} className="flex flex-wrap items-center gap-2 text-sm"><span>{match.p1?.name ?? "TBD"} vs {match.p2?.name ?? "TBD"}{match.winnerId ? ` · winner: ${match.p1?.userId === match.winnerId ? match.p1.name : match.p2?.name ?? "unknown"}` : ""}</span>{!match.winnerId && match.p1 && match.p2 && [match.p1, match.p2].map((player) => <button type="button" key={player.userId} className={actionClass} disabled={busy} onClick={() => void act("/api/tournaments", "PATCH", { tournamentId: tournament.id, action: "report_winner", matchId: match.id, winnerId: player.userId })}>Report {player.name}</button>)}</div>)}</div>)}
          </div>)}
        </section>
        <section className="space-y-3 border-t border-line pt-4"><h3 className="font-bold">Party games</h3><Field label="Game"><select className={inputClass} value={partyKind} onChange={(e) => setPartyKind(e.target.value as PartyKind)}>{Object.entries(names).map(([kind, label]) => <option value={kind} key={kind}>{label}</option>)}</select></Field><button type="button" className={actionClass} disabled={busy} onClick={() => void act("/api/party-games", "POST", { kind: partyKind })}>Create room</button>
          {rooms.isPending ? <p role="status">Loading rooms…</p> : rooms.isError ? <p role="alert">Could not load rooms.</p> : (rooms.data?.rooms ?? []).map((room) => <div key={room.id} className="space-y-2 rounded-lg border border-line p-3"><p className="font-semibold">{names[room.kind]} · Round {room.round}/{room.totalRounds} · {room.status}</p><p className="text-sm text-mist">{Object.values(room.scores).map((score) => `${score.name}: ${score.points}`).join(" · ")}</p>
            {!room.scores[userId ?? ""] && room.status !== "finished" && <button type="button" className={actionClass} disabled={busy} onClick={() => void act("/api/party-games", "PATCH", { roomId: room.id, action: "join" })}>Join room</button>}
            {room.state.audioUrl && room.kind === "music_quiz" && <audio controls src={room.state.audioUrl} />}
            {room.state.drawerPrompt && <p>Your word: {room.state.drawerPrompt}</p>}
            {room.state.hintLength > 0 && room.kind !== "music_quiz" && <p className="text-sm text-mist">{room.state.hintLength} letters</p>}
            {room.kind === "sketch_guess" && <svg viewBox="0 0 100 100" role="img" aria-label="Drawing canvas" className="h-40 w-full rounded-lg bg-white" style={{ touchAction: "none" }} onPointerDown={(e) => { if (room.state.drawerId !== userId || busy) return; points.current = []; e.currentTarget.setPointerCapture(e.pointerId); draw(room, e); }} onPointerMove={(e) => { if (room.state.drawerId === userId && e.buttons) draw(room, e); }} onPointerUp={(e) => { if (room.state.drawerId === userId) draw(room, e); }} onPointerCancel={() => { points.current = []; }}>{room.state.strokes.map((stroke, i) => <polyline key={i} points={stroke.points.map(([x, y]) => `${x * 100},${y * 100}`).join(" ")} fill="none" stroke={stroke.color} strokeWidth={stroke.width / 3} strokeLinecap="round" strokeLinejoin="round" />)}</svg>}
            {room.status !== "finished" && <><div className="flex flex-wrap gap-2">{room.state.options.map((option) => <button type="button" key={option} className={actionClass} disabled={busy} onClick={() => void act("/api/party-games", "PATCH", { roomId: room.id, action: "guess", guess: option })}>{option}</button>)}</div>{room.kind !== "music_quiz" && room.state.drawerId !== userId && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void act("/api/party-games", "PATCH", { roomId: room.id, action: "guess", guess }).then((ok) => { if (ok) setGuess(""); }); }}><input className={inputClass} aria-label="Your guess" maxLength={80} value={guess} onChange={(e) => setGuess(e.target.value)} /><button type="submit" className={actionClass} disabled={busy || !guess.trim()}>Guess</button></form>}{room.state.drawerId === userId && <button type="button" className={actionClass} disabled={busy} onClick={() => void act("/api/party-games", "PATCH", { roomId: room.id, action: "clear_canvas" })}>Clear drawing</button>}{room.hostId === userId && <button type="button" className={actionClass} disabled={busy} onClick={() => void act("/api/party-games", "PATCH", { roomId: room.id, action: "next_round" })}>Next round</button>}</>}
            {room.state.revealedAnswer && <p>Answer: {room.state.revealedAnswer}</p>}{room.state.guesses.map((entry, i) => <p key={i} className="text-sm text-mist">{entry.name}: {entry.guess} {entry.feedback?.join(" ")}</p>)}
          </div>)}
        </section>
      </>}
    </div>}
  </Modal>;
}
