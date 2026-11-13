"use client";
import { Trans } from "@/lib/i18n";

/**
 * "Jump to latest" — the one thing a reader who scrolled up needs.
 *
 * Scrolling up to read history is the common case; a message arriving while you
 * are up there is the other one. The thread already refuses to auto-scroll in
 * that situation (sticking would yank the text out from under the reader), which
 * used to leave no way back except a long drag — and on a phone with the
 * keyboard open, no obvious way at all.
 *
 * It renders ONLY while the reader is away from the bottom, so the calm case
 * paints nothing, and it floats above the composer rather than in the header
 * because it is a scroll affordance, not a conversation action.
 *
 * In its own file because ChatWindow has a hard line budget in the gate — the
 * reason this component exists at all is that a conversation pane growing to
 * 2,700 lines is how it got unreviewable.
 */
export function JumpToLatest({
  onJump,
  day,
}: {
  onJump: () => void;
  /**
   * Which day the newest message belongs to, spelled the way the day pill above
   * it is — the caller owns the date, so this stays a dumb pill and gains no
   * second vocabulary for the same day.
   */
  day?: string | null;
}) {
  const when = day ?? null;
  return (
    <button
      type="button"
      onClick={onJump}
      // Do not take focus from the composer: a pointer user pressing this is
      // still hovering the keyboard, and a focus steal would close it.
      onPointerDown={(e) => e.preventDefault()}
      className="popover-in absolute bottom-20 end-3 z-30 flex h-9 items-center gap-1.5 rounded-full border border-line bg-pop px-3 text-[12px] font-semibold text-ink shadow-pop transition hover:bg-hover-2"
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 5v14M5 12l7 7 7-7" />
      </svg>
      <Trans text="Jump to latest" />
      {when ? (
        <span className="rounded-full bg-hover-2 px-1.5 py-0.5 text-[11px] font-normal text-mist">
          {when}
        </span>
      ) : null}
    </button>
  );
}
