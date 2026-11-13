"use client";
import "./globals.css";

/**
 * The last resort: an error thrown in the root layout, where `error.tsx` cannot
 * render because the layout itself is what failed. It has to ship its own
 * <html>/<body>, and it deliberately does not attempt the app's chrome — there
 * is nothing reliable to render it against at that point.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en" className="dark">
      <body className="bg-canvas text-ink">
        <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 px-6 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-hover-2 text-mist" aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 9v4M12 17h.01" />
              <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
            </svg>
          </span>
          <h1 className="text-[19px] font-bold">MatChat could not start</h1>
          <p className="max-w-[46ch] text-[13.5px] leading-relaxed text-mist">
            The application shell failed to load. Nothing you sent was lost. Reloading is the
            only action that can help.
          </p>
          <button
            type="button"
            onClick={() => {
              reset();
              window.location.reload();
            }}
            className="h-11 rounded-full bg-accent px-5 text-[13.5px] font-semibold text-white"
          >
            Reload
          </button>
          {error.digest ? (
            <p className="font-mono text-[11px] text-fog">reference: {error.digest}</p>
          ) : null}
        </div>
      </body>
    </html>
  );
}
