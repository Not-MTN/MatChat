"use client";
import { useT as useUiText } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { useMe } from "@/lib/chat-queries";
import { can, normalizeRole } from "@/lib/platform-roles";
import { formatWhen } from "@/lib/chat-format";
import { humanAge, jobVerdict } from "@/lib/ops-report";

export { humanAge, jobVerdict } from "@/lib/ops-report";

/**
 * The deployment's health, for staff (backlog 5.11).
 *
 * ── WHY THIS IS A SECTION AND NOT A PAGE ────────────────────────────────────
 * It answers four questions an operator asks *while doing something else* —
 * "is anything 5xx-ing, is the cron alive, is a blob store full, are people
 * actually here" — and none of them is worth a navigation. It renders inside the
 * staff panel, under the roster, where the person with `staff.read` already is.
 *
 * ── WHY EVERY NUMBER CARRIES ITS OWN HONESTY ────────────────────────────────
 * The counters are per-instance and reset on deploy; the job lag is about one
 * named job; stream connections are the ones this process holds. Each tile says
 * what it covers, because a dashboard that quietly presents a single serverless
 * instance's numbers as the deployment's is worse than no dashboard: it makes a
 * broken deploy look healthy and a healthy one look broken.
 *
 * ── WHY NOTHING HERE IS POLLED ──────────────────────────────────────────────
 * Fetch-on-open, with a manual refresh. A health page that polls itself adds
 * traffic to whatever is already going wrong — and the person reading it is
 * capable of pressing a button.
 */

export type OpsReport = {
  generatedAt: string;
  since: string;
  instance: { uptimeSeconds: number; nodeEnv: string; streamConnections: number };
  errors: { total: number; byKind: Record<string, number>; requests: number | null; rate: number | null };
  timings: Record<string, { count: number; avgMs: number; maxMs: number }>;
  jobs: {
    name: string;
    hasRun: boolean;
    lagSeconds: number | null;
    sweeps: number;
    running: boolean;
    lastStartedAt?: string | null;
    lastFinishedAt?: string | null;
    lastError?: string | null;
    consecutiveFailures?: number;
    totalRuns?: number;
    unavailable?: boolean;
  };
  counts: { users: number; messages: number; liveSessions: number; pushEndpoints: number } | null;
  storage: Array<{
    store: string;
    auth: "token" | "oidc" | null;
    usedMb: number;
    capacityMb: number | null;
    full: boolean;
    reconciledAt: string | null;
  }>;
};

const OPS_KEY = ["staff", "ops"] as const;

function useOpsReport(enabled: boolean) {
  return useQuery({
    queryKey: OPS_KEY,
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async (): Promise<OpsReport> => {
      const res = await fetch("/api/staff/ops");
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
      if (!body || typeof body !== "object" || !body.instance || !Array.isArray(body.storage) || typeof body.since !== "string" || typeof body.generatedAt !== "string") {
        throw new Error("The health report was incomplete. Try refreshing it.");
      }
      return body as OpsReport;
    },
  });
}

function Tile({
  label,
  value,
  sub,
  tone = "plain",
}: {
  label: string;
  value: string;
  sub: string;
  tone?: "plain" | "ok" | "warn" | "bad";
}) {
  const ring =
    tone === "bad"
      ? "ring-danger/40"
      : tone === "warn"
        ? "ring-amber-400/40"
        : tone === "ok"
          ? "ring-emerald-400/30"
          : "ring-line";
  return (
    <div className={`rounded-xl bg-inset px-3 py-2 ring-1 ${ring}`} data-ops-tile={label}>
      <p className="text-[10px] font-bold uppercase tracking-wide text-fog">{label}</p>
      <p className="mt-0.5 text-[15px] font-bold text-ink" data-ops-value="">
        {value}
      </p>
      <p className="mt-0.5 text-[10px] leading-snug text-fog">{sub}</p>
    </div>
  );
}

