"use client";
import { Trans, useT } from "@/lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { getPlaybackPositionMs, seek, type MusicTrack } from "@/lib/player";
import { parseLrc, type LyricsResult } from "@/lib/music/lyrics";
import { loadLyrics } from "@/lib/music/lyrics-client";
import { LyricQuoteModal } from "./LyricQuoteModal";
import { CheckMarkIcon, GlobeTranslateIcon, PinNeedleIcon } from "@/components/ui/AppIcons";

// Instant Persian / Arabic -> Latin phonetic Romanizer ("Finglish") for #7!
const FA_ROMAN_MAP: Record<string, string> = {
  آ: "aa",
  ا: "a",
  ب: "b",
  پ: "p",
  ت: "t",
  ث: "s",
  ج: "j",
  چ: "ch",
  ح: "h",
  خ: "kh",
  د: "d",
  ذ: "z",
  ر: "r",
  ز: "z",
  ژ: "zh",
  س: "s",
  ش: "sh",
  ص: "s",
  ض: "z",
  ط: "t",
  ظ: "z",
  ع: "'",
  غ: "gh",
  ف: "f",
  ق: "gh",
  ک: "k",
  ك: "k",
  گ: "g",
  ل: "l",
  م: "m",
  ن: "n",
  و: "o",
  ه: "h",
  ی: "i",
  ي: "i",
  ئ: "y",
  ء: "",
  "‌": " ",
};

const COMMON_FA_GLOSSES: Record<string, string> = {
  عشق: "love",
  دل: "heart",
  شب: "night",
  باران: "rain",
  تو: "you",
  من: "I / me",
  جان: "soul",
  آسمان: "sky",
  ستاره: "star",
  خاطره: "memory",
  صدا: "voice",
  رویا: "dream",
};

