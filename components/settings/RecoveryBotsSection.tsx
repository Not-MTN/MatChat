"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Trans, useT } from "@/lib/i18n";

type Provider = "telegram" | "bale";
type BotStatus = {
  provider: Provider;
  configured: boolean;
  botUsername?: string | null;
  linked: boolean;
  username: string | null;
  linkedAt: string | null;
};
type Pairing = {
  provider: Provider;
  link: string;
  code: string | null;
  botUsername: string | null;
};

const LABEL: Record<Provider, string> = { telegram: "Telegram", bale: "Bale" };

function parseCodeFromLink(link: string): string | null {
  try {
    return new URL(link).searchParams.get("start");
  } catch {
    return null;
  }
}

export function RecoveryBotsSection({ embedded = false }: { embedded?: boolean }) {
  const t = useT();
  const [bots, setBots] = useState<BotStatus[]>([]);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [busy, setBusy] = useState<Provider | null>(null);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (options?: { silent?: boolean }): Promise<BotStatus[] | null> => {
    try {
      const response = await fetch("/api/security/recovery-bots", { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load recovery bots.");
      const data = (await response.json()) as { providers?: BotStatus[] };
      const next = Array.isArray(data.providers) ? data.providers : [];
      if (mountedRef.current) setBots(next);
      return next;
    } catch (error) {
      if (!options?.silent && mountedRef.current) {
        toast.error(error instanceof Error ? error.message : "Could not load recovery bots.");
      }
      return null;
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => {
      if (mountedRef.current) void load();
    }, 0);
    return () => window.clearTimeout(task);
  }, [load]);

  useEffect(() => {
    if (!pairing) return;
    const activeProvider = pairing.provider;
    let cancelled = false;

    const checkLinked = async () => {
      if (cancelled || !mountedRef.current) return;
      const latest = await load({ silent: true });
      if (cancelled || !mountedRef.current || !latest) return;
      const entry = latest.find((item) => item.provider === activeProvider);
      if (entry?.linked) {
        setPairing(null);
        toast.success(`${LABEL[activeProvider]} recovery linked`);
      }
    };

    const timer = window.setInterval(() => {
      void checkLinked();
    }, 3_000);
    const onFocus = () => {
      if (document.visibilityState === "visible") void checkLinked();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [pairing, load]);

  const link = async (provider: Provider) => {
    setBusy(provider);
    setPairing(null);
    try {
      const response = await fetch("/api/security/recovery-bots", {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider }),
      });
      const data = (await response.json()) as {
        link?: string;
        code?: string;
        botUsername?: string | null;
        error?: string;
      };
      if (!response.ok || !data.link) throw new Error(data.error || `Could not link ${LABEL[provider]}.`);
      const fallbackUsername = bots.find((b) => b.provider === provider)?.botUsername ?? null;
      if (mountedRef.current) {
        setPairing({
          provider,
          link: data.link,
          code: data.code ?? parseCodeFromLink(data.link),
          botUsername: data.botUsername ?? fallbackUsername,
        });
      }
    } catch (error) {
      if (mountedRef.current) {
        toast.error(error instanceof Error ? error.message : `Could not link ${LABEL[provider]}.`);
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const unlink = async (provider: Provider) => {
    setBusy(provider);
    try {
      const response = await fetch("/api/security/recovery-bots", {
        method: "DELETE",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider }),
      });
      if (!response.ok) throw new Error("Could not unlink that recovery bot.");
      if (mountedRef.current) setPairing(null);
      await load();
      if (mountedRef.current) toast.success(`${LABEL[provider]} recovery unlinked`);
    } catch (error) {
      if (mountedRef.current) {
        toast.error(error instanceof Error ? error.message : "Could not unlink that recovery bot.");
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const copyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      toast.success(t("Copied pairing command"));
    } catch {
      toast.error(t("Could not copy automatically — select and copy the command."));
    }
  };

  return (
    <section className={embedded ? "" : "mt-5 border-t border-line pt-5"}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold uppercase tracking-wide text-mist">
          <Trans text={"Recovery bots"} />
        </h3>
        <button type="button" onClick={() => void load()} className="text-xs font-semibold text-accent hover:underline">
          <Trans text={"Refresh"} />
        </button>
      </div>
      <p className="mt-1 text-[13px] leading-snug text-mist">
        <Trans
          text={
            "Link a private bot chat to receive a one-time password-reset code. Link the bot while signed in; never share its token."
          }
        />
      </p>

      <div className="mt-3 space-y-2">
        {loading ? (
          <div className="rounded-xl border border-line/60 bg-panel-2/80 px-4 py-3 text-sm text-fog">
            <Trans text={"Loading…"} />
          </div>
        ) : (
          bots.map((bot) => (
            <div
              key={bot.provider}
              className="flex items-center justify-between gap-3 rounded-xl border border-line/60 bg-panel-2/80 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium text-ink">{t(LABEL[bot.provider])}</div>
                <div className="truncate text-xs text-fog">
                  {bot.linked
                    ? bot.username
                      ? `${t("Linked")} (@${bot.username})`
                      : t("Linked")
                    : bot.configured
                      ? bot.botUsername
                        ? `${t("Not linked")} · @${bot.botUsername}`
                        : t("Not linked")
                      : t("Not configured yet")}
                </div>
              </div>
              {bot.linked ? (
                <button
                  type="button"
                  onClick={() => void unlink(bot.provider)}
                  disabled={busy === bot.provider}
                  className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-danger hover:bg-danger/10 disabled:opacity-50"
                >
                  {busy === bot.provider ? "…" : t("Unlink")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void link(bot.provider)}
                  disabled={!bot.configured || busy !== null}
                  className="shrink-0 rounded-lg bg-panel px-2.5 py-1.5 text-xs font-semibold text-accent hover:bg-elev disabled:opacity-50"
                >
                  {busy === bot.provider ? t("Preparing…") : t("Link")}
                </button>
              )}
            </div>
          ))
        )}
      </div>

      {pairing && (
        <div className="mt-3 rounded-xl border border-accent/25 bg-accent/10 p-3 text-sm text-ink">
          <p>
            {pairing.provider === "telegram"
              ? t("Open Telegram and tap Start to link this chat. This link expires in 10 minutes.")
              : t("Open Bale and tap Start to link this chat. This link expires in 10 minutes.")}
          </p>
          <a
            href={pairing.link}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-flex rounded-lg bg-accent px-3 py-2 font-semibold text-white"
          >
            {pairing.provider === "telegram" ? t("Open Telegram bot") : t("Open Bale bot")}
          </a>
          {pairing.code && (
            <div className="mt-3 border-t border-accent/20 pt-2.5">
              <p className="text-xs leading-snug text-mist">
                <Trans
                  text={
                    "If the button doesn't open the app or Start doesn't appear, open a private chat with the bot and send:"
                  }
                />
                {pairing.botUsername ? (
                  <span dir="ltr" className="ms-1 font-mono font-semibold text-ink">
                    @{pairing.botUsername}
                  </span>
                ) : null}
              </p>
              <div className="mt-1.5 flex items-center gap-2">
                <code
                  dir="ltr"
                  className="min-w-0 flex-1 select-all truncate rounded-lg border border-line bg-panel px-2.5 py-1.5 font-mono text-xs text-ink"
                >
                  {`/start ${pairing.code}`}
                </code>
                <button
                  type="button"
                  onClick={() => void copyCommand(`/start ${pairing.code!}`)}
                  className="shrink-0 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-xs font-semibold text-accent hover:bg-elev"
                >
                  <Trans text={"Copy"} />
                </button>
              </div>
            </div>
          )}
          <p className="mt-2 text-xs text-mist">
            <Trans text={"Waiting for confirmation — this section updates automatically once linked."} />
          </p>
        </div>
      )}
    </section>
  );
}
