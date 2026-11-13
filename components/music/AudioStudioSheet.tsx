"use client";

import React, { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n";
import {
  CloseXIcon,
  HeadphonesPartyIcon,
  MicVocalIcon,
  SlidersFxIcon,
  WaveShaderIcon,
} from "@/components/ui/AppIcons";
import { usePlayerState } from "@/lib/player";
import {
  EQ_FREQUENCIES,
  EQ_PRESETS,
  sampleVisualizerBars,
  setAutoplayRadio,
  setBroadcastProfileActivity,
  setCrossfadeSec,
  setCustomSpeed,
  setDjAutomix,
  setEqBandGain,
  setEqPreset,
  setKaraokeMode,
  setPitchSemitones,
  setShaderTheme,
  setSleepTimer,
  setVibeMode,
  useDspState,
  VIBE_MODES,
  type EqPresetId,
  type ShaderTheme,
} from "@/lib/audio-dsp";

function formatFreq(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
}

export function LiveAudioVisualizer({
  bars = 28,
  heightClass = "h-14",
}: {
  bars?: number;
  heightClass?: string;
}) {
  const player = usePlayerState();
  const isPlaying = player.status === "playing";
  const [levels, setLevels] = useState<number[]>(() => new Array<number>(bars).fill(0.08));

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      setLevels(sampleVisualizerBars(bars, true));
    }, 55);
    return () => window.clearInterval(timer);
  }, [bars, isPlaying]);

  const displayLevels = isPlaying ? levels : new Array<number>(bars).fill(0.08);

  return (
    <div
      className={`flex w-full items-end justify-between gap-1 rounded-2xl border border-white/10 bg-black/25 px-3 py-2.5 ${heightClass}`}
      aria-hidden="true"
      data-audio-visualizer=""
    >
      {displayLevels.map((lvl, idx) => (
        <span
          key={idx}
          className="flex-1 rounded-full bg-gradient-to-t from-emerald-500 via-cyan-400 to-indigo-400 transition-[height] duration-75"
          style={{
            height: `${Math.max(10, Math.round(lvl * 100))}%`,
            opacity: isPlaying ? 0.55 + lvl * 0.45 : 0.28,
          }}
        />
      ))}
    </div>
  );
}

export function BassShaderCanvas({
  className = "",
}: {
  className?: string;
}) {
  const player = usePlayerState();
  const dsp = useDspState();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPlaying = player.status === "playing";

  useEffect(() => {
    if (dsp.shaderTheme === "off") return;
    if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let phase = 0;
    const draw = () => {
      phase += isPlaying ? 0.032 : 0.008;
      const bars = sampleVisualizerBars(12, isPlaying);
      const bass = ((bars[0] ?? 0.1) + (bars[1] ?? 0.1) + (bars[2] ?? 0.1)) / 3;
      const mid = ((bars[4] ?? 0.1) + (bars[5] ?? 0.1)) / 2;

      const w = (canvas.width = 240);
      const h = (canvas.height = 240);
      ctx.clearRect(0, 0, w, h);

      const palettes: Record<Exclude<ShaderTheme, "off">, [string, string, string]> = {
        aurora: ["rgba(16,185,129,0.42)", "rgba(6,182,212,0.34)", "rgba(168,85,247,0.34)"],
        cyber: ["rgba(236,72,153,0.45)", "rgba(59,130,246,0.38)", "rgba(250,204,21,0.28)"],
        pulse: ["rgba(99,102,241,0.46)", "rgba(20,184,166,0.36)", "rgba(244,63,94,0.32)"],
      };
      const cols = palettes[dsp.shaderTheme === "off" ? "aurora" : dsp.shaderTheme];

      for (let i = 0; i < 3; i++) {
        const cx = w * (0.5 + Math.cos(phase * (0.8 + i * 0.35) + i * 2.1) * 0.26);
        const cy = h * (0.5 + Math.sin(phase * (0.9 + i * 0.25) + i * 1.7) * 0.26);
        const radius = w * (0.34 + bass * 0.38 + mid * 0.14);
        const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius);
        g.addColorStop(0, cols[i]!);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }

      raf = window.requestAnimationFrame(draw);
    };
    raf = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(raf);
  }, [dsp.shaderTheme, isPlaying]);

  if (dsp.shaderTheme === "off") return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-bass-shader=""
      className={`pointer-events-none opacity-80 blur-xl ${className}`}
    />
  );
}

