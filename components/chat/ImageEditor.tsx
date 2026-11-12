"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * Non-destructive photo editor for a staged image.
 *
 * Everything happens on an offscreen copy: the original File is never touched
 * until the user presses Save, which exports the working canvas as a new JPEG.
 * Cancel simply unmounts and the staged file (and any caption/timer choices
 * made around it) stay exactly as they were.
 *
 * Tools: freehand brush (color + width), text, emoji/stickers, crop, rotate,
 * and clear. Every committed operation pushes a snapshot first, so undo/redo
 * walk the full edit history (Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z or Ctrl+Y).
 */

const COLORS = [
  "#FFFFFF", "#FF4F4F", "#FFB020", "#FFEB3B", "#7BD13B",
  "#3DD0C4", "#4FA8FF", "#7C6CFF", "#EC6FFF", "#8A8A8E",
] as const;

const EMOJI = [
  "😀", "😍", "😂", "😎", "🥳", "😢", "😡", "😱",
  "👍", "👎", "👏", "🙏", "💪", "❤️", "🔥", "✨",
  "🎉", "⭐", "🌹", "☀️", "🌙", "⚡", "💯", "✅",
] as const;

const MAX_EDGE = 1600;
const MAX_UNDO = 15;

type Tool = "brush" | "text" | "emoji" | "crop";

type CropRect = { x0: number; y0: number; x1: number; y1: number };

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't read that image"));
    img.src = url;
  });
}

