"use client";
import { useT as useUiText, usePlural } from "@/lib/i18n";
import { Trans as PersianText } from "@/lib/i18n";
import { Trans } from "@/lib/i18n";
import React, { useState } from "react";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import { useAdminReportDetail, useAdminReports, useMe, useResolveReport, useReportAccountAction } from "@/lib/chat-queries";

/** Staff-only report queue and single-target preview. */
export function ModerationSection() {
  const localizedUi = useUiText();
  const plural = usePlural();
  const { data: me } = useMe();
  const allowed = me?.role === "admin" || me?.role === "owner";
  const [open, setOpen] = useState(false);
  const [id, setId] = useState<string | null>(null);
  const [status, setStatus] = useState<"open" | "dismissed" | "actioned">("open");
  const [offset, setOffset] = useState(0);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState<"suspend" | "reinstate" | null>(null);
  const queue = useAdminReports(allowed, status, offset);
  const detail = useAdminReportDetail(allowed && open ? id : null);
  const resolve = useResolveReport();
  const accountAction = useReportAccountAction();
  if (!allowed) return null;
  return (
    <section className="mb-5" data-moderation-queue="">
      <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><PersianText text={"Moderation"} /></h3>
      <div className="space-y-3 rounded-2xl border border-line bg-panel-2 p-4">
        <button type="button" className="text-sm font-semibold text-accent" onClick={() => { setOpen(!open); setId(null); }}>
          {open ? localizedUi("Close report queue") : localizedUi("Open report queue")}
          {queue.data && <span className="ms-2 rounded-full bg-accent px-2 py-0.5 text-xs text-white" aria-label={plural("openReports", queue.data.openCount)}>{queue.data.openCount}</span>}
        </button>
        {open && <>
          <p className="text-xs text-mist"><PersianText text={"Reports show only the item reported. Suspension signs the account out and prevents access until reinstated. Owners are protected; admins cannot suspend other admins."} /></p>
          <label className="block text-xs text-mist"><PersianText text={"Queue status"} />
            <select value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setOffset(0); setId(null); setConfirm(null); }} className="ms-2 rounded-lg bg-panel p-2 text-ink">
              <option value="open">Open</option><option value="actioned">Actioned</option><option value="dismissed">Dismissed</option>
            </select>
          </label>
          {queue.isLoading && <p className="text-sm text-mist"><PersianText text={"Loading reports…"} /></p>}
          {queue.isError && <p role="alert" className="text-sm text-danger"><PersianText text={"Couldn't load reports."} /></p>}
          {queue.data && <p className="text-sm text-mist">{plural("openReports", queue.data.openCount)}</p>}
          <ul className="space-y-1">
            {queue.data?.reports.map((report) => <li key={report.id}>
              <button type="button" className="w-full rounded-lg px-2 py-2 text-start text-sm text-ink hover:bg-hover-2" onClick={() => { setId(report.id); setConfirm(null); setReason(""); }}>
                {report.targetType} · {report.reason} · {report.reporter?.label ?? localizedUi("Deleted user")}
              </button>
            </li>)}
          </ul>
          <div className="flex gap-3 text-xs"><button type="button" disabled={offset === 0} onClick={() => { setOffset(Math.max(0, offset - 50)); setId(null); }} className="text-accent disabled:opacity-40"><Trans text={"Previous"} /></button><button type="button" disabled={(queue.data?.reports.length ?? 0) < 50} onClick={() => { setOffset(offset + 50); setId(null); }} className="text-accent disabled:opacity-40"><Trans text={"Next"} /></button></div>
          {id && <div className="space-y-2 border-t border-line pt-3">
            {detail.isLoading && <p className="text-sm text-mist"><PersianText text={"Loading report…"} /></p>}
            {detail.isError && <p role="alert" className="text-sm text-danger"><PersianText text={"Couldn't load this report."} /></p>}
            {detail.data && <>
              <p className="text-sm text-ink"><PersianText text={"Reason:"} /> {detail.data.report.reason}</p>
              {detail.data.report.details && <p className="whitespace-pre-wrap break-words text-sm text-mist">{detail.data.report.details}</p>}
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-panel p-2 text-xs text-ink">{JSON.stringify(detail.data.target, null, 2)}</pre>
              {(detail.data.target.kind === "user" || detail.data.target.kind === "message") && typeof detail.data.target.accountStatus === "string" && <div className="rounded-xl border border-line p-3">
                <p className="text-sm text-ink"><PersianText text={"Account status:"} /> {String(detail.data.target.accountStatus)}</p>
                {!confirm ? <button type="button" className="mt-2 text-sm font-semibold text-danger" onClick={() => { setReason(""); setConfirm(detail.data!.target.accountStatus === "suspended" ? "reinstate" : "suspend"); }}>{detail.data.target.accountStatus === "suspended" ? localizedUi("Reinstate account") : localizedUi("Suspend account")}</button> : <div className="mt-2 space-y-2">
                  <p className="text-xs text-mist">{confirm === "suspend" ? localizedUi("This signs the account out and cancels its pending scheduled messages.") : localizedUi("This allows the account to sign in again; old sessions remain revoked.")} <PersianText text={"The reason is recorded in the audit log."} /></p>
                  <label className="block text-xs text-mist"><Trans text={"Reason"} /> <textarea value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-panel p-2 text-ink" /></label>
                  <div className="flex gap-2"><button type="button" disabled={reason.trim().length < 5 || accountAction.isPending} className="rounded-lg bg-danger px-3 py-2 text-sm text-white disabled:opacity-40" onClick={() => accountAction.mutate({ id, action: confirm, reason: reason.trim() }, { onSuccess: () => { toastOk(confirm === "suspend" ? "Account suspended" : "Account reinstated"); setConfirm(null); setReason(""); }, onError: (err) => toastBad((err as Error)?.message || "Couldn't change the account") })}><PersianText text={"Confirm"} /> {confirm}</button><button type="button" className="text-sm text-mist" onClick={() => setConfirm(null)}><Trans text={"Cancel"} /></button></div>
                </div>}
              </div>}
              <div className="flex flex-wrap gap-2">
                {detail.data.report.status === "open" && (["dismissed", "actioned"] as const).map((status) => <button key={status} type="button" disabled={resolve.isPending}
                  className="rounded-xl border border-line px-3 py-2 text-sm text-ink disabled:opacity-50"
                  onClick={() => resolve.mutate({ id, status }, {
                    onSuccess: (result) => { toastInfo(result.resolved ? "Report resolved" : "Another operator already resolved it"); setId(null); },
                    onError: (err) => toastBad((err as Error)?.message || "Couldn't resolve report"),
                  })}>{status === "dismissed" ? "Dismiss" : localizedUi("Mark actioned")}</button>)}
              </div>
            </>}
          </div>}
        </>}
      </div>
    </section>
  );
}
