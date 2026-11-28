"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import { useState } from "react";
import { toastInfo } from "@/lib/ui-toast";
import {
  createSecretKeyBackup,
  describeSecretKeyBackup,
  openSecretKeyBackup,
} from "@/lib/secret-backup";

/**
 * Back up / restore this device's secret-chat keys.
 *
 * The honest pitch, which is also the warning: secret-chat keys are generated
 * here and never uploaded, so losing this browser profile loses every secret
 * conversation — and the next device shows up with a new key pair, which is why
 * the other person gets told "identity changed, verify again" after what was
 * only a reinstall.
 *
 * A backup fixes both halves. It is encrypted with a passphrase on this device,
 * shown once, and stored nowhere by us: there is no endpoint for it, so losing
 * the passphrase loses the backup and there is no recovery. That is not an
 * oversight — a recovery path would be a readable copy of your keys sitting on
 * somebody's server, which is the thing the design exists to avoid.
 *
 * Restoring replaces the keys AND the ratchet position. The second matters more
 * than it sounds: message keys come from a chain, and a device that came back
 * with the keys but not its place in the chain would start reusing them.
 */
export function SecretKeyBackupSection() {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [passphrase, setPassphrase] = useState("");
  const [blob, setBlob] = useState<string | null>(null);
  const [restoreText, setRestoreText] = useState("");
  const [restorePass, setRestorePass] = useState("");
  const [busy, setBusy] = useState(false);
  const [restored, setRestored] = useState(false);

  const makeBackup = async () => {
    if (passphrase.length < 8) {
      toastInfo("Use at least 8 characters", {
        description: "This passphrase is the only thing protecting the copy.",
      });
      return;
    }
    setBusy(true);
    try {
      // Imported here rather than at the top: this is the only caller, and the
      // secret-chat module is not something the settings bundle needs up front.
      const { exportSecretKeyState } = await import("@/lib/secret-chat");
      const state = exportSecretKeyState();
      if (Object.keys(state.keys).length === 0) {
        toastInfo("Nothing to back up yet", {
          description: "Open a secret chat once so this device has a key for it.",
        });
        return;
      }
      setBlob(await createSecretKeyBackup(state, passphrase));
      setPassphrase("");
    } catch (err) {
      toastInfo("Could not create the backup", { description: (err as Error)?.message });
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true);
    try {
      const state = await openSecretKeyBackup(restoreText, restorePass);
      if (!state) {
        toastInfo("That backup could not be opened", {
          description: "Either the passphrase is wrong or the code was damaged copying it.",
        });
        return;
      }
      const { importSecretKeyState } = await import("@/lib/secret-chat");
      await importSecretKeyState(state);
      setRestoreText("");
      setRestorePass("");
      setRestored(true);
      toastInfo("Keys restored on this device", {
        description:
          "Verify identities again. Some older messages or files may remain unavailable if a peer's device key changed.",
      });
    } catch (err) {
      toastInfo("Could not restore the backup", { description: (err as Error)?.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mb-5">
      <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">
        <PersianText text={"Secret chat keys"} />
      </h3>
      <div className="rounded-xl border border-line bg-panel-2 p-3">
        <p className="mb-3 text-[12px] leading-snug text-mist">
          <PersianText text={"Secret-chat keys live only in this browser. If you lose the profile you lose every secret conversation, and your next device looks to the other person like a stranger. A backup is encrypted here with a passphrase you choose, and stored nowhere by us — lose the passphrase and it is gone for good."} />
        </p>

        {blob ? (
          <div className="mb-3 rounded-lg border border-accent/40 bg-accent/10 p-3">
            <p className="mb-2 text-[12px] font-semibold text-ink">
              <PersianText text={"Copy this now — it is not stored anywhere and will not be shown again."} />
            </p>
            <textarea
              readOnly
              value={blob}
              onFocus={(e) => e.currentTarget.select()}
              aria-label={translateStaticLabel("Your encrypted key backup")}
              className="h-24 w-full resize-none rounded-md border border-line bg-panel p-2 font-mono text-[11px] text-ink"
              data-key-backup=""
            />
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(blob)
                    .then(() => toastInfo("Copied"))
                    .catch(() => toastInfo("Copy failed — select the text and copy it manually"));
                }}
                className="rounded-full bg-accent px-3 py-1.5 text-[12px] font-semibold text-white"
              >
                Copy
              </button>
              <span className="text-[11px] text-mist">
                {describeSecretKeyBackup(blob).label} · about{" "}
                {Math.round(describeSecretKeyBackup(blob).bytes / 102.4) / 10} KB of key material
              </span>
              <button
                type="button"
                onClick={() => setBlob(null)}
                className="ms-auto text-[12px] font-semibold text-mist hover:text-ink"
              >
                <PersianText text={"Hide"} />
              </button>
            </div>
          </div>
        ) : (
          <div className="mb-3 flex flex-col gap-2 sm:flex-row">
            <input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder={translateStaticLabel("Choose a passphrase (8+ characters)")}
              aria-label={translateStaticLabel("Backup passphrase")}
              className="min-w-0 flex-1 rounded-full border border-line bg-panel px-3 py-2 text-[13px] text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => void makeBackup()}
              disabled={busy}
              className="shrink-0 rounded-full bg-accent px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
            >
              {busy ? localizedUi("Encrypting…") : localizedUi("Create backup")}
            </button>
          </div>
        )}

        <details className="rounded-lg border border-line bg-panel px-3 py-2">
          <summary className="cursor-pointer text-[12px] font-semibold text-mist">
            <PersianText text={"Restore from a backup"} />
          </summary>
          <p className="mt-2 text-[11px] leading-snug text-mist">
            <PersianText text={"This REPLACES the keys on this device. Do it on a new phone or a fresh browser profile, not over a device that is working."} />
          </p>
          <textarea
            value={restoreText}
            onChange={(e) => setRestoreText(e.target.value)}
            placeholder={translateStaticLabel("Paste the backup code")}
            aria-label={translateStaticLabel("Backup code to restore")}
            className="mt-2 h-20 w-full resize-none rounded-md border border-line bg-panel p-2 font-mono text-[11px] text-ink"
          />
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <input
              type="password"
              value={restorePass}
              onChange={(e) => setRestorePass(e.target.value)}
              placeholder={translateStaticLabel("Passphrase")}
              aria-label={translateStaticLabel("Backup passphrase for restore")}
              className="min-w-0 flex-1 rounded-full border border-line bg-panel px-3 py-2 text-[13px] text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => void restore()}
              disabled={busy || !restoreText.trim() || !restorePass}
              className="shrink-0 rounded-full border border-line px-4 py-2 text-[13px] font-semibold text-mist hover:text-ink disabled:opacity-50"
            >
              <PersianText text={"Restore"} />
            </button>
          </div>
          {restored ? (
            <p className="mt-2 text-[11px] text-online">
              <PersianText text={"Restored. Reload the app to pick the keys up, and expect to verify identities again."} />
            </p>
          ) : null}
        </details>
      </div>
    </section>
  );
}