export function ImageEditor({
  file,
  onCancel,
  onSave,
}: {
  file: File;
  onCancel: () => void;
  onSave: (blob: Blob) => void;
}) {
  const translateStaticLabel = usePersianText();
  const displayRef = useRef<HTMLCanvasElement>(null);
  /** Working copy at backing resolution; commit ops mutate this canvas. */
  const workRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const scaleRef = useRef(1);

  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("brush");
  const [color, setColor] = useState<string>(COLORS[4]);
  const [strokeW, setStrokeW] = useState(6);
  const [fontSize, setFontSize] = useState(48);
  const [dirty, setDirty] = useState(false);
  /** Display pixels per backing pixel; mirrors scaleRef for render use. */
  const [displayScale, setDisplayScale] = useState(1);
  /** Display canvas size in device px, mirrored for the crop overlay. */
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number } | null>(null);
  /** Undo/redo availability, mirrored from the stacks for the toolbar. */
  const [canUndoState, setCanUndo] = useState(false);
  const [canRedoState, setCanRedo] = useState(false);

  // History: image-data snapshots, captured right BEFORE an operation commits.
  // ImageData remembers its own width/height, so undoing across a resize
  // (crop/rotate) can restore the previous canvas dimensions exactly.
  const undoStack = useRef<ImageData[]>([]);
  const redoStack = useRef<ImageData[]>([]);
  const [, force] = useState(0);

  /** Capture the whole current backing canvas. */
  const captureImageData = useCallback(() => {
    const work = workRef.current;
    const ctx = ctxRef.current;
    if (!work || !ctx) return null;
    return ctx.getImageData(0, 0, work.width, work.height);
  }, []);

  /** Replace the backing canvas content + dimensions with a snapshot. */
  const applyImageData = useCallback((data: ImageData) => {
    const work = workRef.current;
    if (!work) return;
    work.width = data.width;
    work.height = data.height;
    const fresh = work.getContext("2d");
    ctxRef.current = fresh;
    if (fresh) fresh.putImageData(data, 0, 0);
  }, []);

  /** Mirror stack sizes into reactive booleans (call after any mutation). */
  const refreshHistoryState = () => {
    setCanUndo(undoStack.current.length > 0);
    setCanRedo(redoStack.current.length > 0);
  };

  const redraw = useCallback(() => {
    const work = workRef.current;
    const display = displayRef.current;
    if (!work || !display) return;
    const dctx = display.getContext("2d");
    if (!dctx) return;
    // Fit the backing canvas inside the viewport while keeping aspect.
    const maxW = Math.min(window.innerWidth - 24, 920);
    const maxH = window.innerHeight - 210;
    const scale = Math.min(1, maxW / work.width, maxH / work.height);
    const cssW = Math.max(1, Math.round(work.width * scale));
    const cssH = Math.max(1, Math.round(work.height * scale));
    scaleRef.current = scale;
    setDisplayScale(scale);
    setCanvasSize({ w: cssW, h: cssH });
    // Draw at devicePixelRatio so the preview is crisp on phones/tablets
    // (2–3× screens); the element is styled back to the CSS size.
    const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
    display.width = Math.max(1, Math.round(cssW * dpr));
    display.height = Math.max(1, Math.round(cssH * dpr));
    display.style.width = `${cssW}px`;
    display.style.height = `${cssH}px`;
    dctx.imageSmoothingEnabled = true;
    dctx.imageSmoothingQuality = "high";
    dctx.drawImage(work, 0, 0, display.width, display.height);
  }, []);

  const snapshot = useCallback(() => {
    const data = captureImageData();
    if (!data) return;
    undoStack.current.push(data);
    if (undoStack.current.length > MAX_UNDO) undoStack.current.shift();
    redoStack.current = [];
    refreshHistoryState();
    force((n) => n + 1);
  }, [captureImageData]);

  // Load the original into the working canvas (scaled down for mobile memory).
  useEffect(() => {
    let disposed = false;
    (async () => {
      try {
        const img = await loadImage(file);
        if (disposed) return;
        const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const work = document.createElement("canvas");
        work.width = w;
        work.height = h;
        const ctx = work.getContext("2d");
        if (!ctx) throw new Error("Canvas is not available");
        ctx.drawImage(img, 0, 0, w, h);
        workRef.current = work;
        ctxRef.current = ctx;
        if (!disposed) {
          setReady(true);
          setLoadError(null);
        }
      } catch (err) {
        if (!disposed) setLoadError((err as Error)?.message ?? "Couldn't load the image");
      }
    })();
    const url = URL.createObjectURL(file);
    return () => {
      disposed = true;
      URL.revokeObjectURL(url);
    };
  }, [file]);

  useEffect(() => {
    if (ready) redraw();
  }, [ready, redraw, tool]);

  // Re-fit after window/device-orientation resizes so the canvas never
  // overflows the modal on tablets/phones.
  useEffect(() => {
    if (!ready) return;
    const onResize = () => redraw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [ready, redraw]);

  const undo = useCallback(() => {
    const prev = undoStack.current.pop();
    if (!prev) return;
    const current = captureImageData();
    if (current) redoStack.current.push(current);
    applyImageData(prev);
    setDirty(true);
    refreshHistoryState();
    force((n) => n + 1);
    redraw();
  }, [redraw, captureImageData, applyImageData]);

  const redo = useCallback(() => {
    const next = redoStack.current.pop();
    if (!next) return;
    const current = captureImageData();
    if (current) undoStack.current.push(current);
    applyImageData(next);
    setDirty(true);
    refreshHistoryState();
    force((n) => n + 1);
    redraw();
  }, [redraw, captureImageData, applyImageData]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  /** Map a pointer position on the display canvas to backing coordinates. */
  const toBacking = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const display = displayRef.current;
    const work = workRef.current;
    if (!display || !work) return null;
    const rect = display.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const fx = (e.clientX - rect.left) / rect.width;
    const fy = (e.clientY - rect.top) / rect.height;
    return {
      x: Math.min(work.width, Math.max(0, fx * work.width)),
      y: Math.min(work.height, Math.max(0, fy * work.height)),
    };
  }, []);

  const drawing = useRef(false);
  const drawStart = useRef<{ x: number; y: number } | null>(null);

  // ── Brush ──────────────────────────────────────────────────────────────────
  // Each stroke is committed to the backing canvas, and drawn in parallel onto
  // the DISPLAY canvas so the user sees the line grow under their finger/pen
  // instead of only after release.
  const brushCtxs = () => {
    const work = workRef.current;
    const display = displayRef.current;
    if (!work || !display) return null;
    const wctx = ctxRef.current;
    const dctx = display.getContext("2d");
    if (!wctx || !dctx) return null;
    const k = display.width / work.width;
    dctx.save();
    dctx.setTransform(k, 0, 0, k, 0, 0);
    const setup = (ctx: CanvasRenderingContext2D, lineWidth: number) => {
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = lineWidth;
    };
    setup(wctx, strokeW);
    setup(dctx, strokeW * k);
    return { wctx, dctx };
  };
  const startBrush = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (tool !== "brush" || !ctxRef.current) return;
    const p = toBacking(e);
    if (!p) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    drawStart.current = p;
    snapshot();
    const pair = brushCtxs();
    if (!pair) return;
    const begin = (ctx: CanvasRenderingContext2D) => {
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + 0.01, p.y + 0.01);
      ctx.stroke();
    };
    begin(pair.wctx);
    begin(pair.dctx);
    pair.dctx.restore();
  };
  const moveBrush = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !ctxRef.current) return;
    const p = toBacking(e);
    if (!p) return;
    const pair = brushCtxs();
    if (!pair) return;
    const step = (ctx: CanvasRenderingContext2D) => {
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    };
    step(pair.wctx);
    step(pair.dctx);
    pair.dctx.restore();
  };
  const endBrush = () => {
    if (!drawing.current) return;
    drawing.current = false;
    drawStart.current = null;
    setDirty(true);
    redraw();
  };

  // ── Text ───────────────────────────────────────────────────────────────────
  const [textDraft, setTextDraft] = useState("");
  const [textPos, setTextPos] = useState<{ x: number; y: number } | null>(null);
  const textInputRef = useRef<HTMLInputElement>(null);
  const placeText = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (tool !== "text") return;
    const p = toBacking(e);
    if (!p) return;
    setTextPos(p);
    setTextDraft("");
    setTimeout(() => textInputRef.current?.focus(), 0);
  };
  const commitText = () => {
    if (!textPos || !ctxRef.current || !textDraft.trim()) {
      setTextPos(null);
      return;
    }
    snapshot();
    const ctx = ctxRef.current;
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.strokeStyle = "rgba(0,0,0,0.55)";
    ctx.lineWidth = Math.max(3, fontSize / 8);
    const lines = textDraft.split("\n");
    lines.forEach((line, i) => {
      ctx.strokeText(line, textPos.x, textPos.y + i * fontSize * 1.15);
    });
    ctx.fillStyle = color;
    lines.forEach((line, i) => {
      ctx.fillText(line, textPos.x, textPos.y + i * fontSize * 1.15);
    });
    setTextPos(null);
    setTextDraft("");
    setDirty(true);
    redraw();
  };

  // ── Emoji / sticker ────────────────────────────────────────────────────────
  const [emojiPick, setEmojiPick] = useState<string | null>(null);
  const placeEmoji = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (tool !== "emoji" || !emojiPick || !ctxRef.current) return;
    const p = toBacking(e);
    if (!p) return;
    snapshot();
    const ctx = ctxRef.current;
    ctx.font = `${fontSize * 1.4}px system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillText(emojiPick, p.x, p.y);
    ctx.textAlign = "start";
    setDirty(true);
    redraw();
  };

  // ── Crop ───────────────────────────────────────────────────────────────────
  const [cropping, setCropping] = useState(false);
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const cropStart = useRef<{ x: number; y: number } | null>(null);

  const beginCrop = () => {
    if (cropping) return;
    snapshot(); // restoring crop = undo back to pre-crop
    setCropping(true);
    setCropRect(null);
  };
  const cropPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!cropping) return;
    const p = toBacking(e);
    if (!p) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    cropStart.current = p;
    setCropRect({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  };
  const cropPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!cropping || !cropStart.current) return;
    const p = toBacking(e);
    if (!p) return;
    setCropRect((r) => ({ x0: r?.x0 ?? p.x, y0: r?.y0 ?? p.y, x1: p.x, y1: p.y }));
  };
  const cropPointerUp = () => {
    cropStart.current = null;
  };
  const applyCrop = () => {
    const work = workRef.current;
    const ctx = ctxRef.current;
    if (!work || !ctx || !cropRect) return;
    const x0 = Math.max(0, Math.min(cropRect.x0, cropRect.x1));
    const y0 = Math.max(0, Math.min(cropRect.y0, cropRect.y1));
    const x1 = Math.min(work.width, Math.max(cropRect.x0, cropRect.x1));
    const y1 = Math.min(work.height, Math.max(cropRect.y0, cropRect.y1));
    if (x1 - x0 < 4 || y1 - y0 < 4) {
      setCropping(false);
      setCropRect(null);
      return;
    }
    const w = Math.round(x1 - x0);
    const h = Math.round(y1 - y0);
    const next = document.createElement("canvas");
    next.width = w;
    next.height = h;
    const nctx = next.getContext("2d");
    if (!nctx) return;
    nctx.drawImage(work, Math.round(x0), Math.round(y0), w, h, 0, 0, w, h);
    work.width = w;
    work.height = h;
    // Resetting width/height clears the context state; re-grab and repaint.
    const fresh = work.getContext("2d");
    if (!fresh) return;
    fresh.drawImage(next, 0, 0);
    ctxRef.current = fresh;
    setCropping(false);
    setCropRect(null);
    setDirty(true);
    redraw();
  };
  const cancelCrop = () => {
    // Undo the snapshot taken at beginCrop (restores pre-crop state).
    setCropping(false);
    setCropRect(null);
    undo();
  };

  const rotate = () => {
    const work = workRef.current;
    const ctx = ctxRef.current;
    if (!work || !ctx) return;
    snapshot();
    const w = work.height;
    const h = work.width;
    const next = document.createElement("canvas");
    next.width = w;
    next.height = h;
    const nctx = next.getContext("2d");
    if (!nctx) return;
    nctx.translate(w, 0);
    nctx.rotate(Math.PI / 2);
    nctx.drawImage(work, 0, 0);
    work.width = w;
    work.height = h;
    const fresh = work.getContext("2d");
    if (!fresh) return;
    fresh.drawImage(next, 0, 0);
    ctxRef.current = fresh;
    setDirty(true);
    redraw();
  };

  const clearImage = () => {
    const work = workRef.current;
    const ctx = ctxRef.current;
    if (!work || !ctx) return;
    snapshot();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, work.width, work.height);
    ctx.restore();
    setDirty(true);
    redraw();
  };

  const save = () => {
    const work = workRef.current;
    if (!work) return;
    work.toBlob(
      (blob) => {
        if (blob) onSave(blob);
      },
      "image/jpeg",
      0.92
    );
  };

  const canvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (cropping) cropPointerDown(e);
    else if (tool === "text") placeText(e);
    else if (tool === "emoji") placeEmoji(e);
    else startBrush(e);
  };

  const cropDisplay = useMemo(() => {
    if (!cropping || !cropRect) return null;
    const s = displayScale;
    return {
      x0: cropRect.x0 * s,
      y0: cropRect.y0 * s,
      x1: cropRect.x1 * s,
      y1: cropRect.y1 * s,
    };
  }, [cropping, cropRect, displayScale]);

  return (
    <div className="fixed inset-0 z-[90] flex flex-col bg-black/96 text-white backdrop-blur-sm">
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-full px-3 py-1.5 text-sm font-semibold text-white/85 transition-colors hover:bg-white/10"
        >
          <PersianText text={"Cancel"} />
        </button>
        <span className="flex-1 truncate text-center text-sm font-semibold text-white/90">
          <PersianText text={"Edit photo"} />
        </span>
        <button
          type="button"
          onClick={save}
          disabled={!ready || !!loadError}
          className="rounded-full bg-accent px-4 py-1.5 text-sm font-bold text-white transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
        >
          <PersianText text={"Save"} />
        </button>
      </div>

      {/* Canvas */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-2">
        {loadError ? (
          <p className="max-w-sm text-center text-sm text-danger">{loadError}</p>
        ) : !ready ? (
          <span className="text-sm text-white/60"><PersianText text={"Loading image…"} /></span>
        ) : (
          <div
            className="relative"
            style={{ width: canvasSize?.w ?? undefined, height: canvasSize?.h ?? undefined }}
          >
            <canvas
              ref={displayRef}
              onPointerDown={canvasPointerDown}
              onPointerMove={(e) => {
                if (cropping) cropPointerMove(e);
                else moveBrush(e);
              }}
              onPointerUp={() => {
                if (cropping) cropPointerUp();
                else endBrush();
              }}
              onPointerCancel={endBrush}
              className="block max-h-full max-w-full touch-none rounded-lg shadow-2xl"
              style={{ cursor: tool === "brush" ? "crosshair" : tool === "crop" ? "crosshair" : "default" }}
            />
            {cropping && cropDisplay && (
              <>
                <div className="pointer-events-none absolute inset-0 bg-black/40" />
                <div
                  className="pointer-events-none absolute rounded-sm border-2 border-white"
                  style={{
                    left: cropDisplay.x0,
                    top: cropDisplay.y0,
                    width: Math.max(0, cropDisplay.x1 - cropDisplay.x0),
                    height: Math.max(0, cropDisplay.y1 - cropDisplay.y0),
                  }}
                />
              </>
            )}
          </div>
        )}
        {ready && cropping && (
          <div className="absolute bottom-2 flex gap-2">
            <button
              type="button"
              onClick={cancelCrop}
              className="rounded-full bg-white/15 px-4 py-1.5 text-sm font-semibold backdrop-blur transition-colors hover:bg-white/25"
            >
              <PersianText text={"Cancel"} />
            </button>
            <button
              type="button"
              onClick={applyCrop}
              disabled={!cropRect}
              className="rounded-full bg-accent px-4 py-1.5 text-sm font-bold transition-colors disabled:opacity-40"
            >
              <PersianText text={"Apply crop"} />
            </button>
          </div>
        )}

        {/* Inline text composer */}
        {ready && tool === "text" && textPos && (
          <div className="absolute bottom-3 flex w-[min(92vw,540px)] items-center gap-2 rounded-2xl border border-line bg-panel p-2 shadow-2xl">
            <input
              ref={textInputRef}
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  commitText();
                }
                if (e.key === "Escape") {
                  setTextPos(null);
                  setTextDraft("");
                }
              }}
              placeholder={translateStaticLabel("Type text…")}
              maxLength={200}
              className="min-w-0 flex-1 rounded-xl bg-panel-2 px-3 py-2 text-sm text-ink placeholder:text-fog focus:outline-none focus:ring-2 focus:ring-accent/60"
            />
            <button
              type="button"
              onClick={commitText}
              disabled={!textDraft.trim()}
              className="rounded-full bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-40"
            >
              <PersianText text={"Add"} />
            </button>
          </div>
        )}

        {/* Emoji picker strip */}
        {ready && tool === "emoji" && (
          <div className="absolute bottom-3 flex max-w-[94vw] flex-wrap items-center justify-center gap-1 rounded-2xl border border-line bg-panel/95 p-2 shadow-2xl backdrop-blur">
            {EMOJI.map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => setEmojiPick(em)}
                aria-label={`Sticker ${em}`}
                className={`flex h-9 w-9 items-center justify-center rounded-lg text-xl transition-colors ${
                  emojiPick === em ? "bg-accent/25" : "hover:bg-white/10"
                }`}
              >
                {em}
              </button>
            ))}
            <span className="ms-1 text-[11px] text-white/50"><PersianText text={"Tap the photo to place it"} /></span>
          </div>
        )}
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-1 border-t border-white/10 px-2 py-2">
        <ToolButton active={tool === "brush"} disabled={cropping} onClick={() => setTool("brush")} label="Draw">
          <PenIcon />
        </ToolButton>
        <ToolButton active={tool === "text"} disabled={cropping} onClick={() => setTool("text")} label="Text">
          <TextIcon />
        </ToolButton>
        <ToolButton active={tool === "emoji"} disabled={cropping} onClick={() => setTool("emoji")} label="Emoji">
          <SmileIcon />
        </ToolButton>
        <ToolButton active={tool === "crop"} onClick={() => (cropping ? cancelCrop() : beginCrop())} label="Crop">
          <CropIcon />
        </ToolButton>
        <ToolButton onClick={rotate} disabled={cropping} label="Rotate">
          <RotateIcon />
        </ToolButton>
        <ToolButton onClick={clearImage} disabled={cropping} label="Clear">
          <TrashIcon />
        </ToolButton>

        <span className="mx-1 h-6 w-px bg-white/15" aria-hidden="true" />

        {/* Undo/redo */}
        <ToolButton onClick={undo} disabled={!canUndoState || cropping} label="Undo (Ctrl+Z)">
          <UndoIcon />
        </ToolButton>
        <ToolButton onClick={redo} disabled={!canRedoState || cropping} label="Redo (Ctrl+Shift+Z)">
          <RedoIcon />
        </ToolButton>

        {/* Color + size */}
        {!cropping && (tool === "brush" || tool === "text") ? (
          <div className="ms-1 flex items-center gap-1 overflow-x-auto">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                aria-label={`Color ${c}`}
                className={`h-6 w-6 shrink-0 rounded-full ring-2 transition-transform hover:scale-110 ${
                  color === c ? "ring-accent" : "ring-white/20"
                }`}
                style={{ background: c }}
              />
            ))}
          </div>
        ) : null}

        <div className="ms-auto flex items-center gap-2">
          {!cropping && tool === "brush" && (
            <label className="flex items-center gap-1.5 text-[11px] text-white/60">
              <PersianText text={"Size"} />
              <input
                type="range"
                min={1}
                max={40}
                value={strokeW}
                onChange={(e) => setStrokeW(Number(e.target.value))}
                className="w-24 accent-[var(--mc-accent,#5b8cff)]"
              />
            </label>
          )}
          {!cropping && (tool === "text" || tool === "emoji") && (
            <label className="flex items-center gap-1.5 text-[11px] text-white/60">
              <PersianText text={"Size"} />
              <input
                type="range"
                min={14}
                max={160}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-24 accent-[var(--mc-accent,#5b8cff)]"
              />
            </label>
          )}
          {dirty && <span className="text-[11px] text-white/40"><PersianText text={"Edited — Save to keep"} /></span>}
        </div>
      </div>
    </div>
  );
}

function ToolButton({
  active,
  disabled,
  onClick,
  label,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors disabled:opacity-30 ${
        active ? "bg-accent text-white" : "text-white/75 hover:bg-white/10 hover:text-white"
      }`}
    >
      {children}
    </button>
  );
}

