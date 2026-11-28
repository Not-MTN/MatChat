"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans } from "@/lib/i18n";
import React, { useState } from "react";
import { toastBad, toastOk } from "@/lib/ui-toast";
import { Modal } from "@/components/ui/Modal";
import { useFileReport, type ReportTargetKind } from "@/lib/chat-queries";

const reasons = [
  ["spam", "Spam"], ["harassment", "Harassment"], ["hate", "Hate"],
  ["violence", "Violence"], ["sexual_content", "Sexual content"],
  ["scam", "Scam"], ["other", "Other"],
] as const;

export function ReportForm({ targetType, targetId, onClose }: { targetType: ReportTargetKind; targetId: string; onClose: () => void }) {
  const localizedUi = useUiText();
  const [reason, setReason] = useState("");
  const [details, setDetails] = useState("");
  const file = useFileReport();
  return (
    <form className="space-y-3 p-4" onSubmit={(event) => {
      event.preventDefault();
      if (!reason || file.isPending) return;
      file.mutate({ targetType, targetId, reason, details: details.trim() }, {
        onSuccess: () => { toastOk("Report received"); onClose(); },
        onError: (err) => toastBad((err as Error)?.message || "Couldn't send report"),
      });
    }}>
      <h2 className="text-base font-semibold text-ink"><Trans text={"Report"} /> {targetType}</h2>
      <p className="text-sm text-mist"><Trans text={"Choose a reason. Moderators can review the reported item and your note."} /></p>
      {targetType === "message" && <p className="text-xs text-mist"><Trans text={"Secret message content cannot be read by moderators. Do not include private information unless you want to share it."} /></p>}
      <fieldset className="grid grid-cols-2 gap-2">
        <legend className="mb-2 text-sm text-ink"><Trans text={"Reason"} /></legend>
        {reasons.map(([value, label]) => (
          <label key={value} className="flex items-center gap-2 text-sm text-ink">
            <input type="radio" name="report-reason" value={value} checked={reason === value} onChange={() => setReason(value)} />{label}
          </label>
        ))}
      </fieldset>
      <label className="block text-sm text-ink"><Trans text={"Details (optional)"} />
        <textarea className="mc-input mt-1 w-full" rows={3} maxLength={500} value={details} onChange={(event) => setDetails(event.target.value)} />
      </label>
      <div className="flex justify-end gap-2">
        <button type="button" disabled={file.isPending} className="rounded-xl px-4 py-2 text-ink hover:bg-hover-2" onClick={onClose}><Trans text={"Cancel"} /></button>
        <button type="submit" disabled={!reason || file.isPending} className="rounded-xl bg-accent px-4 py-2 text-white disabled:opacity-50">{file.isPending ? localizedUi("Sending…") : "Send report"}</button>
      </div>
    </form>
  );
}

export function ReportDialog({ targetId, onClose }: { targetId: string | null; onClose: () => void }) {
  return <Modal open={!!targetId} onClose={onClose} size="sm">
    {targetId && <ReportForm key={targetId} targetType="message" targetId={targetId} onClose={onClose} />}
  </Modal>;
}
