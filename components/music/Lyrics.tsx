"use client";
import { Trans, useT } from "@/lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { getPlaybackPositionMs, seek, type MusicTrack } from "@/lib/player";
import { parseLrc, type LyricsResult } from "@/lib/music/lyrics";
import { loadLyrics } from "@/lib/music/lyrics-client";
import { LyricQuoteModal } from "./LyricQuoteModal";

export function Lyrics({ track, playing, positionMs }: { track: MusicTrack; playing: boolean; positionMs: number }) {
  const t = useT();
  const [loaded, setLoaded] = useState<{ key: string; value: LyricsResult | null; error: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const [quoteData, setQuoteData] = useState<{ lines: string[]; timestampMs?: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const manualUntil = useRef(0);
  const lastLine = useRef(-1);
  const key = JSON.stringify([track.provider, track.trackId, track.title, track.artist, track.album, track.durationMs, retry]);
  const result = loaded?.key === key ? loaded.value : null;
  const error = loaded?.key === key && loaded.error;
  const lines = useMemo(() => result?.syncedLyrics ? parseLrc(result.syncedLyrics) : [], [result]);
  const pausedPosition = playing ? 0 : positionMs;
  useEffect(() => {
    let cancelled = false;
    void loadLyrics(track).then((value) => { if (!cancelled) setLoaded({ key, value, error: false }); }).catch(() => { if (!cancelled) setLoaded({ key, value: null, error: true }); });
    return () => { cancelled = true; };
    // The identity captures every field used by loadLyrics, without refetching for object identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    const root = list.current;
    if (!root || !lines.length) return;
    const lineEls = [...root.querySelectorAll<HTMLElement>("[data-lyric-line]")];
    const wordEls = lineEls.map((el) => [...el.querySelectorAll<HTMLElement>("[data-lyric-word]")]);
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
          if (i !== active) wordEls[i]?.forEach((span) => {
            span.style.setProperty("--lyric-fill", i < active ? "100%" : "0%");
            span.dataset.singing = "false";
          });
        });
        paintedLine = active;
      }
      if (active >= 0) lines[active].words.forEach((word, j) => {
        const progress = Math.max(0, Math.min(1, (now - word.startMs) / (word.endMs - word.startMs)));
        const span = wordEls[active]?.[j];
        if (span) { span.style.setProperty("--lyric-fill", `${progress * 100}%`); span.dataset.singing = progress > 0 && progress < 1 ? "true" : "false"; }
      });
      if (active !== lastLine.current && active >= 0 && Date.now() >= manualUntil.current) {
        lastLine.current = active;
        {
          const el = lineEls[active];
          // Scroll just the lyric pane, not its surrounding player or page.
          root.scrollTo({ top: el.offsetTop - root.clientHeight / 2 + el.clientHeight / 2, behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        }
      }
      if (playing) frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [lines, playing, pausedPosition]);

  return <section className="mt-5 w-full" aria-label={t("Lyrics")} data-lyrics="">
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="text-sm font-bold text-ink">{t("Lyrics")}</h3>
      <div className="flex items-center gap-2">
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
        <a href="https://lrclib.net" target="_blank" rel="noreferrer" className="text-[10px] text-fog"><Trans text={"Lyrics by LRCLIB ↗"} /></a>
      </div>
    </div>
    {track.provider === "itunes" && <p className="mb-2 text-xs text-fog"><Trans text={"Preview clips may start partway through the song, so lyric timing may not match."} /></p>}
    {error ? <p className="text-sm text-mist">{t("Lyrics are temporarily unavailable.")} <button type="button" className="text-accent underline" onClick={() => setRetry((v) => v + 1)}>{t("Try again")}</button></p>
      : !result ? <p className="text-sm text-fog" role="status">{t("Finding lyrics…")}</p>
      : lines.length ? <div ref={list} onWheel={() => { manualUntil.current = Date.now() + 3500; lastLine.current = -1; }} onTouchMove={() => { manualUntil.current = Date.now() + 3500; lastLine.current = -1; }} onPointerDown={() => { manualUntil.current = Date.now() + 3500; lastLine.current = -1; }} className="lyric-scroll relative max-h-72 overflow-y-auto rounded-2xl bg-inset/40 px-4 py-20" data-synced-lyrics="">
        {lines.map((line, i) => <div key={`${line.startMs}-${i}`} className="group flex items-start gap-1.5">
          <button type="button" data-lyric-line="" dir={line.rtl ? "rtl" : "ltr"} onClick={() => seek(line.startMs)} className="lyric-line block flex-1 py-2 text-start text-lg font-bold leading-relaxed" aria-label={`Seek to ${line.text}`}>
            {line.words.map((word, j) => <span key={j} data-lyric-word="" className="lyric-word">{word.text}</span>)}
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
            className="mt-2.5 shrink-0 rounded-full border border-line bg-panel/80 px-2 py-0.5 text-[10px] font-semibold text-mist opacity-0 transition group-hover:opacity-100 hover:text-accent"
          >
            “”
          </button>
        </div>)}
      </div>
      : result.plainLyrics ? <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-2xl bg-inset/40 p-4 text-sm leading-7 text-ink" dir="auto">{result.plainLyrics}</div>
      : <p className="text-sm text-fog">{t(result.instrumental ? "This track is instrumental." : "No lyrics found for this track.")}</p>}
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
  </section>;
}