export function OpsSection({ open }: { open: boolean }) {
  const t = useUiText();
  const me = useMe();
  const myRole = normalizeRole(me.data?.role);
  const allowed = can(myRole, "staff.read");
  const report = useOpsReport(open && allowed);

  if (!open || !allowed) return null;

  const data = report.data;
  const errors = data?.errors;
  const rate = errors?.rate ?? null;
  const jobs = data?.jobs;

  return (
    <section className="mb-4" data-ops-report="">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-[11px] font-bold uppercase tracking-wide text-fog">
          {t("Deployment health")}
        </h3>
        <button
          type="button"
          onClick={() => void report.refetch()}
          className="rounded-full px-2 py-0.5 text-[11px] font-semibold text-mist transition-colors hover:bg-hover hover:text-ink"
          aria-label={t("Refresh health report")}
        >
          {report.isFetching ? t("Checking…") : t("Refresh")}
        </button>
      </div>

      {report.isPending ? (
        <p className="text-[12px] text-fog">{t("Reading the deployment…")}</p>
      ) : report.isError ? (
        // The failure is shown as a sentence with the server's own message: a
        // health page that swallows why it could not read health is a joke.
        <p className="rounded-xl bg-danger/10 px-3 py-2 text-[12px] text-danger">
          {(report.error as Error).message}
        </p>
      ) : data ? (
        <>
          <div className="grid grid-cols-2 gap-1.5">
            <Tile
              label={t("Errors")}
              value={errors && errors.total > 0 ? String(errors.total) : "0"}
              sub={
                rate === null
                  ? t("Operational failures on this instance; HTTP error rate unavailable")
                  : `${errors?.requests ?? 0} ${t("requests")} · ${(rate * 100).toFixed(1)}%`
              }
              tone={errors && errors.total > 0 ? (rate && rate > 0.05 ? "bad" : "warn") : "ok"}
            />
            <Tile
              label={t("Streams")}
              value={String(data.instance.streamConnections)}
              sub={t("Live SSE subscribers on this instance")}
            />
            <Tile
              label={t("Cleanup job")}
              value={humanAge(jobs?.lagSeconds ?? null)}
              sub={
                jobs?.unavailable
                  ? t("Job table unreadable")
                  : jobs?.running
                    ? t("Running now")
                    : `${jobs?.sweeps ?? 0} ${t("sweeps")} · ${jobs?.totalRuns ?? 0} ${t("runs")}`
              }
              tone={jobVerdict(jobs?.lagSeconds ?? null, !!jobs?.running)}
            />
            <Tile
              label={t("People")}
              value={data.counts ? String(data.counts.liveSessions) : "—"}
              sub={
                data.counts
                  ? `${data.counts.users} ${t("accounts")} · ${data.counts.messages} ${t("messages")}`
                  : t("Unavailable")
              }
            />
          </div>

          {jobs?.lastError ? (
            <p className="mt-2 rounded-xl bg-danger/10 px-3 py-2 text-[11px] leading-relaxed text-danger" data-ops-last-error="">
              {t("Last job error:")} {jobs.lastError}
            </p>
          ) : null}

          {data.storage.length > 0 ? (
            <ul className="mt-2 space-y-1">
              {data.storage.map((s) => (
                <li
                  key={s.store}
                  className="flex items-center gap-2 rounded-lg bg-inset px-2.5 py-1.5 text-[11px] text-mist"
                  data-ops-store={s.store}
                >
                  <span className="min-w-0 flex-1 truncate font-semibold text-ink">{s.store}</span>
                  <span className="text-fog">
                    {s.usedMb} MB{s.capacityMb ? ` / ${s.capacityMb} MB` : ""}
                  </span>
                  {s.full ? <span className="font-bold text-danger">{t("full")}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}

          {/* The window is printed, not implied: these counters are per-process. */}
          <p className="mt-2 text-[10px] leading-snug text-fog">
            {t("Counters since")} {formatWhen(data.since)} · {t("this instance only")}
            {data.instance.nodeEnv ? ` · ${data.instance.nodeEnv}` : ""} ·{" "}
            {t("generated")} {formatWhen(data.generatedAt)}
          </p>
        </>
      ) : null}
    </section>
  );
}
