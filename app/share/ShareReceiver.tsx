"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useT } from "@/lib/i18n";

/**
 * The other half of the share target: read what the worker stashed, show it,
 * and hand it to the app.
 *
 * ── WHY IT SHOWS YOU THE PAYLOAD FIRST ─────────────────────────────────────
 * A share arrives from another app and lands in a page you did not open. The one
 * thing this screen must never do is quietly start a send: you pick the
 * conversation, you see what is being shared, and the text goes into the
 * composer where you can still edit it. The shared file is displayed, never
 * re-uploaded from here — a photo shared while offline should not become a
 * failing upload in a page with no chat context.
 *
 * ── WHY IT CLEARS THE CACHE IMMEDIATELY ────────────────────────────────────
 * Whatever was handed over is somebody's content sitting in a Cache entry on
 * this device. It is deleted the moment it has been read into this screen, so
 * the residue of a share is one page view, not a stored draft.
 */
type Payload = { title: string; text: string; url: string; file: string | null };

export function ShareReceiver() {
  const t = useT();
  const [payload, setPayload] = useState<Payload | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "empty" | "ready">("loading");

  // A share that arrived as a URL (the manifest's `url_template` path) needs no
  // worker at all — read it straight off the query.
  const queryPayload = useMemo<Payload | null>(() => {
    if (typeof window === "undefined") return null;
    const p = new URLSearchParams(window.location.search);
    const text = p.get("text") ?? "";
    const url = p.get("url") ?? "";
    const title = p.get("title") ?? "";
    if (!text && !url && !title) return null;
    return { title, text, url, file: null };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    (async () => {
      if (queryPayload) {
        if (!cancelled) {
          setPayload(queryPayload);
          setState("ready");
        }
        return;
      }
      try {
        const cache = await caches.open("matchat-share-v1");
        const metaRes = await cache.match("/share-payload/meta");
        if (!metaRes) {
          if (!cancelled) setState("empty");
          return;
        }
        const meta = (await metaRes.json()) as Payload;
        let name: string | null = null;
        if (meta.file) {
          const fileRes = await cache.match(`/share-payload/${meta.file}`);
          if (fileRes) {
            const blob = await fileRes.blob();
            objectUrl = URL.createObjectURL(blob);
            name = decodeURIComponent(fileRes.headers.get("x-file-name") || "shared file");
          }
        }
        // Read, then leave nothing behind.
        await cache.delete("/share-payload/meta");
        if (meta.file) await cache.delete(`/share-payload/${meta.file}`);
        if (cancelled) return;
        setPayload(meta);
        setFileUrl(objectUrl);
        setFileName(name);
        setState(meta.text || meta.url || meta.title || objectUrl ? "ready" : "empty");
      } catch {
        if (!cancelled) setState("empty");
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [queryPayload]);

  /** Everything worth sharing, as one composer-ready string. */
  const draft = [payload?.text, payload?.url].filter(Boolean).join("\n").trim();

  return (
    <main className="mx-auto flex min-h-[100dvh] w-full max-w-lg flex-col justify-center gap-5 px-6 py-10">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-wider text-fog">
          {t("Shared to MatChat")}
        </p>
        <h1 className="mt-1 text-[22px] font-bold leading-tight text-ink">
          {t("Send it to a conversation")}
        </h1>
      </div>

      {state === "loading" ? (
        <p className="text-[13px] text-fog">{t("Reading what was shared…")}</p>
      ) : state === "empty" ? (
        <p className="text-[13px] text-fog">
          {t("There was nothing to share. Open MatChat and paste it into a chat instead.")}
        </p>
      ) : (
        <>
          {fileUrl ? (
            <div className="overflow-hidden rounded-2xl border border-line bg-panel">
              {/* eslint-disable-next-line @next/next/no-img-element -- a blob: URL from a share; the optimizer cannot fetch it */}
              <img src={fileUrl} alt={fileName ?? "Shared image"} className="max-h-72 w-full object-contain" />
              <p className="truncate px-3 py-2 text-[12px] text-fog">{fileName}</p>
            </div>
          ) : null}
          {draft ? (
            <div className="rounded-2xl border border-line bg-panel p-3">
              <p dir="auto" className="whitespace-pre-wrap break-words text-[13.5px] text-ink">
                {draft}
              </p>
            </div>
          ) : null}
          {/*
           * No "send" button here on purpose: this page has no chat context, and
           * guessing one would be a message in the wrong conversation. The app
           * takes the text through the query it already understands and puts it
           * in the composer.
           */}
          <Link
            href={`/?share=${encodeURIComponent(draft).slice(0, 1800)}`}
            className="rounded-full bg-accent px-5 py-3 text-center text-[14px] font-semibold text-white transition-colors hover:bg-accent-strong"
          >
            {t("Open MatChat with this")}
          </Link>
        </>
      )}

      <Link href="/" className="text-center text-[13px] font-semibold text-fog hover:text-ink">
        {t("Just open MatChat")}
      </Link>
    </main>
  );
}