function hasNonLatinScript(s: string): boolean {
  return /[\u0600-\u06FF\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(s);
}

function romanizeLine(line: string): { roman: string; gloss: string | null } {
  if (!/[\u0600-\u06FF]/.test(line)) {
    return { roman: line, gloss: null };
  }
  let out = "";
  for (const ch of line) {
    out += ch in FA_ROMAN_MAP ? FA_ROMAN_MAP[ch] : ch;
  }
  const matchedGlosses: string[] = [];
  for (const [word, eng] of Object.entries(COMMON_FA_GLOSSES)) {
    if (line.includes(word)) matchedGlosses.push(`${word} = ${eng}`);
  }
  return {
    roman: out.replace(/\s+/g, " ").trim(),
    gloss: matchedGlosses.length > 0 ? matchedGlosses.slice(0, 3).join(" · ") : null,
  };
}

function formatLrcTimestamp(ms: number): string {
  const totalSec = Math.max(0, ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(2).padStart(5, "0");
  return `[${String(mins).padStart(2, "0")}:${secs}]`;
}

export function Lyrics({
  track,
  playing,
  positionMs,
}: {
  track: MusicTrack;
  playing: boolean;
  positionMs: number;
}) {
  const t = useT();
  const [loaded, setLoaded] = useState<{
    key: string;
    value: LyricsResult | null;
    error: boolean;
  } | null>(null);
  const [customSynced, setCustomSynced] = useState<{
    key: string;
    lrc: string;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const [showRomanized, setShowRomanized] = useState(false);

  // #8 Tap-to-Sync spacebar `.lrc` recorder state
  const [syncMode, setSyncMode] = useState(false);
  const [rawDraftText, setRawDraftText] = useState("");
  const [syncLines, setSyncLines] = useState<string[]>([]);
  const [stampedMs, setStampedMs] = useState<number[]>([]);
  const [savingSync, setSavingSync] = useState(false);

  const [quoteData, setQuoteData] = useState<{
    lines: string[];
    timestampMs?: number;
  } | null>(null);

  const list = useRef<HTMLDivElement>(null);
  const manualUntil = useRef(0);
  const lastLine = useRef(-1);
  const key = JSON.stringify([
    track.provider,
    track.trackId,
    track.title,
    track.artist,
    track.album,
    track.durationMs,
    retry,
  ]);
  const result = loaded?.key === key ? loaded.value : null;
  const error = loaded?.key === key && loaded.error;
  const customSyncedLrc = customSynced?.key === key ? customSynced.lrc : null;

  const effectiveSyncedLrc = customSyncedLrc || result?.syncedLyrics || null;
  const lines = useMemo(
    () => (effectiveSyncedLrc ? parseLrc(effectiveSyncedLrc) : []),
    [effectiveSyncedLrc]
  );

  const hasNonLatin = useMemo(() => {
    const sample = effectiveSyncedLrc || result?.plainLyrics || "";
    return hasNonLatinScript(sample);
  }, [effectiveSyncedLrc, result?.plainLyrics]);

  const pausedPosition = playing ? 0 : positionMs;

  // Load community/catalog synced lyrics if available, plus LRCLIB fallback
  useEffect(() => {
    let cancelled = false;
    if (track.provider === "matchat") {
      void fetch(`/api/music/lyrics-sync?trackId=${encodeURIComponent(track.trackId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { syncedLyrics?: string | null } | null) => {
          if (!cancelled && d?.syncedLyrics) {
            setCustomSynced({ key, lrc: d.syncedLyrics });
          }
        })
        .catch(() => {});
    }
    void loadLyrics(track)
      .then((value) => {
        if (!cancelled) setLoaded({ key, value, error: false });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, value: null, error: true });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Spacebar listener during Tap-to-Sync (#8)
  useEffect(() => {
    if (!syncMode || syncLines.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLInputElement
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        e.stopPropagation();
        setStampedMs((prev) => {
          if (prev.length >= syncLines.length) return prev;
          return [...prev, Math.round(getPlaybackPositionMs())];
        });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [syncMode, syncLines.length]);

  useEffect(() => {
    const root = list.current;
    if (!root || !lines.length || syncMode) return;
    const lineEls = [...root.querySelectorAll<HTMLElement>("[data-lyric-line]")];
    const wordEls = lineEls.map((el) => [
      ...el.querySelectorAll<HTMLElement>("[data-lyric-word]"),
    ]);
    let frame = 0;
    let paintedLine = -2;
    lastLine.current = -1;
    const paint = () => {
      const now = getPlaybackPositionMs();
      let active = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startMs > now) break;
        active = i;
      }
      if (active !== paintedLine) {
        lineEls.forEach((el, i) => {
          el.dataset.active = i === active ? "true" : "false";
          el.dataset.distance = String(Math.min(3, Math.abs(i - active)));
          if (i !== active)
            wordEls[i]?.forEach((span) => {
              span.style.setProperty("--lyric-fill", i < active ? "100%" : "0%");
              span.dataset.singing = "false";
            });
        });
        paintedLine = active;
      }
      if (active >= 0)
        lines[active].words.forEach((word, j) => {
          const progress = Math.max(
            0,
            Math.min(1, (now - word.startMs) / Math.max(1, word.endMs - word.startMs))
          );
          const span = wordEls[active]?.[j];
          if (span) {
            span.style.setProperty("--lyric-fill", `${progress * 100}%`);
            span.dataset.singing = progress > 0 && progress < 1 ? "true" : "false";
          }
        });
      if (
        active !== lastLine.current &&
        active >= 0 &&
        Date.now() >= manualUntil.current
      ) {
        lastLine.current = active;
        const el = lineEls[active];
        if (el) {
          root.scrollTo({
            top: el.offsetTop - root.clientHeight / 2 + el.clientHeight / 2,
            behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
              ? "auto"
              : "smooth",
          });
        }
      }
      if (playing) frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [lines, playing, pausedPosition, syncMode]);

  const pinLyricToProfile = async (lineText: string, timestampMs: number) => {
    try {
      const meRes = await fetch("/api/me");
      if (!meRes.ok) return;
      const me = (await meRes.json()) as { profileStyle?: Record<string, unknown> };
      const nextStyle = {
        ...(me.profileStyle ?? {}),
        lyricQuote: {
          line: lineText.slice(0, 180),
          trackId: track.trackId,
          provider: track.provider,
          title: track.title,
          artist: track.artist,
          artworkUrl: track.artworkUrl ?? null,
          audioUrl: track.sourceUrl ?? track.previewUrl ?? null,
          timestampMs,
        },
      };
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileStyle: nextStyle }),
      });
      if (res.ok) toast.success("Pinned synced lyric quote to your Profile!");
    } catch {
      toast.error("Couldn't pin lyric quote");
    }
  };

  const startTapToSync = () => {
    const seed =
      result?.plainLyrics ||
      lines.map((l) => l.text).join("\n") ||
      "Paste or type song lyrics here\nOne line per row\nThen tap Stamp as each line plays!";
    setRawDraftText(seed);
    setSyncLines([]);
    setStampedMs([]);
    setSyncMode(true);
  };

  const beginStamping = () => {
    const cleaned = rawDraftText
      .split(/\r?\n/)
      .map((s) => s.replace(/^\[\d+:\d+(?:\.\d+)?\]\s*/, "").trim())
      .filter(Boolean);
    if (cleaned.length === 0) return;
    setSyncLines(cleaned);
    setStampedMs([]);
  };

  const saveSyncedLrc = async () => {
    const lrc = syncLines
      .map((txt, idx) => `${formatLrcTimestamp(stampedMs[idx] ?? idx * 3500)} ${txt}`)
      .join("\n");
    setCustomSynced({ key, lrc });
    setSyncMode(false);
    if (track.provider === "matchat") {
      setSavingSync(true);
      try {
        const res = await fetch("/api/music/lyrics-sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ trackId: track.trackId, syncedLyrics: lrc }),
        });
        if (res.ok) toast.success("Saved synced .LRC lyrics to catalog!");
      } finally {
        setSavingSync(false);
      }
    } else {
      toast.success("Applied synced .LRC lyrics for this session!");
    }
  };

  return (
    <section className="mt-5 w-full" aria-label={t("Lyrics")} data-lyrics="">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-ink">{t("Lyrics")}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {hasNonLatin && (
            <button
              type="button"
              onClick={() => setShowRomanized((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold transition ${
                showRomanized
                  ? "border-sky-400 bg-sky-500/20 text-sky-200"
                  : "border-line bg-inset/50 text-mist hover:text-ink"
              }`}
            >
              <GlobeTranslateIcon size={12} />
              <span>{showRomanized ? "Romanized ON" : "Romanize / Translate"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => (syncMode ? setSyncMode(false) : startTapToSync())}
            className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold transition ${
              syncMode
                ? "border-amber-400 bg-amber-500/20 text-amber-200"
                : "border-line bg-inset/50 text-mist hover:text-ink"
            }`}
          >
            ⏱ {syncMode ? "Exit Tap-Sync" : "Tap-to-Sync"}
          </button>
          {(lines.length > 0 || result?.plainLyrics) && (
            <button
              type="button"
              onClick={() => {
                if (lines.length > 0) {
                  const now = getPlaybackPositionMs();
                  let idx = 0;
                  for (let i = 0; i < lines.length; i++) {
                    if (lines[i]!.startMs <= now) idx = i;
                  }
                  const picked = lines
                    .slice(idx, idx + 2)
                    .map((l) => l.text)
                    .filter(Boolean);
                  setQuoteData({
                    lines: picked.length ? picked : [lines[0]!.text],
                    timestampMs: lines[idx]!.startMs,
                  });
                } else if (result?.plainLyrics) {
                  const firstLines = result.plainLyrics
                    .split(/\r?\n/)
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .slice(0, 2);
                  if (firstLines.length > 0) setQuoteData({ lines: firstLines });
                }
              }}
              className="rounded-full border border-accent/40 bg-accent/10 px-2.5 py-0.5 text-[10px] font-bold text-accent hover:bg-accent/20"
            >
              {t("Share Lyric Card")}
            </button>
          )}
          <a
            href="https://lrclib.net"
            target="_blank"
            rel="noreferrer"
            className="text-[10px] text-fog"
          >
            <Trans text={"LRCLIB ↗"} />
          </a>
        </div>
      </div>

      {/* #8 Tap-to-Sync Spacebar Studio */}
      {syncMode ? (
        <div className="space-y-2.5 rounded-2xl border border-amber-400/35 bg-inset/50 p-3.5">
          {syncLines.length === 0 ? (
            <>
              <p className="text-xs text-mist">
                1. Paste or edit plain lyrics (one line per row), then click{" "}
                <strong>Start Timing</strong>:
              </p>
              <textarea
                rows={5}
                value={rawDraftText}
                onChange={(e) => setRawDraftText(e.target.value)}
                className="w-full rounded-xl border border-line bg-panel p-2.5 text-xs text-ink"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSyncMode(false)}
                  className="rounded-lg border border-line px-3 py-1 text-xs text-mist"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={beginStamping}
                  className="rounded-lg bg-amber-500 px-3 py-1 text-xs font-bold text-black"
                >
                  Start Timing →
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-amber-300">
                  Line {Math.min(stampedMs.length + 1, syncLines.length)} of {syncLines.length}
                </span>
                <span className="text-[11px] text-fog">
                  Press <kbd className="rounded bg-panel px-1.5 py-0.5">Space</kbd> or tap Stamp
                </span>
              </div>
              <div className="rounded-xl bg-panel/80 p-3 text-center">
                <div className="inline-flex items-center justify-center gap-1.5 text-sm font-bold text-ink">
                  {syncLines[stampedMs.length] ?? (
                    <>
                      <CheckMarkIcon size={15} className="text-accent" />
                      <span>All lines stamped!</span>
                    </>
                  )}
                </div>
                {syncLines[stampedMs.length + 1] && (
                  <div className="mt-1 text-xs text-fog">
                    Next: {syncLines[stampedMs.length + 1]}
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={stampedMs.length >= syncLines.length}
                  onClick={() =>
                    setStampedMs((prev) => [...prev, Math.round(getPlaybackPositionMs())])
                  }
                  className="flex-1 rounded-xl bg-amber-500 py-2 text-xs font-extrabold text-black hover:brightness-105 disabled:opacity-40"
                >
                  ⏱ Stamp Line Now ({formatLrcTimestamp(positionMs)})
                </button>
                <button
                  type="button"
                  disabled={savingSync || stampedMs.length === 0}
                  onClick={() => void saveSyncedLrc()}
                  className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-white disabled:opacity-40"
                >
                  {savingSync ? "Saving…" : "Save .LRC"}
                </button>
              </div>
            </>
          )}
        </div>
      ) : error ? (
        <p className="text-sm text-mist">
          {t("Lyrics are temporarily unavailable.")}{" "}
          <button
            type="button"
            className="text-accent underline"
            onClick={() => setRetry((v) => v + 1)}
          >
            {t("Try again")}
          </button>
        </p>
      ) : !result && !customSyncedLrc ? (
        <p className="text-sm text-fog" role="status">
          {t("Finding lyrics…")}
        </p>
      ) : lines.length ? (
        <div
          ref={list}
          onWheel={() => {
            manualUntil.current = Date.now() + 3500;
            lastLine.current = -1;
          }}
          onTouchMove={() => {
            manualUntil.current = Date.now() + 3500;
            lastLine.current = -1;
          }}
          onPointerDown={() => {
            manualUntil.current = Date.now() + 3500;
            lastLine.current = -1;
          }}
          className="lyric-scroll relative max-h-72 overflow-y-auto rounded-2xl bg-inset/40 px-4 py-20"
          data-synced-lyrics=""
        >
          {lines.map((line, i) => {
            const rom = showRomanized ? romanizeLine(line.text) : null;
            return (
              <div key={`${line.startMs}-${i}`} className="group flex items-start gap-1.5">
                <button
                  type="button"
                  data-lyric-line=""
                  dir={line.rtl ? "rtl" : "ltr"}
                  onClick={() => seek(line.startMs)}
                  className="lyric-line block flex-1 py-2 text-start text-lg font-bold leading-relaxed"
                  aria-label={`Seek to ${line.text}`}
                >
                  <div>
                    {line.words.map((word, j) => (
                      <span key={j} data-lyric-word="" className="lyric-word">
                        {word.text}
                      </span>
                    ))}
                  </div>
                  {rom && (
                    <div dir="ltr" className="mt-0.5 text-xs font-medium text-sky-300/90">
                      {rom.roman}
                      {rom.gloss ? (
                        <span className="ms-1.5 text-[10px] text-fog">({rom.gloss})</span>
                      ) : null}
                    </div>
                  )}
                </button>
                <div className="mt-2.5 flex shrink-0 gap-1 opacity-0 transition group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => void pinLyricToProfile(line.text, line.startMs)}
                    title="Pin this synced lyric to your Profile Card"
                    className="flex h-6 w-6 items-center justify-center rounded-full border border-line bg-panel/80 text-mist hover:text-fuchsia-300"
                  >
                    <PinNeedleIcon size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setQuoteData({
                        lines: lines.slice(i, i + 2).map((l) => l.text),
                        timestampMs: line.startMs,
                      })
                    }
                    title={t("Share quote from this line")}
                    className="rounded-full border border-line bg-panel/80 px-2 py-0.5 text-[10px] font-semibold text-mist hover:text-accent"
                  >
                    “”
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : result?.plainLyrics ? (
        <div
          className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-2xl bg-inset/40 p-4 text-sm leading-7 text-ink"
          dir="auto"
        >
          {result.plainLyrics.split(/\r?\n/).map((ln, idx) => {
            const rom = showRomanized && ln.trim() ? romanizeLine(ln) : null;
            return (
              <div key={idx}>
                <div>{ln || "\u00A0"}</div>
                {rom && (
                  <div dir="ltr" className="mb-1 text-xs text-sky-300/85">
                    {rom.roman}
                    {rom.gloss ? ` (${rom.gloss})` : ""}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-fog">
          {t(
            result?.instrumental
              ? "This track is instrumental."
              : "No lyrics found — click Tap-to-Sync above to add synced lyrics!"
          )}
        </p>
      )}

      {quoteData ? (
        <LyricQuoteModal
          open={true}
          onClose={() => setQuoteData(null)}
          track={track}
          lines={quoteData.lines}
          timestampMs={quoteData.timestampMs}
        />
      ) : null}
      <style>{`
      .lyric-word{--lyric-fill:0%;color:transparent;background-image:linear-gradient(to right,var(--color-accent,#10b981) var(--lyric-fill),var(--color-mist,#9298a5) var(--lyric-fill));background-clip:text;-webkit-background-clip:text;white-space:pre-wrap;transition:filter .2s}
      [dir=rtl] .lyric-word{background-image:linear-gradient(to left,var(--color-accent,#10b981) var(--lyric-fill),var(--color-mist,#9298a5) var(--lyric-fill))}
      .lyric-word[data-singing=true]{filter:drop-shadow(0 0 5px color-mix(in srgb,var(--color-accent,#10b981) 60%,transparent))}
      .lyric-line{opacity:.58;transition:opacity .25s,filter .25s}.lyric-line[data-active=true]{opacity:1}.lyric-line[data-distance="3"]{filter:blur(.6px);opacity:.38}
      @media(prefers-reduced-motion:reduce){.lyric-line,.lyric-word{transition:none}.lyric-line[data-distance="3"]{filter:none}}
    `}</style>
    </section>
  );
}
