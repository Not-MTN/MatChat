"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { uploadFile } from "./uploads";
function Plus({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
function Sparkles({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
    </svg>
  );
}
function Trash2({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
    </svg>
  );
}
function Check({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
function X({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
import {
  getAllEmojiPacks,
  resolveCustomEmoji,
  setDynamicEmojiPacks,
  splitCustomEmojis,
  subscribeEmojiPacks,
  type CustomEmojiAnim,
  type CustomEmojiDef,
  type CustomEmojiPackDef,
} from "@/lib/premium-emojis";
import { AnimatedEmoji, CustomEmojiImage } from "./AnimatedEmoji";
import { PackEmblemIcon, VectorParticleShape } from "@/components/ui/AppIcons";

let initialFetchTriggered = false;

export async function refreshCustomEmojiPacks(): Promise<void> {
  try {
    const res = await fetch("/api/emojis", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { packs?: CustomEmojiPackDef[] };
    if (Array.isArray(data.packs)) {
      setDynamicEmojiPacks(data.packs);
    }
  } catch {}
}

export function useCustomEmojiPacks(): CustomEmojiPackDef[] {
  useEffect(() => {
    if (!initialFetchTriggered) {
      initialFetchTriggered = true;
      void refreshCustomEmojiPacks();
    }
  }, []);
  return useSyncExternalStore(
    subscribeEmojiPacks,
    getAllEmojiPacks,
    getAllEmojiPacks
  );
}

/*
 * Retired here: the looping wobble classes (`mc-emoji-pulse` and friends).
 *
 * They used to animate a static SVG so the "premium" packs would appear alive.
 * Now that the artwork itself animates, a second CSS loop on top of it reads as
 * a rendering fault rather than a flourish — the keyframes and their
 * `CustomEmojiAnim` type are still used by the pack-maker's style picker, where
 * the choice is stored as data, but nothing on screen loops any more. React
 * pops (`mc-pop`) and the tap burst remain: those answer something the user did.
 */

const BURST_VECTORS = [
  { tx: "-28px", ty: "-36px", rot: "-24deg" },
  { tx: "28px", ty: "-38px", rot: "28deg" },
  { tx: "-38px", ty: "-10px", rot: "-40deg" },
  { tx: "38px", ty: "-12px", rot: "35deg" },
  { tx: "0px", ty: "-46px", rot: "8deg" },
  { tx: "-18px", ty: "24px", rot: "-18deg" },
  { tx: "20px", ty: "22px", rot: "22deg" },
];

const BURST_SHAPES: Array<"star" | "bolt" | "heart" | "diamond"> = [
  "star",
  "bolt",
  "diamond",
  "heart",
  "star",
  "bolt",
  "diamond",
];

export function InteractiveBurst({
  emoji,
  children,
  className = "",
  onInspectCustom,
}: {
  emoji: string;
  children: React.ReactNode;
  className?: string;
  onInspectCustom?: (def: CustomEmojiDef) => void;
}) {
  const [burstKey, setBurstKey] = useState(0);
  const custom = resolveCustomEmoji(emoji);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setBurstKey((k) => k + 1);
    if (custom && onInspectCustom) {
      onInspectCustom(custom);
    }
  };

  return (
    <span
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setBurstKey((k) => k + 1);
          if (custom && onInspectCustom) onInspectCustom(custom);
        }
      }}
      title={
        custom
          ? `:${custom.shortcode}: (${custom.packTitle ?? "Free Nitro Pack"}) — tap for effect & pack`
          : "Tap for interactive burst!"
      }
      className={`relative inline-flex cursor-pointer select-none items-center justify-center transition-transform active:scale-90 ${className}`}
    >
      {children}
      {burstKey > 0 && (
        <span key={burstKey} aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
          {BURST_VECTORS.map((v, idx) => (
            <span
              key={idx}
              className="mc-burst-particle absolute"
              style={
                {
                  "--tx": v.tx,
                  "--ty": v.ty,
                  "--rot": v.rot,
                } as React.CSSProperties
              }
            >
              <VectorParticleShape variant={BURST_SHAPES[idx % BURST_SHAPES.length]!} size={13} />
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

export function CustomEmojiInline({
  shortcode,
  size = 20,
  jumbo = false,
  onInspect,
}: {
  shortcode: string;
  size?: number;
  /** Jumbo messages paint at 72–112 px and get the larger source. */
  jumbo?: boolean;
  onInspect?: (def: CustomEmojiDef) => void;
}) {
  useCustomEmojiPacks();
  const def = resolveCustomEmoji(shortcode);
  if (!def) {
    return <span>:{shortcode}:</span>;
  }

  /*
   * Every custom emoji now renders as an animated image.
   *
   * The old branch was: built-ins → a hand-drawn SVG badge with a looping CSS
   * wobble, everything else → whatever URL the pack carried. So the packs
   * advertised themselves as Telegram/Discord premium emoji and showed an
   * abstract gradient shape, while `def.imageUrl` (a real Google animation) sat
   * unused on the same object. There is one renderer now, it animates, and its
   * fallbacks end at the system glyph rather than at a shape that means nothing.
   */
  const art = def.imageUrl && !def.isBuiltin ? (
    <CustomEmojiImage
      url={def.imageUrl}
      glyph={def.glyph}
      size={size}
      label={def.label}
      className="rounded-[3px]"
    />
  ) : (
    <AnimatedEmoji
      emoji={def.glyph || "✨"}
      size={size}
      jumbo={jumbo}
      variant={def.family === "fluent" ? "fluent" : "noto"}
      title={def.label}
    />
  );
  const title = `:${def.shortcode}: · ${def.packTitle ?? "Premium Free"}`;
  const className = `mx-0.5 inline-flex shrink-0 items-center justify-center align-text-bottom ${
    onInspect ? "cursor-pointer transition-transform hover:scale-110" : ""
  }`;
  const style = { width: size, height: size };
  // A chip with an inspect action is a real button; without one it is just
  // inline artwork and must not pretend to be interactive (roles and handlers
  // are split across two renders so neither case over-promises).
  if (onInspect) {
    return (
      <span
        role="button"
        tabIndex={0}
        title={title}
        className={className}
        style={style}
        onClick={(e) => {
          e.stopPropagation();
          onInspect(def);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            onInspect(def);
          }
        }}
      >
        {art}
      </span>
    );
  }
  return (
    <span title={title} className={className} style={style}>
      {art}
    </span>
  );
}

/**
 * Telegram Premium-style animated Emoji Status badge beside display names!
 * Free for all MatChat users. Supports both `:shortcode:` custom emojis and standard emojis.
 */
/**
 * A custom status on one line: its emoji, then its text.
 *
 * The status emoji is stored the way every custom emoji is — as a `:shortcode:`
 * token — and the compact places that show a status (the user bar, the member
 * list) used to build the line by string concatenation, so they printed the
 * token itself: ":nitro_fire: chill". This draws the artwork instead, and does
 * the same for a shortcode typed into the status text. A token whose pack no
 * longer exists is left out rather than shown raw.
 */
export function StatusLine({
  emoji,
  text,
  size = 13,
}: {
  emoji?: string | null;
  text?: string | null;
  size?: number;
}) {
  useCustomEmojiPacks();
  const token = emoji?.trim() ?? "";
  const custom = token ? resolveCustomEmoji(token) : null;
  const looksLikeToken = /^:[a-zA-Z0-9_]{2,32}:$/.test(token);
  const segments = text ? splitCustomEmojis(text) : [];
  return (
    <>
      {custom ? (
        <CustomEmojiInline shortcode={custom.shortcode} size={size} />
      ) : token && !looksLikeToken ? (
        `${token} `
      ) : null}
      {segments.map((seg, i) =>
        seg.kind === "emoji" ? (
          <CustomEmojiInline key={i} shortcode={seg.emoji.shortcode} size={size} />
        ) : (
          <span key={i}>{seg.value}</span>
        )
      )}
    </>
  );
}

export function EmojiStatusBadge({
  emojiStatus,
  size = 16,
  className = "",
}: {
  emojiStatus?: string | null;
  size?: number;
  className?: string;
}) {
  useCustomEmojiPacks();
  if (!emojiStatus) return null;
  const trimmed = emojiStatus.trim();
  if (!trimmed) return null;

  const custom = resolveCustomEmoji(trimmed);
  if (custom) {
    /*
     * No looping CSS animation on the badge any more. The image itself loops —
     * an animation on top of an animation is what made the old status look like
     * a rendering fault rather than a flourish.
     */
    return (
      <span
        title={`Emoji status · ${custom.label}`}
        style={{ width: size + 2, height: size + 2 }}
        className={`inline-flex shrink-0 items-center justify-center rounded-full ${className}`}
      >
        {/* The animated status the "Telegram Premium" badge claimed to be. */}
        {custom.imageUrl && !custom.isBuiltin ? (
          <CustomEmojiImage
            url={custom.imageUrl}
            glyph={custom.glyph}
            size={size + 2}
            label={custom.label}
            className="rounded-full"
          />
        ) : (
          <AnimatedEmoji
            emoji={custom.glyph || "✨"}
            size={size + 2}
            variant={custom.family === "fluent" ? "fluent" : "noto"}
            title={custom.label}
          />
        )}
      </span>
    );
  }

  // A `:code:` that matches no emoji — a typo, or a pack that was removed —
  // is not something to print next to someone's name. Show nothing instead.
  if (/^:[^:\s]+:$/.test(trimmed)) return null;

  return (
    <span
      title="Active Emoji Status"
      style={{ fontSize: size, lineHeight: 1 }}
      className={`inline-flex shrink-0 items-center justify-center select-none ${className}`}
    >
      {trimmed}
    </span>
  );
}

/**
 * 1-tap "Add Pack" popover when clicking any custom emoji in chat (#6).
 */
export function AddPackPopover({
  emoji,
  onClose,
  onPickEmoji,
}: {
  emoji: CustomEmojiDef;
  onClose: () => void;
  onPickEmoji?: (token: string) => void;
}) {
  const packs = useCustomEmojiPacks();
  const pack = packs.find((p) => p.id === emoji.packId) ?? packs[0];
  const [saved, setSaved] = useState<boolean>(Boolean(pack?.savedByMe || pack?.isBuiltIn));
  const [busy, setBusy] = useState(false);

  const toggleSave = async () => {
    if (!pack || pack.isBuiltIn || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/emojis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle_save", packId: pack.id }),
      });
      if (res.ok) {
        const d = (await res.json()) as { saved: boolean };
        setSaved(d.saved);
        await refreshCustomEmojiPacks();
      }
    } finally {
      setBusy(false);
    }
  };

  if (!pack) return null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClose();
        }
      }}
      role="presentation"
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-line bg-panel p-4 text-ink shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        role="presentation"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/15 text-accent">
              <PackEmblemIcon packId={pack.id} size={20} />
            </span>
            <div>
              {/*
                The "NITRO FREE" / "TG PREMIUM FREE" badge used to sit here, in
                a fuchsia-to-amber gradient, on every pack. It was the loudest
                thing in the picker and it promised a subscription product the
                app does not sell — the packs are simply free. Removed.
              */}
              <h3 className="text-sm font-bold">{pack.title}</h3>
              <p className="text-xs text-muted">
                Clicked <code className="rounded bg-white/10 px-1">:{emoji.shortcode}:</code> · {pack.items.length} animated items
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pack preview"
            className="rounded-lg p-1 text-muted hover:bg-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 grid grid-cols-4 gap-2 rounded-xl bg-surface/70 p-2.5">
          {pack.items.map((it) => (
            <button
              key={it.shortcode}
              type="button"
              onClick={() => {
                onPickEmoji?.(`:${it.shortcode}:`);
                onClose();
              }}
              className="flex flex-col items-center gap-1 rounded-xl p-2 transition hover:bg-hover"
            >
              <CustomEmojiInline shortcode={it.shortcode} size={30} />
              <span className="max-w-full truncate text-[10px] text-muted">:{it.shortcode}:</span>
            </button>
          ))}
        </div>

        <div className="mt-3 flex items-center justify-between gap-2">
          {pack.isBuiltIn ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
              <Check className="h-3.5 w-3.5" /> Included Free for All Users
            </span>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={toggleSave}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
                saved
                  ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "bg-accent text-white hover:brightness-110"
              }`}
            >
              {saved ? (
                <>
                  <Check className="h-3.5 w-3.5" /> Saved in Your Picker
                </>
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" /> Add Pack (Free)
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-line px-3 py-2 text-xs font-medium text-muted hover:text-ink"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

const GRADIENT_CHOICES = [
  "linear-gradient(135deg, #6366f1 0%, #ec4899 100%)",
  "linear-gradient(135deg, #f59e0b 0%, #ef4444 100%)",
  "linear-gradient(135deg, #06b6d4 0%, #3b82f6 100%)",
  "linear-gradient(135deg, #10b981 0%, #059669 100%)",
  "linear-gradient(135deg, #8b5cf6 0%, #d946ef 100%)",
];

/**
 * In-app Sticker & Custom Emoji Pack Maker (#6) — 100% Free!
 */
export function PackMakerModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated?: () => void;
}) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<"emoji" | "sticker">("emoji");
  const [iconEmoji, setIconEmoji] = useState("N");
  const [items, setItems] = useState<
    {
      shortcode: string;
      label: string;
      glyph: string;
      imageUrl: string;
      animStyle: CustomEmojiAnim;
      bgGradient: string;
    }[]
  >([
    {
      shortcode: "hype_star",
      label: "Hype Star",
      glyph: "S",
      imageUrl: "",
      animStyle: "sparkle",
      bgGradient: GRADIENT_CHOICES[0]!,
    },
  ]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const uploadEmoji = async (index: number, file: File) => {
    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const prepared = await fetch("/api/emojis/prepare", { method: "POST", body: form });
      if (!prepared.ok) {
        const body = await prepared.json() as { error?: string };
        throw new Error(body.error || "Could not prepare image");
      }
      const normalized = new File([await prepared.blob()], "emoji.webp", { type: "image/webp" });
      const result = await uploadFile(normalized, { kind: "photo" });
      // Canonical local route applies pack visibility and uploader authorization
      // for every storage backend, rather than exposing a direct bucket URL.
      setItems((previous) => previous.map((item, i) => i === index ? { ...item, imageUrl: `/api/files/${result.key}` } : item));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not upload emoji");
    } finally { setUploading(false); }
  };

  const addRow = useCallback(() => {
    if (items.length >= 12) return;
    setItems((prev) => [
      ...prev,
      {
        shortcode: `vibe_${prev.length + 1}`,
        label: `Custom ${prev.length + 1}`,
        glyph: "V",
        imageUrl: "",
        animStyle: "pulse",
        bgGradient: GRADIENT_CHOICES[prev.length % GRADIENT_CHOICES.length]!,
      },
    ]);
  }, [items.length]);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (uploading) return;
    if (!title.trim()) {
      setError("Give your pack a title");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/emojis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_pack",
          title: title.trim(),
          kind,
          iconEmoji: iconEmoji.trim() || "N",
          isPublic: true,
          items: items.map((it) => ({
            shortcode: it.shortcode.replace(/[^a-z0-9_]/gi, "_").toLowerCase() || "custom",
            label: it.label.trim() || "Custom",
            glyph: it.glyph.trim() || "S",
            ...(it.imageUrl.trim() ? { imageUrl: it.imageUrl.trim() } : {}),
            animStyle: it.animStyle,
            bgGradient: it.bgGradient,
          })),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Could not create pack");
        return;
      }
      await refreshCustomEmojiPacks();
      onCreated?.();
      onClose();
    } catch {
      setError("Network error while creating pack");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClose();
        }
      }}
      role="presentation"
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className="max-h-[86vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-line bg-panel p-5 text-ink shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-amber-400" />
            <div>
              <h3 className="text-base font-bold">Create Free Custom Emoji / Sticker Pack</h3>
              <p className="text-xs text-muted">
                Usable across every DM, Group, Channel, Bio &amp; Emoji Status — 100% free!
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pack maker"
            className="rounded-lg p-1 text-muted hover:bg-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-[64px_1fr_120px] gap-2">
          <div>
            <label className="block text-[11px] font-medium text-muted">Icon</label>
            <input
              value={iconEmoji}
              onChange={(e) => setIconEmoji(e.target.value)}
              maxLength={4}
              className="mt-1 w-full rounded-xl border border-line bg-surface px-2 py-2 text-center text-base"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-muted">Pack Title</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Squad Reactions"
              maxLength={50}
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-muted">Pack Type</label>
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as "emoji" | "sticker")}
              className="mt-1 w-full rounded-xl border border-line bg-surface px-2 py-2 text-sm"
            >
              <option value="emoji">Emojis</option>
              <option value="sticker">Stickers</option>
            </select>
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted">Items ({items.length}/12)</span>
            <button
              type="button"
              onClick={addRow}
              disabled={uploading}
              className="inline-flex items-center gap-1 rounded-lg bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent/25"
            >
              <Plus className="h-3.5 w-3.5" /> Add Item
            </button>
          </div>

          {items.map((it, idx) => (
            <div key={idx} className="rounded-xl border border-line bg-surface/60 p-2">
            <div className="grid grid-cols-[44px_1fr_1fr_92px_28px] items-center gap-2">
              <div
                style={{ background: it.bgGradient }}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-white shadow-sm"
              >
                {it.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={it.imageUrl} alt="" className="h-full w-full rounded-lg object-cover" loading="lazy" decoding="async" />
                ) : (
                  <AnimatedEmoji emoji={it.glyph || "✨"} size={34} />
                )}
              </div>
              <input
                value={it.shortcode}
                onChange={(e) =>
                  setItems((prev) =>
                    prev.map((row, i) => (i === idx ? { ...row, shortcode: e.target.value } : row))
                  )
                }
                placeholder="shortcode"
                className="rounded-lg border border-line bg-panel px-2 py-1.5 text-xs"
              />
              <div className="flex gap-1">
                <input
                  value={it.glyph}
                  onChange={(e) =>
                    setItems((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, glyph: e.target.value } : row))
                    )
                  }
                  placeholder="Glyph"
                  maxLength={4}
                  className="w-12 rounded-lg border border-line bg-panel px-1.5 py-1.5 text-center text-xs"
                />
                <input
                  value={it.imageUrl}
                  onChange={(e) =>
                    setItems((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, imageUrl: e.target.value } : row))
                    )
                  }
                  placeholder="Optional image URL"
                  className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-2 py-1.5 text-xs"
                />
              </div>
              <select
                value={it.animStyle}
                onChange={(e) =>
                  setItems((prev) =>
                    prev.map((row, i) =>
                      i === idx ? { ...row, animStyle: e.target.value as CustomEmojiAnim } : row
                    )
                  )
                }
                className="rounded-lg border border-line bg-panel px-1.5 py-1.5 text-xs"
              >
                <option value="pulse">Pulse</option>
                <option value="float">Float</option>
                <option value="sparkle">Sparkle</option>
                <option value="spin">Spin</option>
                <option value="shake">Shake</option>
                <option value="glow">Glow</option>
              </select>
              {items.length > 1 ? (
                <button
                  type="button"
                  onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                  disabled={uploading}
                  aria-label="Remove item"
                  className="rounded p-1 text-muted hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              ) : (
                <span />
              )}
            </div>
            <label className="mt-2 block text-xs text-mist">
              Upload GIF, WebP or PNG (up to 2 MB)
              <input type="file" accept="image/gif,image/webp,image/png" disabled={uploading || busy}
                className="mt-1 block w-full text-xs"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void uploadEmoji(idx, file);
                }} />
            </label>
            </div>
          ))}
        </div>

        {error && <p className="mt-3 text-xs font-medium text-rose-400">{error}</p>}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-line px-3.5 py-2 text-xs font-medium text-muted hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || uploading}
            className="rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
          >
            {busy ? "Creating…" : "Publish Free Pack"}
          </button>
        </div>
      </form>
    </div>
  );
}
