"use client";

import React, { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n";
import { subscribeRealtime } from "@/lib/realtime-client";
import { toast } from "sonner";
import {
  ArcadePadIcon,
  ChecklistSquareIcon,
  CheckMarkIcon,
  CloseXIcon,
  CrownOwnerIcon,
  MusicNoteIcon,
  PaletteBoardIcon,
  PenComposeIcon,
  SlidersFxIcon,
  TrophyCupIcon,
} from "@/components/ui/AppIcons";
import type { ChatChecklistDto, WhiteboardStroke } from "@/lib/chat-collab";
import type {
  TournamentPlayer,
  TournamentRound,
  sanitizePartyRoomForViewer,
} from "@/lib/games-arena";

type WhiteboardData = {
  chatId: string;
  strokes: WhiteboardStroke[];
  updatedAt: string | null;
};

type TournamentRow = {
  id: string;
  chatId: string;
  creatorId?: string;
  title: string;
  gameKind: string;
  size: number;
  status: string;
  participants?: TournamentPlayer[];
  entrants?: TournamentPlayer[];
  rounds: TournamentRound[];
  winnerUserId?: string | null;
  winnerId?: string | null;
};

type PartyRoomData = ReturnType<typeof sanitizePartyRoomForViewer>;

const BOARD_COLORS = ["#10b981", "#38bdf8", "#f43f5e", "#facc15", "#a855f7", "#ffffff"] as const;

export function ChatCollabBar({
  chatId,
  currentUserId,
  isDirect = false,
}: {
  chatId: string | null;
  currentUserId: string | null;
  isDirect?: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();

  const [checklistsOpen, setChecklistsOpen] = useState(false);
  const [whiteboardOpen, setWhiteboardOpen] = useState(false);
  const [tournamentsOpen, setTournamentsOpen] = useState(false);
  const [partyOpen, setPartyOpen] = useState(false);

  const [listTitle, setListTitle] = useState("");
  const [listRawItems, setListRawItems] = useState("");
  const [newItemByChecklist, setNewItemByChecklist] = useState<Record<string, string>>({});

  const [brushColor, setBrushColor] = useState<string>(BOARD_COLORS[0]);
  const [brushWidth, setBrushWidth] = useState(4);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingPointsRef = useRef<[number, number][] | null>(null);

  const [tourTitle, setTourTitle] = useState("");
  const [tourGameKind, setTourGameKind] = useState("tictactoe");
  const [tourSize, setTourSize] = useState<4 | 8>(4);

  const [partyGuess, setPartyGuess] = useState("");
  const [partyBrushColor, setPartyBrushColor] = useState<string>("#38bdf8");
  const [triedWrongOptions, setTriedWrongOptions] = useState<Record<string, string[]>>({});
  const partyCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const partyPtsRef = useRef<[number, number][] | null>(null);

  const checklistsQ = useQuery({
    queryKey: ["chat-checklists", chatId],
    enabled: Boolean(chatId) && checklistsOpen,
    queryFn: async () => {
      const res = await fetch(`/api/chats/${encodeURIComponent(chatId!)}/checklists`, {
        cache: "no-store",
      });
      if (!res.ok) return { checklists: [] as ChatChecklistDto[] };
      return (await res.json()) as { checklists: ChatChecklistDto[] };
    },
  });

  const whiteboardQ = useQuery({
    queryKey: ["chat-whiteboard", chatId],
    enabled: Boolean(chatId) && whiteboardOpen,
    queryFn: async () => {
      const res = await fetch(`/api/chats/${encodeURIComponent(chatId!)}/whiteboard`, {
        cache: "no-store",
      });
      if (!res.ok) return { chatId: chatId!, strokes: [], updatedAt: null } as WhiteboardData;
      return (await res.json()) as WhiteboardData;
    },
  });

  const tournamentsQ = useQuery({
    queryKey: ["chat-tournaments", chatId],
    enabled: Boolean(chatId) && tournamentsOpen,
    queryFn: async () => {
      const res = await fetch(`/api/tournaments?chatId=${encodeURIComponent(chatId!)}`, {
        cache: "no-store",
      });
      if (!res.ok) return { tournaments: [] as TournamentRow[] };
      return (await res.json()) as { tournaments: TournamentRow[] };
    },
  });

  const partyQ = useQuery({
    queryKey: ["chat-party-games", chatId],
    enabled: Boolean(chatId) && partyOpen,
    queryFn: async () => {
      const res = await fetch(`/api/party-games?chatId=${encodeURIComponent(chatId!)}`, {
        cache: "no-store",
      });
      if (!res.ok) return { rooms: [] as PartyRoomData[] };
      return (await res.json()) as { rooms: PartyRoomData[] };
    },
  });

  useEffect(() => {
    if (!chatId) return;
    return subscribeRealtime((ev) => {
      if (ev.chatId === chatId && ev.type === "chat") {
        if (checklistsOpen) void qc.invalidateQueries({ queryKey: ["chat-checklists", chatId] });
        if (whiteboardOpen) void qc.invalidateQueries({ queryKey: ["chat-whiteboard", chatId] });
        if (tournamentsOpen) void qc.invalidateQueries({ queryKey: ["chat-tournaments", chatId] });
        if (partyOpen) void qc.invalidateQueries({ queryKey: ["chat-party-games", chatId] });
      }
    });
  }, [chatId, checklistsOpen, whiteboardOpen, tournamentsOpen, partyOpen, qc]);

  useEffect(() => {
    if (!whiteboardOpen) return;
    if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of whiteboardQ.data?.strokes ?? []) {
      if (s.points.length === 0) continue;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      s.points.forEach(([x, y]: [number, number], idx: number) => {
        const px = x * canvas.width;
        const py = y * canvas.height;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
  }, [whiteboardOpen, whiteboardQ.data]);

  const activeParty = partyQ.data?.rooms[0] ?? null;
  useEffect(() => {
    if (!partyOpen || !activeParty || activeParty.kind !== "sketch_guess") return;
    if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return;
    const canvas = partyCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of activeParty.state.strokes) {
      if (s.points.length === 0) continue;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = "round";
      ctx.beginPath();
      s.points.forEach(([x, y]: [number, number], idx: number) => {
        const px = x * canvas.width;
        const py = y * canvas.height;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
  }, [partyOpen, activeParty]);

  if (!chatId) return null;

  const createChecklist = async () => {
    const items = listRawItems
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!listTitle.trim() || items.length === 0) return;
    const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/checklists`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: listTitle.trim(), items }),
    });
    if (res.ok) {
      setListTitle("");
      setListRawItems("");
      void qc.invalidateQueries({ queryKey: ["chat-checklists", chatId] });
      toast.success(t("Checklist created"));
    }
  };

  const patchChecklist = async (
    checklistId: string,
    action: "toggle" | "add" | "remove",
    extra: { itemId?: string; text?: string }
  ) => {
    await fetch(`/api/chats/${encodeURIComponent(chatId)}/checklists`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ checklistId, action, ...extra }),
    });
    void qc.invalidateQueries({ queryKey: ["chat-checklists", chatId] });
  };

  const postWhiteboardAction = async (
    action: "stroke" | "undo" | "clear",
    stroke?: { color: string; width: number; points: [number, number][] }
  ) => {
    await fetch(`/api/chats/${encodeURIComponent(chatId)}/whiteboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, stroke }),
    });
    void qc.invalidateQueries({ queryKey: ["chat-whiteboard", chatId] });
  };

  const createTournament = async () => {
    if (!tourTitle.trim()) return;
    const res = await fetch("/api/tournaments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId,
        title: tourTitle.trim(),
        gameKind: tourGameKind,
        size: tourSize,
      }),
    });
    if (res.ok) {
      setTourTitle("");
      void qc.invalidateQueries({ queryKey: ["chat-tournaments", chatId] });
      toast.success(t("Bracket tournament created!"));
    }
  };

  const actTournament = async (
    tournamentId: string,
    action: "join" | "start" | "report_winner",
    extra?: { matchId?: string; winnerId?: string }
  ) => {
    const res = await fetch("/api/tournaments", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tournamentId, chatId, action, ...extra }),
    });
    const d = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) toast.error(d?.error || t("Could not update bracket"));
    void qc.invalidateQueries({ queryKey: ["chat-tournaments", chatId] });
  };

  const startPartyGame = async (kind: "music_quiz" | "word_duel" | "sketch_guess") => {
    const res = await fetch("/api/party-games", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId, kind, totalRounds: 5 }),
    });
    if (res.ok) {
      void qc.invalidateQueries({ queryKey: ["chat-party-games", chatId] });
      toast.success(t("Party Arcade started!"));
    }
  };

  const actParty = async (
    roomId: string,
    action: "join" | "guess" | "draw" | "clear_canvas" | "next_round",
    extra?: {
      guess?: string;
      stroke?: { color: string; width: number; points: [number, number][] };
    }
  ) => {
    const res = await fetch("/api/party-games", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomId, chatId, action, ...extra }),
    });
    if (res.ok && action === "guess" && extra?.guess) {
      const data = (await res.json().catch(() => null)) as { room?: PartyRoomData } | null;
      const solvedNow = Boolean(
        currentUserId && data?.room?.state.solvedBy.includes(currentUserId)
      );
      if (data?.room?.kind === "music_quiz" && !solvedNow) {
        const key = `${roomId}:${data.room.round}`;
        setTriedWrongOptions((prev) => ({
          ...prev,
          [key]: [...(prev[key] ?? []), extra.guess!],
        }));
      }
    }
    void qc.invalidateQueries({ queryKey: ["chat-party-games", chatId] });
  };

  return (
    <>
      <div
        className="flex items-center gap-1.5 overflow-x-auto border-b border-line/50 bg-panel/60 px-3 py-1 backdrop-blur-sm [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-chat-collab-bar=""
      >
        <button
          type="button"
          onClick={() => setChecklistsOpen(true)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line/70 bg-panel-2 px-2.5 py-0.5 text-[11px] font-bold text-mist transition hover:text-ink"
        >
          <ChecklistSquareIcon size={13} className="text-emerald-400" />
          <span>{t("Checklists")}</span>
        </button>
        <button
          type="button"
          onClick={() => setWhiteboardOpen(true)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line/70 bg-panel-2 px-2.5 py-0.5 text-[11px] font-bold text-mist transition hover:text-ink"
        >
          <PaletteBoardIcon size={13} className="text-sky-400" />
          <span>{t("Whiteboard")}</span>
        </button>
        <button
          type="button"
          onClick={() => setTournamentsOpen(true)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line/70 bg-panel-2 px-2.5 py-0.5 text-[11px] font-bold text-mist transition hover:text-ink"
        >
          <TrophyCupIcon size={13} className="text-amber-400" />
          <span>{t("Brackets")}</span>
        </button>
        <button
          type="button"
          onClick={() => setPartyOpen(true)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-fuchsia-500/30 bg-fuchsia-500/10 px-2.5 py-0.5 text-[11px] font-bold text-fuchsia-300 transition hover:bg-fuchsia-500/20"
        >
          <ArcadePadIcon size={13} />
          <span>{t("Party Arcade")}</span>
        </button>
        {isDirect && (
          <button
            type="button"
            onClick={() => {
              window.dispatchEvent(
                new window.CustomEvent("matchat:open-start-game", { detail: { chatId } })
              );
            }}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300 transition hover:bg-emerald-500/20"
          >
            <ArcadePadIcon size={13} />
            <span>{t("1v1 Games")}</span>
          </button>
        )}
      </div>

      {/* Collaborative Checklists Modal */}
      {checklistsOpen && (
        <Modal
          open={checklistsOpen}
          onClose={() => setChecklistsOpen(false)}
          label={t("Collaborative Checklists")}
          abovePlayer
          size="md"
        >
          <div className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="inline-flex items-center gap-2 text-base font-extrabold text-ink">
                <ChecklistSquareIcon size={17} className="text-emerald-400" />
                <span>{t("Collaborative Checklists")}</span>
              </h3>
              <button
                type="button"
                onClick={() => setChecklistsOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
                aria-label={t("Close")}>
                <CloseXIcon size={15} />
              </button>
            </div>

            <div className="space-y-2 rounded-2xl border border-line bg-inset/40 p-3">
              <input
                value={listTitle}
                onChange={(e) => setListTitle(e.target.value)}
                placeholder={t("Checklist title (e.g. Weekend Trip Tasks)")}
                className="mc-input w-full"
              />
              <textarea
                value={listRawItems}
                onChange={(e) => setListRawItems(e.target.value)}
                rows={2}
                placeholder={t("One task per line…")}
                className="mc-input w-full resize-none"
              />
              <button
                type="button"
                onClick={() => void createChecklist()}
                className="w-full rounded-xl bg-accent py-2 text-xs font-bold text-white"
              >
                + {t("Create Shared Checklist")}
              </button>
            </div>

            <div className="max-h-72 space-y-3 overflow-y-auto">
              {(checklistsQ.data?.checklists ?? []).map((cl) => (
                <div
                  key={cl.id}
                  className="space-y-2 rounded-2xl border border-line bg-panel p-3"
                >
                  <div className="text-sm font-extrabold text-ink">{cl.title}</div>
                  <div className="space-y-1.5">
                    {cl.items.map((item) => (
                      <label
                        key={item.id}
                        className="flex cursor-pointer items-center gap-2 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={item.done}
                          onChange={() =>
                            void patchChecklist(cl.id, "toggle", { itemId: item.id })
                          }
                          className="accent-emerald-500"
                        />
                        <span
                          className={
                            item.done ? "line-through text-fog" : "font-medium text-ink"
                          }
                        >
                          {item.text}
                        </span>
                        {item.completedBy && (
                          <span className="ms-auto text-[10px] text-emerald-400">
                            ✓ {item.completedBy}
                          </span>
                        )}
                      </label>
                    ))}
                  </div>
                  <div className="flex gap-1.5 pt-1">
                    <input
                      value={newItemByChecklist[cl.id] ?? ""}
                      onChange={(e) =>
                        setNewItemByChecklist((p) => ({
                          ...p,
                          [cl.id]: e.target.value,
                        }))
                      }
                      placeholder={t("Add item…")}
                      className="mc-input flex-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const txt = (newItemByChecklist[cl.id] ?? "").trim();
                        if (!txt) return;
                        setNewItemByChecklist((p) => ({ ...p, [cl.id]: "" }));
                        void patchChecklist(cl.id, "add", { text: txt });
                      }}
                      className="rounded-xl bg-panel-2 px-3 text-xs font-bold text-ink hover:bg-hover"
                    >
                      +
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Modal>
      )}

      {/* Shared Mini-Whiteboard Modal */}
      {whiteboardOpen && (
        <Modal
          open={whiteboardOpen}
          onClose={() => setWhiteboardOpen(false)}
          label={t("Shared Whiteboard")}
          abovePlayer
          size="lg"
        >
          <div className="space-y-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-2 text-base font-extrabold text-ink">
                <PaletteBoardIcon size={17} className="text-sky-400" />
                <span>{t("Real-Time Shared Whiteboard")}</span>
              </h3>
              <div className="flex items-center gap-1.5">
                {BOARD_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setBrushColor(c)}
                    className={`h-6 w-6 rounded-full border-2 ${
                      brushColor === c ? "border-white scale-110" : "border-transparent"
                    }`}
                    style={{ backgroundColor: c }}
                    aria-label={c}
                  />
                ))}
                <select
                  value={brushWidth}
                  onChange={(e) => setBrushWidth(Number(e.target.value))}
                  className="mc-input text-xs"
                >
                  <option value={3}>3px</option>
                  <option value={6}>6px</option>
                  <option value={12}>12px</option>
                </select>
                <button
                  type="button"
                  onClick={() => void postWhiteboardAction("undo")}
                  className="rounded-lg bg-panel-2 px-2.5 py-1 text-xs font-bold text-ink"
                >
                  ↩ {t("Undo")}
                </button>
                <button
                  type="button"
                  onClick={() => void postWhiteboardAction("clear")}
                  className="rounded-lg bg-danger/20 px-2.5 py-1 text-xs font-bold text-danger"
                >
                  {t("Clear")}
                </button>
              </div>
            </div>
            <canvas
              ref={canvasRef}
              width={560}
              height={320}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture?.(e.pointerId);
                const rect = e.currentTarget.getBoundingClientRect();
                drawingPointsRef.current = [
                  [
                    (e.clientX - rect.left) / rect.width,
                    (e.clientY - rect.top) / rect.height,
                  ],
                ];
              }}
              onPointerMove={(e) => {
                if (!drawingPointsRef.current) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const pt: [number, number] = [
                  Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
                  Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
                ];
                drawingPointsRef.current.push(pt);
                const ctx = e.currentTarget.getContext("2d");
                const prev =
                  drawingPointsRef.current[drawingPointsRef.current.length - 2];
                if (ctx && prev) {
                  ctx.strokeStyle = brushColor;
                  ctx.lineWidth = brushWidth;
                  ctx.lineCap = "round";
                  ctx.beginPath();
                  ctx.moveTo(prev[0] * 560, prev[1] * 320);
                  ctx.lineTo(pt[0] * 560, pt[1] * 320);
                  ctx.stroke();
                }
              }}
              onPointerUp={(e) => {
                e.currentTarget.releasePointerCapture?.(e.pointerId);
                const pts = drawingPointsRef.current;
                drawingPointsRef.current = null;
                if (pts && pts.length > 0) {
                  void postWhiteboardAction("stroke", {
                    color: brushColor,
                    width: brushWidth,
                    points: pts.slice(0, 220),
                  });
                }
              }}
              onPointerCancel={() => {
                drawingPointsRef.current = null;
              }}
              className="w-full touch-none select-none rounded-2xl border border-line bg-slate-950"
            />
          </div>
        </Modal>
      )}

      {/* Group 4/8-Player Bracket Tournaments Modal */}
      {tournamentsOpen && (
        <Modal
          open={tournamentsOpen}
          onClose={() => setTournamentsOpen(false)}
          label={t("Bracket Tournaments")}
          abovePlayer
          size="lg"
        >
          <div className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="inline-flex items-center gap-2 text-base font-extrabold text-ink">
                <TrophyCupIcon size={17} className="text-amber-400" />
                <span>{t("4/8-Player Bracket Tournaments")}</span>
              </h3>
              <button
                type="button"
                onClick={() => setTournamentsOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
                aria-label={t("Close")}>
                <CloseXIcon size={15} />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-inset/40 p-3">
              <input
                value={tourTitle}
                onChange={(e) => setTourTitle(e.target.value)}
                placeholder={t("Cup title (e.g. MatChat Chess Cup)")}
                className="mc-input min-w-44 flex-1"
              />
              <select
                value={tourGameKind}
                onChange={(e) => setTourGameKind(e.target.value)}
                className="mc-input text-xs"
              >
                <option value="chess">Chess</option>
                <option value="backgammon">Backgammon</option>
                <option value="eightball">8-Ball</option>
                <option value="connect4">Connect 4</option>
                <option value="tictactoe">Tic-Tac-Toe</option>
              </select>
              <select
                value={tourSize}
                onChange={(e) => setTourSize(Number(e.target.value) as 4 | 8)}
                className="mc-input text-xs"
              >
                <option value={4}>4 Players</option>
                <option value={8}>8 Players</option>
              </select>
              <button
                type="button"
                onClick={() => void createTournament()}
                className="rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-white"
              >
                + {t("Create Bracket")}
              </button>
            </div>

            <div className="max-h-80 space-y-3 overflow-y-auto">
              {(tournamentsQ.data?.tournaments ?? []).map((tr) => {
                const entrants = tr.participants ?? tr.entrants ?? [];
                const isOpen = tr.status === "open" || tr.status === "lobby";
                const champId = tr.winnerUserId ?? tr.winnerId ?? null;
                const joined = Boolean(
                  currentUserId && entrants.some((e) => e.userId === currentUserId)
                );
                return (
                  <div
                    key={tr.id}
                    className="space-y-2.5 rounded-2xl border border-line bg-panel p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-extrabold text-ink">
                          {tr.title}
                        </span>
                        <span className="ms-2 rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-bold uppercase text-accent">
                          {tr.gameKind} · {entrants.length}/{tr.size}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {isOpen && !joined && entrants.length < tr.size && (
                          <button
                            type="button"
                            onClick={() => void actTournament(tr.id, "join")}
                            className="rounded-lg bg-emerald-500 px-3 py-1 text-xs font-bold text-white"
                          >
                            {t("Join")}
                          </button>
                        )}
                        {isOpen &&
                          entrants.length >= 2 &&
                          (!tr.creatorId || tr.creatorId === currentUserId) && (
                            <button
                              type="button"
                              onClick={() => void actTournament(tr.id, "start")}
                              className="rounded-lg bg-accent px-3 py-1 text-xs font-bold text-white"
                            >
                              {t("Start Bracket")}
                            </button>
                          )}
                        {champId && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2.5 py-1 text-xs font-extrabold text-amber-300">
                            <CrownOwnerIcon size={13} />
                            <span>
                              {entrants.find((e) => e.userId === champId)?.name ||
                                t("Champion")}
                            </span>
                          </span>
                        )}
                      </div>
                    </div>

                    {tr.rounds.length > 0 && (
                      <div className="flex gap-3 overflow-x-auto pt-1">
                        {tr.rounds.map((rnd) => (
                          <div key={rnd.roundIndex} className="min-w-44 space-y-1.5">
                            <div className="text-[10px] font-bold uppercase text-fog">
                              {rnd.label}
                            </div>
                            {rnd.matches.map((m) => (
                              <div
                                key={m.id}
                                className="space-y-1 rounded-xl border border-line bg-inset/50 p-2 text-xs"
                              >
                                {[
                                  { id: m.p1?.userId ?? null, name: m.p1?.name || "TBD" },
                                  { id: m.p2?.userId ?? null, name: m.p2?.name || "BYE" },
                                ].map((slot, sIdx) => (
                                  <div
                                    key={sIdx}
                                    className="flex items-center justify-between gap-1"
                                  >
                                    <span
                                      className={
                                        m.winnerId && m.winnerId === slot.id
                                          ? "font-extrabold text-emerald-400"
                                          : "text-ink"
                                      }
                                    >
                                      {slot.name}
                                    </span>
                                    {!m.winnerId && slot.id && tr.status === "active" && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void actTournament(tr.id, "report_winner", {
                                            matchId: m.id,
                                            winnerId: slot.id!,
                                          })
                                        }
                                        className="rounded bg-panel px-1.5 py-0.5 text-[10px] font-bold text-accent hover:bg-hover"
                                      >
                                        {t("Win")}
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </Modal>
      )}

      {/* Multiplayer Party Arcade (Guess the Song, Word Duel, Sketch & Guess) */}
      {partyOpen && (
        <Modal
          open={partyOpen}
          onClose={() => setPartyOpen(false)}
          label={t("Multiplayer Party Arcade")}
          abovePlayer
          size="lg"
        >
          <div className="max-h-[86dvh] space-y-3.5 overflow-y-auto p-3.5 sm:space-y-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="inline-flex items-center gap-2 text-sm font-extrabold text-ink sm:text-base">
                  <ArcadePadIcon size={17} className="text-fuchsia-300" />
                  <span>{t("Multiplayer Party Arcade")}</span>
                </h3>
                <p className="text-[11px] text-fog sm:text-xs">
                  {t("Live multi-round party games right inside this chat")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPartyOpen(false)}
                aria-label={t("Close")}
                className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
              >
                <CloseXIcon size={15} />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => void startPartyGame("music_quiz")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/20 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/30"
              >
                <MusicNoteIcon size={13} />
                <span>{t("Guess the Song")}</span>
              </button>
              <button
                type="button"
                onClick={() => void startPartyGame("word_duel")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500/20 px-3 py-1.5 text-xs font-bold text-indigo-300 hover:bg-indigo-500/30"
              >
                <span className="font-mono text-[11px] font-black">AZ</span>
                <span>{t("Word Duel")}</span>
              </button>
              <button
                type="button"
                onClick={() => void startPartyGame("sketch_guess")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-fuchsia-500/20 px-3 py-1.5 text-xs font-bold text-fuchsia-300 hover:bg-fuchsia-500/30"
              >
                <PenComposeIcon size={13} />
                <span>{t("Sketch & Guess")}</span>
              </button>
            </div>

            {!activeParty ? (
              <p className="rounded-2xl border border-line bg-inset/40 p-6 text-center text-xs text-fog">
                {t("Pick a Party Arcade game above to open a live room for everyone in this chat!")}
              </p>
            ) : activeParty.status === "finished" ? (
              <div className="space-y-4 rounded-2xl border border-amber-500/30 bg-gradient-to-br from-amber-500/10 via-panel to-fuchsia-500/10 p-4 text-center sm:p-5">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/20 text-amber-300">
                  <TrophyCupIcon size={24} />
                </div>
                <div>
                  <div className="text-base font-extrabold text-ink">
                    {t("Final Arcade Standings")}
                  </div>
                  {activeParty.state.revealedAnswer && (
                    <p className="mt-0.5 text-xs text-mist">
                      {t("Final answer")}:{" "}
                      <span className="font-bold text-ink">
                        {activeParty.state.revealedAnswer}
                      </span>
                    </p>
                  )}
                </div>
                <div className="mx-auto max-w-sm space-y-1.5">
                  {Object.entries(activeParty.scores)
                    .sort(([, a], [, b]) => b.points - a.points)
                    .map(([uid, pl], rank) => (
                      <div
                        key={uid}
                        className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs font-bold ${
                          rank === 0
                            ? "border-amber-400/50 bg-amber-500/15 text-amber-200"
                            : "border-line bg-panel text-ink"
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          {rank === 0 && <CrownOwnerIcon size={13} className="text-amber-300" />}
                          <span>
                            #{rank + 1} {pl.name}
                          </span>
                        </span>
                        <span>{pl.points} pts</span>
                      </div>
                    ))}
                </div>
                <button
                  type="button"
                  onClick={() => void startPartyGame(activeParty.kind)}
                  className="rounded-xl bg-accent px-5 py-2 text-xs font-extrabold text-white shadow hover:brightness-110"
                >
                  {t("Play Again")}
                </button>
              </div>
            ) : (
              <div className="space-y-3 rounded-2xl border border-line bg-panel p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold uppercase text-accent">
                      {activeParty.kind.replace("_", " ")} · {t("Round")}{" "}
                      {activeParty.round}/{activeParty.totalRounds}
                    </span>
                    {currentUserId && !activeParty.scores[currentUserId] && (
                      <button
                        type="button"
                        onClick={() => void actParty(activeParty.id, "join")}
                        className="rounded-lg bg-emerald-500/20 px-2 py-0.5 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/30"
                      >
                        + {t("Join Room")}
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void actParty(activeParty.id, "next_round")}
                    className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 font-bold text-ink hover:bg-hover"
                  >
                    {activeParty.round >= activeParty.totalRounds
                      ? t("Finish Game")
                      : `${t("Next Round")} →`}
                  </button>
                </div>

                {/* Round Prompt & Mode-Specific Stage */}
                <div className="rounded-xl bg-inset/60 p-3 text-center">
                  <div className="text-sm font-extrabold text-ink">
                    {activeParty.state.drawerPrompt
                      ? `${t("Your word to draw")}: ${activeParty.state.drawerPrompt}`
                      : activeParty.state.revealedAnswer
                        ? `${t("Solved")}: ${activeParty.state.revealedAnswer}`
                        : activeParty.kind === "word_duel"
                          ? t("Guess the secret 5-letter word!")
                          : activeParty.kind === "music_quiz"
                            ? t("Play the clip & pick the matching track")
                            : `${t("Hint")}: ${activeParty.state.hintLength} ${t("letters")}`}
                  </div>

                  {/* Guess the Song Options + Audio Controls */}
                  {activeParty.state.options.length > 0 && (
                    <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {activeParty.state.options.map((opt) => {
                        const wrongList =
                          triedWrongOptions[`${activeParty.id}:${activeParty.round}`] ?? [];
                        const isWrong = wrongList.includes(opt);
                        const isRevealedCorrect =
                          activeParty.state.revealedAnswer === opt;
                        return (
                          <button
                            key={opt}
                            type="button"
                            disabled={isWrong || Boolean(activeParty.state.revealedAnswer)}
                            onClick={() =>
                              void actParty(activeParty.id, "guess", { guess: opt })
                            }
                            className={`truncate rounded-xl border px-3 py-2 text-start text-xs font-bold transition ${
                              isRevealedCorrect
                                ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                                : isWrong
                                  ? "border-rose-500/30 bg-rose-500/10 text-rose-300 line-through opacity-60"
                                  : "border-line bg-panel text-ink hover:border-accent/50 hover:bg-hover"
                            }`}
                          >
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {activeParty.kind === "music_quiz" && activeParty.state.audioUrl && (
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const startAt = Math.max(
                            0,
                            activeParty.state.chorusStartMs || 2_000
                          );
                          void import("@/lib/audio-dsp").then((m) =>
                            m.setMuffledQuizMode(false)
                          );
                          void import("@/lib/player").then((p) =>
                            p.play(
                              {
                                provider: "matchat",
                                trackId: activeParty.id,
                                title: "Mystery 5s Clip",
                                artist: "Guess the Song!",
                                sourceUrl: activeParty.state.audioUrl!,
                                clipStopAtMs: startAt + 5_500,
                              },
                              startAt,
                              "library"
                            )
                          );
                        }}
                        className="rounded-full bg-emerald-500 px-4 py-1.5 text-xs font-bold text-white hover:brightness-105"
                      >
                        ▶ {t("Play 5s Clip")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const startAt = Math.max(
                            0,
                            activeParty.state.chorusStartMs || 2_000
                          );
                          void import("@/lib/audio-dsp").then((m) =>
                            m.setMuffledQuizMode(true)
                          );
                          void import("@/lib/player").then((p) =>
                            p.play(
                              {
                                provider: "matchat",
                                trackId: `${activeParty.id}-muffled`,
                                title: "Muffled Mystery Clip",
                                artist: "Outside-the-Club Mode",
                                sourceUrl: activeParty.state.audioUrl!,
                                clipStopAtMs: startAt + 7_000,
                              },
                              startAt,
                              "library"
                            )
                          );
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full border border-fuchsia-400/50 bg-fuchsia-500/20 px-3.5 py-1.5 text-xs font-bold text-fuchsia-200 hover:bg-fuchsia-500/30"
                      >
                        <SlidersFxIcon size={13} />
                        <span>{t("Play Muffled Mode")}</span>
                      </button>
                    </div>
                  )}

                  {/* Word Duel 5-Tile Colored Grid */}
                  {activeParty.kind === "word_duel" && (
                    <div className="mt-3 space-y-1.5">
                      {activeParty.state.guesses.length === 0 ? (
                        <div className="flex justify-center gap-1.5 py-2">
                          {[0, 1, 2, 3, 4].map((idx) => (
                            <span
                              key={idx}
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-dashed border-line bg-panel/60 font-mono text-sm font-black text-mist"
                            >
                              {partyGuess.toUpperCase()[idx] ?? ""}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="max-h-44 space-y-1.5 overflow-y-auto py-1">
                          {activeParty.state.guesses.map((g, gIdx) => (
                            <div
                              key={gIdx}
                              className="flex items-center justify-center gap-1.5"
                            >
                              <span className="w-16 truncate text-end text-[10px] font-semibold text-mist">
                                {g.name}
                              </span>
                              <div className="flex gap-1">
                                {g.guess.split("").map((ch, cIdx) => {
                                  const fb = g.feedback?.[cIdx] ?? "absent";
                                  return (
                                    <span
                                      key={cIdx}
                                      className={`flex h-8 w-8 items-center justify-center rounded-md font-mono text-xs font-black text-white sm:h-9 sm:w-9 sm:text-sm ${
                                        fb === "correct"
                                          ? "bg-emerald-500"
                                          : fb === "present"
                                            ? "bg-amber-500"
                                            : "bg-slate-700"
                                      }`}
                                    >
                                      {ch}
                                    </span>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Sketch & Guess Interactive Canvas + Brush Toolbar */}
                {activeParty.kind === "sketch_guess" && (
                  <div className="space-y-2">
                    {activeParty.state.drawerId === currentUserId && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-inset/40 px-2.5 py-1.5">
                        <div className="flex items-center gap-1.5">
                          {BOARD_COLORS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() => setPartyBrushColor(c)}
                              className={`h-5 w-5 rounded-full border-2 ${
                                partyBrushColor === c
                                  ? "scale-110 border-white"
                                  : "border-transparent"
                              }`}
                              style={{ backgroundColor: c }}
                              aria-label={c}
                            />
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void actParty(activeParty.id, "clear_canvas")
                          }
                          className="rounded-lg bg-danger/20 px-2 py-0.5 text-[11px] font-bold text-danger hover:bg-danger/30"
                        >
                          {t("Clear")}
                        </button>
                      </div>
                    )}
                    <canvas
                      ref={partyCanvasRef}
                      width={460}
                      height={220}
                      onPointerDown={(e) => {
                        if (activeParty.state.drawerId !== currentUserId) return;
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                        const r = e.currentTarget.getBoundingClientRect();
                        partyPtsRef.current = [
                          [
                            (e.clientX - r.left) / r.width,
                            (e.clientY - r.top) / r.height,
                          ],
                        ];
                      }}
                      onPointerMove={(e) => {
                        if (!partyPtsRef.current) return;
                        const r = e.currentTarget.getBoundingClientRect();
                        const pt: [number, number] = [
                          Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
                          Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
                        ];
                        partyPtsRef.current.push(pt);
                        const ctx = e.currentTarget.getContext("2d");
                        const prev =
                          partyPtsRef.current[partyPtsRef.current.length - 2];
                        if (ctx && prev) {
                          ctx.strokeStyle = partyBrushColor;
                          ctx.lineWidth = 4;
                          ctx.lineCap = "round";
                          ctx.beginPath();
                          ctx.moveTo(prev[0] * 460, prev[1] * 220);
                          ctx.lineTo(pt[0] * 460, pt[1] * 220);
                          ctx.stroke();
                        }
                      }}
                      onPointerUp={(e) => {
                        e.currentTarget.releasePointerCapture?.(e.pointerId);
                        const pts = partyPtsRef.current;
                        partyPtsRef.current = null;
                        if (pts && pts.length > 0) {
                          void actParty(activeParty.id, "draw", {
                            stroke: {
                              color: partyBrushColor,
                              width: 4,
                              points: pts.slice(0, 180),
                            },
                          });
                        }
                      }}
                      onPointerCancel={() => {
                        partyPtsRef.current = null;
                      }}
                      className="w-full touch-none select-none rounded-xl border border-line bg-slate-950"
                    />
                    {activeParty.state.guesses.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {activeParty.state.guesses.slice(-6).map((g, i) => (
                          <span
                            key={i}
                            className="rounded-full bg-inset/60 px-2 py-0.5 text-mist"
                          >
                            <strong className="text-ink">{g.name}:</strong> {g.guess}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Guess Input Row */}
                {!(
                  activeParty.kind === "sketch_guess" &&
                  activeParty.state.drawerId === currentUserId &&
                  Object.keys(activeParty.scores).length > 1
                ) && (
                  <div className="flex gap-2">
                    <input
                      value={partyGuess}
                      maxLength={activeParty.kind === "word_duel" ? 5 : 60}
                      onChange={(e) => setPartyGuess(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && partyGuess.trim()) {
                          if (
                            activeParty.kind === "word_duel" &&
                            partyGuess.trim().length !== 5
                          ) {
                            toast.error(t("Enter a 5-letter word"));
                            return;
                          }
                          void actParty(activeParty.id, "guess", {
                            guess: partyGuess.trim(),
                          });
                          setPartyGuess("");
                        }
                      }}
                      placeholder={
                        activeParty.kind === "word_duel"
                          ? t("5-letter word (e.g. MUSIC)…")
                          : t("Type your guess and press Enter…")
                      }
                      className="mc-input flex-1 text-xs sm:text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!partyGuess.trim()) return;
                        if (
                          activeParty.kind === "word_duel" &&
                          partyGuess.trim().length !== 5
                        ) {
                          toast.error(t("Enter a 5-letter word"));
                          return;
                        }
                        void actParty(activeParty.id, "guess", {
                          guess: partyGuess.trim(),
                        });
                        setPartyGuess("");
                      }}
                      className="rounded-xl bg-accent px-3.5 text-xs font-bold text-white sm:px-4"
                    >
                      {t("Guess")}
                    </button>
                  </div>
                )}

                {/* Live Scoreboard */}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {Object.entries(activeParty.scores)
                    .sort(([, a], [, b]) => b.points - a.points)
                    .map(([uid, pl]) => (
                      <span
                        key={uid}
                        className="inline-flex items-center gap-1 rounded-full border border-line bg-inset/50 px-2.5 py-1 text-xs font-bold text-ink"
                      >
                        {activeParty.state.solvedBy.includes(uid) ? (
                          <CheckMarkIcon size={12} className="text-emerald-400" />
                        ) : null}
                        <span>
                          {pl.name}: {pl.points} pts
                        </span>
                      </span>
                    ))}
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
