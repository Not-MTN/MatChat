"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n";
import { Popover, type RectLike } from "@/components/chat/Popover";
import { BlendNodesIcon, SlidersFxIcon, VinylDiscIcon } from "@/components/ui/AppIcons";

/**
 * The Music header's one "more" button.
 *
 * The header used to end in six pills — Hooks, Blend, Insights, EQ, Team,
 * Manage — in four different colours, wider together than the tabs they sat
 * beside, and on a phone they pushed the title off the row. None of them is
 * something you reach for on every visit, so they live in a menu: the header is
 * back to brand, tabs and one button, and each entry gets a line saying what it
 * actually opens (which "Hooks" and "Blend" never did on their own).
 *
 * The surface still owns the dialogs; this only calls back.
 */
export type MusicAction = {
  key: string;
  label: string;
  hint: string;
  icon: React.ReactNode;
  onSelect: () => void;
  /** Staff-only entries are grouped under their own divider. */
  staff?: boolean;
};

export function MusicActionsMenu({
  onHooks,
  onBlend,
  onInsights,
  onEq,
  onTeam,
  onManage,
}: {
  onHooks: () => void;
  onBlend: () => void;
  onInsights: () => void;
  onEq: () => void;
  /** Omitted when the viewer may not see the staff panel. */
  onTeam?: () => void;
  /** Omitted when the viewer is not a catalog admin. */
  onManage?: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<RectLike | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setOpen(false), []);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setAnchor({
      top: rect.top,
      left: rect.left,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const actions: MusicAction[] = [
    {
      key: "hooks",
      label: t("Hooks"),
      hint: t("Swipe through 20-second choruses"),
      icon: <VinylDiscIcon size={16} />,
      onSelect: onHooks,
    },
    {
      key: "blend",
      label: t("Blend"),
      hint: t("Mix your taste with a friend's"),
      icon: <BlendNodesIcon size={16} />,
      onSelect: onBlend,
    },
    {
      key: "insights",
      label: t("Insights"),
      hint: t("Your listening stats"),
      icon: <ChartGlyph />,
      onSelect: onInsights,
    },
    {
      key: "eq",
      label: t("Equalizer"),
      hint: t("Sound & audio effects"),
      icon: <SlidersFxIcon size={16} />,
      onSelect: onEq,
    },
    ...(onTeam
      ? [
          {
            key: "team",
            label: t("Team"),
            hint: t("Staff roles & access"),
            icon: <ShieldGlyph />,
            onSelect: onTeam,
            staff: true,
          },
        ]
      : []),
    ...(onManage
      ? [
          {
            key: "manage",
            label: t("Manage catalog"),
            hint: t("Upload songs, edit playlists"),
            icon: <PlusGlyph />,
            onSelect: onManage,
            staff: true,
          },
        ]
      : []),
  ];

  const firstStaff = actions.findIndex((a) => a.staff);

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      buttonRef.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []
    );
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : e.key === "ArrowDown"
            ? (at + 1) % items.length
            : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-label={t("Music tools")}
        title={t("Music tools")}
        aria-haspopup="menu"
        aria-expanded={open}
        data-music-actions-button=""
        className={`flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-bold transition-colors active:scale-95 sm:px-3 ${
          open
            ? "border-accent/50 bg-accent/15 text-accent"
            : "border-line/60 bg-inset/50 text-mist hover:bg-hover hover:text-ink"
        }`}
      >
        <DotsGlyph />
        <span className="hidden sm:inline">{t("More")}</span>
      </button>

      <Popover
        open={open}
        anchor={anchor}
        onClose={close}
        alignX="end"
        preferY="below"
        gap={6}
        width={264}
        triggerRef={buttonRef}
      >
        <div
          ref={menuRef}
          role="menu"
          aria-label={t("Music tools")}
          data-music-actions-menu=""
          onKeyDown={onMenuKeyDown}
          className="max-h-[min(70dvh,520px)] overflow-y-auto rounded-2xl border border-line bg-pop py-1.5 shadow-pop"
        >
          {actions.map((action, i) => (
            <React.Fragment key={action.key}>
              {i === firstStaff && i > 0 ? (
                <div
                  role="presentation"
                  className="mt-1 border-t border-line/60 px-3.5 pb-0.5 pt-2 text-[10px] font-bold uppercase tracking-wider text-fog"
                >
                  {t("Staff")}
                </div>
              ) : null}
              <button
                type="button"
                role="menuitem"
                data-music-action={action.key}
                onClick={() => {
                  close();
                  action.onSelect();
                }}
                className="flex w-full items-center gap-3 px-3.5 py-2 text-start outline-none transition-colors hover:bg-hover focus-visible:bg-hover"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-inset/70 text-mist">
                  {action.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold leading-tight text-ink">
                    {action.label}
                  </span>
                  <span className="block truncate text-[11px] leading-tight text-fog">{action.hint}</span>
                </span>
              </button>
            </React.Fragment>
          ))}
        </div>
      </Popover>
    </>
  );
}

function DotsGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="19" cy="12" r="1.9" />
    </svg>
  );
}

function ChartGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 20V11M12 20V4M19 20v-6" />
    </svg>
  );
}

function ShieldGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
