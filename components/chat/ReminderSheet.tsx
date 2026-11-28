"use client";
import React, { useState } from "react";
import { toastOk } from "@/lib/ui-toast";
import { Modal } from "@/components/ui/Modal";
import { Trans, useT } from "@/lib/i18n";

/** Opened only from a message's more/long-press actions. */
export function ReminderSheet({ messageId, onClose }: { messageId: string | null; onClose: () => void }) {
  const t = useT();
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const schedule = async (at: Date) => {
    if (!messageId || busy) return;
    if (!Number.isFinite(at.getTime()) || at.getTime() - Date.now() < 30_000) {
      setError(t("Choose a future time at least 30 seconds away.")); return;
    }
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/reminders", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, remindAt: at.toISOString() }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || t("Could not save reminder."));
      toastOk("Reminder saved"); onClose();
    } catch (e) { setError(e instanceof Error ? e.message : t("Could not save reminder.")); }
    finally { setBusy(false); }
  };
  return <Modal open={!!messageId} onClose={onClose} size="sm" label={t("Remind me")}>
    <div className="space-y-3 p-4">
      <h2 className="text-base font-semibold text-ink"><Trans text="Remind me" /></h2>
      <p className="text-sm text-mist"><Trans text="Reminders are saved to your account. Alerts need notifications and a running scheduler; delivery is not guaranteed. You can review reminders from the main menu." /></p>
      <button type="button" disabled={busy} onClick={() => void schedule(new Date(Date.now() + 3600_000))} className="min-h-11 w-full rounded-xl bg-panel-2 px-3 text-start text-ink hover:bg-hover disabled:opacity-50"><Trans text="In one hour" /></button>
      <button type="button" disabled={busy} onClick={() => { const at = new Date(); at.setDate(at.getDate() + 1); at.setHours(9, 0, 0, 0); void schedule(at); }} className="min-h-11 w-full rounded-xl bg-panel-2 px-3 text-start text-ink hover:bg-hover disabled:opacity-50"><Trans text="Tomorrow at 9 AM" /></button>
      <label className="block text-sm text-mist" htmlFor="reminder-custom"><Trans text="Choose a date and time" /></label>
      <input id="reminder-custom" type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} className="mc-input" />
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="min-h-11 rounded-xl px-3 text-ink"><Trans text="Cancel" /></button>
        <button type="button" disabled={!custom || busy} onClick={() => void schedule(new Date(custom))} className="min-h-11 rounded-xl bg-accent px-3 text-white disabled:opacity-50"><Trans text="Save reminder" /></button>
      </div>
    </div>
  </Modal>;
}
