"use client";
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { toastInfo } from "@/lib/ui-toast";
import { clearUsage, readUsage, usageRows, usageTotal } from "@/lib/usage-stats";

/**
 * "Usage on this device — 412 events — Clear" (5.10).
 *
 * ── WHY THE NUMBERS ARE IN SETTINGS AT ALL ──────────────────────────────────
 * A counter nobody can see is a tracker, and a counter nobody can delete is a
 * tracker with better manners. Showing these rows does two things at once: it
 * makes the decision to keep a local tally legible, and it makes "clear" a
 * button rather than a subject access request.
 *
 * ── WHY IT IS NOT A CHART ───────────────────────────────────────────────────
 * Six to ten small integers. A bar chart of them would be decoration on top of a
 * list that is already sorted biggest-first; the list is the chart.
 *
 * Read lazily on mount (once, no interval): the tally only changes when the user
 * does something, and the user is looking at this row precisely because they
 * stopped doing things.
 */
export function UsageRow() {
  const t = useT();
  const [tally, setTally] = useState(() => ({ counts: {}, firstAt: "", lastAt: "" }));
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => { if (live) setTally(readUsage()); });
    return () => { live = false; };
  }, []);

  const rows = usageRows(tally);
  const total = usageTotal(tally);

  const clear = () => {
    clearUsage();
    setTally(readUsage());
    toastInfo("Cleared the usage tally");
  };

  return (
    <div className="border-t border-line/60 py-3" data-usage-row="">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-ink">{t("Usage on this device")}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-fog">
            {total === 0
              ? t("Nothing counted yet. This tally stays in your browser and is never sent anywhere.")
              : `${total} · ${t("counted in this browser only — never sent to the server.")}`}
          </p>
        </div>
        <button
          type="button"
          onClick={clear}
          disabled={total === 0}
          className="shrink-0 rounded-full bg-inset px-3 py-1 text-[12px] font-semibold text-mist transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
        >
          {t("Clear")}
        </button>
      </div>
      {rows.length > 0 ? (
        <ul className="mt-2 space-y-0.5">
          {rows.map((r) => (
            <li key={r.event} className="flex items-baseline gap-2 text-[11px] text-fog" data-usage-row-item={r.event}>
              <span className="min-w-0 flex-1 truncate capitalize">{r.label}</span>
              <span className="font-semibold text-mist">{r.count}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
