import Link from "next/link";

/**
 * The 404.
 *
 * Deliberately router-free copy: this page is reached both by a mistyped URL
 * and by an invite link that has expired, so it names the two things that
 * actually happen to a MatChat user rather than saying "page not found" and
 * stopping there.
 */
export default function NotFound() {
  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-canvas px-6 text-center">
      <p className="text-[54px] font-black leading-none tracking-tight text-ink/15" aria-hidden="true">
        404
      </p>
      <h1 className="text-[19px] font-bold text-ink">This link leads nowhere</h1>
      <p className="max-w-[44ch] text-[13.5px] leading-relaxed text-mist">
        The page may have moved, or an invite link may have expired or been used already.
        Your chats are unaffected.
      </p>
      <Link
        href="/"
        className="mt-1 inline-flex h-11 items-center rounded-full bg-accent px-5 text-[13.5px] font-semibold text-white transition-colors hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      >
        Back to MatChat
      </Link>
    </div>
  );
}
