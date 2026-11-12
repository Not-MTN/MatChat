"use client";
import { useT as useUiText } from "@/lib/i18n";
import React, { useState } from "react";
import { toast } from "sonner";
import { formatWhen } from "@/lib/chat-format";
import { usePremiumAdmin, useSetPremium } from "@/lib/staff";
import { PREMIUM_DURATIONS, type PremiumDurationId } from "@/lib/premium-policy";

/**
 * The MatChat Premium grant form, shown inside the Staff panel to admins and owners.
 *
 * It is handle-first, like the role form: you type `@mira`, and the server resolves
 * the account. Every refusal is shown verbatim, because "you cannot comp your own
 * premium" is the rule an operator needs to read, not a bug to report.
 *
 * Nothing here is a payment. A grant is a staff decision with a duration and an
 * audit row; the panel says so, so nobody mistakes it for a checkout.
 */
export function PremiumGrantSection() {
  const localizedUi = useUiText();
  const admin = usePremiumAdmin(true);
  const setPremium = useSetPremium();

  const [handle, setHandle] = useState("");
  const [duration, setDuration] = useState<PremiumDurationId>("1y");
  const [note, setNote] = useState("");

  const target = handle.trim().replace(/^@+/, "");
  const log = admin.data?.log ?? [];

  const submit = async (action: "grant" | "revoke") => {
    if (!target) return;
    try {
      const res = await setPremium.mutateAsync({
        username: target,
        action,
        duration: action === "grant" ? duration : undefined,
        note: note.trim() || undefined,
      });
      const who = `@${target}`;
      toast.success(
        res.changed
          ? action === "grant"
            ? res.target.expiresAt
              ? `${who} has MatChat Premium until ${formatWhen(res.target.expiresAt)}.`
              : `${who} has MatChat Premium for life.`
            : `Took MatChat Premium away from ${who}. Their look is kept in case it is restored.`
          : action === "grant"
            ? `${who} already has MatChat Premium.`
            : `${who} did not have MatChat Premium.`
      );
      if (res.changed) {
        setHandle("");
        setNote("");
      }
    } catch (err) {
      toast.error((err as Error)?.message || "Couldn't change MatChat Premium.");
    }
  };

  return (
    <section className="mb-4" data-premium-section="">
      <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-fog">
        {localizedUi("MatChat Premium")}
      </h3>
      <p className="mb-2 text-[11px] leading-relaxed text-fog">
        {localizedUi(
          "Turns on the banner image, two-colour theme and avatar decorations for an account. It is a staff grant, not a payment, and every change is logged."
        )}
      </p>

      <label className="mb-2 block">
        <span className="mb-1 block text-[11px] font-semibold text-mist">{localizedUi("Their @handle")}</span>
        <input
          className="mc-input w-full text-[13px]"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder="@username"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          data-premium-handle=""
        />
      </label>

      <div className="mb-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label={localizedUi("How long")}>
        {PREMIUM_DURATIONS.map((d) => (
          <button
            key={d.id}
            type="button"
            role="radio"
            aria-checked={duration === d.id}
            onClick={() => setDuration(d.id)}
            data-premium-duration={d.id}
            className={`rounded-full px-3 py-1.5 text-[12px] font-bold transition-colors ${
              duration === d.id ? "bg-accent text-white" : "bg-inset text-mist hover:bg-hover hover:text-ink"
            }`}
          >
            {localizedUi(d.label)}
          </button>
        ))}
      </div>

      <label className="mb-2 block">
        <span className="mb-1 block text-[11px] font-semibold text-mist">
          {localizedUi("Why (optional, goes in the log)")}
        </span>
        <input
          className="mc-input w-full text-[13px]"
          value={note}
          onChange={(e) => setNote(e.target.value.slice(0, 300))}
          placeholder={localizedUi("e.g. launch supporter")}
          maxLength={300}
          data-premium-note=""
        />
      </label>

      <div className="flex gap-2">
        <button
          type="button"
          disabled={!target || setPremium.isPending}
          onClick={() => void submit("grant")}
          className="h-9 flex-1 rounded-full bg-accent text-[13px] font-bold text-white transition-opacity disabled:opacity-40"
          data-premium-grant=""
        >
          {setPremium.isPending ? localizedUi("Saving…") : localizedUi("Give premium")}
        </button>
        <button
          type="button"
          disabled={!target || setPremium.isPending}
          onClick={() => void submit("revoke")}
          className="h-9 rounded-full bg-inset px-4 text-[13px] font-bold text-danger transition-colors hover:bg-hover disabled:opacity-40"
          data-premium-revoke=""
        >
          {localizedUi("Take away")}
        </button>
      </div>

      {log.length > 0 ? (
        <ul className="mt-3 space-y-1" aria-label={localizedUi("Premium changes")}>
          {log.slice(0, 8).map((g) => (
            <li key={g.id} className="text-[11px] leading-relaxed text-fog" data-premium-log-row="">
              <span className="text-mist">
                {g.actorUsername ? `@${g.actorUsername}` : localizedUi("the deployment")}{" "}
                {g.action === "revoke" ? localizedUi("took away") : localizedUi("gave")}{" "}
                <span className="font-semibold text-ink">@{g.targetUsername}</span>
                {g.action === "grant"
                  ? g.expiresAt
                    ? ` · ${localizedUi("until")} ${formatWhen(g.expiresAt)}`
                    : ` · ${localizedUi("lifetime")}`
                  : ""}
              </span>{" "}
              · {formatWhen(g.createdAt)}
              {g.note ? <span className="block italic">“{g.note}”</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
