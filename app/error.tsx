"use client";
import React from "react";

/**
 * The crash screen.
 *
 * Before this file, `app/` had no `error.tsx`, no `not-found.tsx` and no
 * `global-error.tsx`: any thrown render error in production was Next's default
 * blank page with a stack trace in the console and nothing on screen. For a
 * messaging app that is the worst possible failure mode — the user cannot tell
 * "MatChat is broken" from "my connection died" from "I was logged out".
 *
 * The copy answers those three questions, offers the only two actions that can
 * help, and shows a correlation id so a report can be matched to a server log
 * line without asking the user to open devtools.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const id = error.digest || error.message?.slice(0, 40);

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-5 bg-canvas px-6 text-center">
      <span
        aria-hidden="true"
        className="flex h-16 w-16 items-center justify-center rounded-full bg-hover-2 text-mist"
      >
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
        </svg>
      </span>
      <div>
        <h1 className="text-[19px] font-bold text-ink">Something broke on this screen</h1>
        <p className="mx-auto mt-2 max-w-[46ch] text-[13.5px] leading-relaxed text-mist">
          Your messages are safe — this is a display error, not a lost send. Try again; if it
          keeps happening, reload the app. Reopening the same chat will not fix it, so the
          reload is the one that helps.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={reset}
          className="h-11 rounded-full bg-accent px-5 text-[13.5px] font-semibold text-white transition-colors hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
        >
          Try again
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="h-11 rounded-full border border-line-strong bg-panel-2 px-5 text-[13.5px] font-semibold text-ink transition-colors hover:bg-elev focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          Reload MatChat
        </button>
      </div>
      {id ? (
        <p className="font-mono text-[11px] text-fog" data-error-digest="">
          reference: {id}
        </p>
      ) : null}
    </div>
  );
}
