"use client";

import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Trans } from "@/lib/i18n";

type Provider = "telegram" | "bale";
type BotStatus = { provider: Provider; configured: boolean; linked: boolean; username: string | null; linkedAt: string | null };
type Pairing = { provider: Provider; link: string };

const LABEL: Record<Provider, string> = { telegram: "Telegram", bale: "Bale" };

export function RecoveryBotsSection() {
  const [bots, setBots] = useState<BotStatus[]>([]);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [busy, setBusy] = useState<Provider | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/security/recovery-bots", { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load recovery bots.");
      const data = await response.json() as { providers?: BotStatus[] };
      setBots(data.providers ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load recovery bots.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(task);
  }, [load]);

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
      const data = await response.json() as { link?: string; error?: string };
      if (!response.ok || !data.link) throw new Error(data.error || `Could not link ${LABEL[provider]}.`);
      setPairing({ provider, link: data.link });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : `Could not link ${LABEL[provider]}.`);
    } finally {
      setBusy(null);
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
      setPairing(null);
      await load();
      toast.success(`${LABEL[provider]} recovery unlinked`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not unlink that recovery bot.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="mt-5 border-t border-line pt-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold uppercase tracking-wide text-mist"><Trans text={"Recovery bots"} /></h3>
        <button type="button" onClick={() => void load()} className="text-xs font-semibold text-accent hover:underline">
          <Trans text={"Refresh"} />
        </button>
      </div>
      <p className="mt-1 text-[13px] leading-snug text-mist">
        <Trans text={"Link a private bot chat to receive a one-time password-reset code. Link the bot while signed in; never share its token."} />
      </p>

      <div className="mt-3 space-y-2">
        {loading ? (
          <div className="rounded-xl border border-line/60 bg-panel-2/80 px-4 py-3 text-sm text-fog"><Trans text={"Loading…"} /></div>
        ) : bots.map((bot) => (
          <div key={bot.provider} className="flex items-center justify-between gap-3 rounded-xl border border-line/60 bg-panel-2/80 px-4 py-3">
            <div className="min-w-0">
              <div className="text-sm font-medium text-ink">{LABEL[bot.provider]}</div>
              <div className="text-xs text-fog">
                {bot.linked ? `Linked${bot.username ? ` as @${bot.username}` : ""}` : bot.configured ? "Not linked" : "Not configured yet"}
              </div>
            </div>
            {bot.linked ? (
              <button type="button" onClick={() => void unlink(bot.provider)} disabled={busy === bot.provider}
                className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-danger hover:bg-danger/10 disabled:opacity-50">
                {busy === bot.provider ? "…" : "Unlink"}
              </button>
            ) : (
              <button type="button" onClick={() => void link(bot.provider)} disabled={!bot.configured || busy !== null}
                className="shrink-0 rounded-lg bg-panel px-2.5 py-1.5 text-xs font-semibold text-accent hover:bg-elev disabled:opacity-50">
                {busy === bot.provider ? "Preparing…" : "Link"}
              </button>
            )}
          </div>
        ))}
      </div>

      {pairing && (
        <div className="mt-3 rounded-xl border border-accent/25 bg-accent/10 p-3 text-sm text-ink">
          <p>Open {LABEL[pairing.provider]} and tap Start to link this chat. This link expires in 10 minutes.</p>
          <a href={pairing.link} target="_blank" rel="noopener noreferrer"
            className="mt-2 inline-flex rounded-lg bg-accent px-3 py-2 font-semibold text-white">
            Open {LABEL[pairing.provider]} bot
          </a>
          <p className="mt-2 text-xs text-mist">After the bot confirms the link, refresh this section.</p>
        </div>
      )}
    </section>
  );
}