export function AudioStudioSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const dsp = useDspState();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!open || !dsp.sleepTimerEndsAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open, dsp.sleepTimerEndsAt]);

  if (!open) return null;

  const sleepRemainingMin =
    dsp.sleepTimerEndsAt && dsp.sleepTimerEndsAt > now
      ? Math.max(1, Math.ceil((dsp.sleepTimerEndsAt - now) / 60_000))
      : null;

  return (
    <Modal open={open} onClose={onClose} label={t("Audio Studio & Equalizer")} abovePlayer size="lg">
      <div className="space-y-5 p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-bold text-ink">{t("Audio Studio & Equalizer")}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            <CloseXIcon size={15} />
          </button>
        </div>
        {/* Live Spectrum Visualizer */}
        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs text-mist">
            <span className="font-semibold uppercase tracking-wider text-ink">
              {t("Live Spectrum")}
            </span>
            <span>
              {VIBE_MODES.find((v) => v.id === dsp.vibe)?.label ?? "Studio Original"}
            </span>
          </div>
          <LiveAudioVisualizer bars={32} heightClass="h-16" />
        </div>

        {/* Vibe / DSP Modes */}
        <div>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-mist">
            {t("Vibe & Sound Modes")}
          </h4>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {VIBE_MODES.map((mode) => {
              const active = dsp.vibe === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => setVibeMode(mode.id)}
                  className={`flex flex-col items-start rounded-xl border px-3.5 py-2.5 text-start transition ${
                    active
                      ? "border-accent bg-accent/15 text-ink shadow-sm"
                      : "border-line bg-inset/40 text-mist hover:bg-hover hover:text-ink"
                  }`}
                >
                  <span className="text-xs font-bold text-ink">{t(mode.label)}</span>
                  <span className="mt-0.5 text-[11px] text-fog">{t(mode.subtitle)}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 10-Band Equalizer */}
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-mist">
              {t("10-Band Equalizer")}
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(EQ_PRESETS) as Exclude<EqPresetId, "custom">[]).map((presetKey) => {
                const active = dsp.eqPreset === presetKey;
                return (
                  <button
                    key={presetKey}
                    type="button"
                    onClick={() => setEqPreset(presetKey)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                      active
                        ? "bg-accent text-white"
                        : "border border-line bg-inset/50 text-mist hover:text-ink"
                    }`}
                  >
                    {t(EQ_PRESETS[presetKey].label)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-10 gap-1.5 rounded-2xl border border-line bg-inset/40 px-2.5 py-3">
            {EQ_FREQUENCIES.map((freq, idx) => {
              const gain = dsp.eqGains[idx] ?? 0;
              return (
                <div key={freq} className="flex flex-col items-center gap-1.5">
                  <span className="text-[10px] font-mono text-mist">
                    {gain > 0 ? `+${gain}` : gain}
                  </span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={gain}
                    onChange={(e) => setEqBandGain(idx, Number(e.target.value))}
                    aria-label={`${formatFreq(freq)} Hz`}
                    className="h-24 w-4 cursor-pointer accent-emerald-500"
                    style={{ writingMode: "vertical-lr", direction: "rtl" }}
                  />
                  <span className="text-[10px] font-semibold text-fog">
                    {formatFreq(freq)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* #5 Decoupled Speed & Pitch Shift + #4 DJ Automix */}
        <div className="rounded-2xl border border-line bg-inset/40 p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink">
              <SlidersFxIcon size={14} className="text-accent" />
              <span>{t("Decoupled Speed, Pitch & DJ Automix")}</span>
            </h4>
            {(dsp.customSpeed !== 1 || dsp.pitchSemitones !== 0) && (
              <button
                type="button"
                onClick={() => {
                  setCustomSpeed(1);
                  setPitchSemitones(0);
                }}
                className="rounded-lg bg-panel px-2 py-0.5 text-[11px] font-semibold text-accent hover:underline"
              >
                Reset 1.0× / 0 st
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="flex justify-between text-xs">
                <span className="font-medium text-mist">Playback Speed</span>
                <span className="font-mono font-bold text-accent">
                  {dsp.customSpeed.toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={1.5}
                step={0.05}
                value={dsp.customSpeed}
                onChange={(e) => setCustomSpeed(Number(e.target.value))}
                className="mt-1.5 w-full cursor-pointer accent-emerald-500"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs">
                <span className="font-medium text-mist">Pitch Shift (Semitones)</span>
                <span className="font-mono font-bold text-fuchsia-300">
                  {dsp.pitchSemitones > 0 ? `+${dsp.pitchSemitones}` : dsp.pitchSemitones} st
                </span>
              </div>
              <input
                type="range"
                min={-6}
                max={6}
                step={1}
                value={dsp.pitchSemitones}
                onChange={(e) => setPitchSemitones(Number(e.target.value))}
                className="mt-1.5 w-full cursor-pointer accent-fuchsia-500"
              />
            </div>
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-3 border-t border-line/60 pt-2.5">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-ink">
                <HeadphonesPartyIcon size={14} className="text-emerald-400" />
                <span>DJ Automix Transitions</span>
              </div>
              <div className="text-[11px] text-fog">
                Trims dead-air silence and sweeps an EQ crossfade blend into the next song
              </div>
            </div>
            <input
              type="checkbox"
              checked={dsp.djAutomix}
              onChange={(e) => setDjAutomix(e.target.checked)}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>
        </div>

        {/* Crossfade + Sleep Timer */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-line bg-inset/40 p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-ink">{t("Smooth Crossfade")}</span>
              <span className="font-mono text-accent">
                {dsp.crossfadeSec === 0 ? t("Off") : `${dsp.crossfadeSec}s`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={12}
              step={1}
              value={dsp.crossfadeSec}
              onChange={(e) => setCrossfadeSec(Number(e.target.value))}
              aria-label={t("Smooth Crossfade")}
              className="mt-2.5 w-full cursor-pointer accent-emerald-500"
            />
          </div>

          <div className="rounded-xl border border-line bg-inset/40 p-3">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-ink">{t("Sleep Timer")}</span>
              <span className="text-[11px] font-semibold text-accent">
                {dsp.sleepStopAtTrackEnd
                  ? t("End of song")
                  : sleepRemainingMin
                    ? `${sleepRemainingMin}m left`
                    : t("Off")}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: "Off", val: null as number | "track_end" | null },
                { label: "15m", val: 15 },
                { label: "30m", val: 30 },
                { label: "60m", val: 60 },
                { label: "Song end", val: "track_end" as const },
              ].map((opt) => {
                const active =
                  (opt.val === null && !dsp.sleepTimerEndsAt && !dsp.sleepStopAtTrackEnd) ||
                  (opt.val === "track_end" && dsp.sleepStopAtTrackEnd);
                return (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setSleepTimer(opt.val)}
                    className={`rounded-lg px-2 py-1 text-[11px] font-semibold transition ${
                      active
                        ? "bg-accent text-white"
                        : "border border-line bg-panel text-mist hover:text-ink"
                    }`}
                  >
                    {t(opt.label)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Karaoke Vocal-Cancel + Bass Shader Visualizer Theme */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setKaraokeMode(!dsp.karaokeMode)}
            className={`flex items-center justify-between rounded-xl border p-3 text-start transition ${
              dsp.karaokeMode
                ? "border-fuchsia-400/60 bg-fuchsia-500/15 text-ink shadow-sm"
                : "border-line bg-inset/40 text-mist hover:bg-hover hover:text-ink"
            }`}
          >
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-ink">
                <MicVocalIcon size={14} className="text-fuchsia-300" />
                <span>{t("Karaoke Vocal-Cancel")}</span>
              </div>
              <div className="mt-0.5 text-[11px] text-fog">
                {t("Isolate instrumental backing via Mid/Side phase cancel")}
              </div>
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                dsp.karaokeMode ? "bg-fuchsia-500 text-white" : "bg-panel text-fog"
              }`}
            >
              {dsp.karaokeMode ? t("ON") : t("OFF")}
            </span>
          </button>

          <div className="rounded-xl border border-line bg-inset/40 p-3">
            <div className="mb-1.5 inline-flex items-center gap-1.5 text-xs font-bold text-ink">
              <WaveShaderIcon size={14} className="text-accent" />
              <span>{t("Bass-Reactive Shader")}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(["aurora", "cyber", "pulse", "off"] as ShaderTheme[]).map((th) => (
                <button
                  key={th}
                  type="button"
                  onClick={() => setShaderTheme(th)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold capitalize transition ${
                    dsp.shaderTheme === th
                      ? "bg-accent text-white"
                      : "border border-line bg-panel text-mist hover:text-ink"
                  }`}
                >
                  {t(th)}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Smart Autoplay Radio & Discord Profile Broadcast Toggles */}
        <div className="space-y-2 rounded-xl border border-line bg-inset/40 p-3">
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-ink">
                {t("Smart Autoplay Radio")}
              </div>
              <div className="text-[11px] text-fog">
                {t("Keep similar songs playing automatically when your queue ends")}
              </div>
            </div>
            <input
              type="checkbox"
              checked={dsp.autoplayRadio}
              onChange={(e) => setAutoplayRadio(e.target.checked)}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>
          <div className="border-t border-line/60 pt-2">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-ink">
                  {t("Show Live Listening on Profile")}
                </div>
                <div className="text-[11px] text-fog">
                  {t("Let friends see your active song and click Listen Along")}
                </div>
              </div>
              <input
                type="checkbox"
                checked={dsp.broadcastProfileActivity}
                onChange={(e) => setBroadcastProfileActivity(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
            </label>
          </div>
        </div>
      </div>
    </Modal>
  );
}