function svgProps(extra?: React.SVGProps<SVGSVGElement>) {
  return {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    ...extra,
  };
}

function PenIcon() {
  return (
    <svg {...svgProps()}>
      <path d="M12 19l7-7 3 3-7 7-3-3z" />
      <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
      <path d="M2 2l7.586 7.586" />
      <circle cx="11" cy="11" r="2" />
    </svg>
  );
}
function TextIcon() {
  return (
    <svg {...svgProps()}>
      <path d="M17 6.1H3" />
      <path d="M21 12.1H3" />
      <path d="M15.1 18H3" />
    </svg>
  );
}
function SmileIcon() {
  return (
    <svg {...svgProps()}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <line x1="9" y1="9" x2="9.01" y2="9" />
      <line x1="15" y1="9" x2="15.01" y2="9" />
    </svg>
  );
}
function CropIcon() {
  return (
    <svg {...svgProps()}>
      <path d="M6 2v14a2 2 0 0 0 2 2h14" />
      <path d="M18 22V8a2 2 0 0 0-2-2H2" />
    </svg>
  );
}
function RotateIcon() {
  return (
    <svg {...svgProps()}>
      <path d="M21 12a9 9 0 1 1-3-6.7" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}
function TrashIcon() {
  return (
    <svg {...svgProps()}>
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
  );
}
function UndoIcon() {
  return (
    <svg {...svgProps()}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}
function RedoIcon() {
  return (
    <svg {...svgProps()}>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
    </svg>
  );
}
