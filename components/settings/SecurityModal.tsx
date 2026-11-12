"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import { Trans } from "@/lib/i18n";
import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  useChangePassword,
  useDeleteAccount,
  useLoginHistory,
  useMe,
  useRevokeOtherSessions,
  useRevokeSession,
  useSessions,
} from "@/lib/chat-queries";
import { signOutAndLeave, authClient } from "@/lib/auth-client";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/validation";
import type { ActiveSession } from "@/lib/chat-format";
import { Modal } from "@/components/ui/Modal";
import { SecretKeyBackupSection } from "./SecretKeyBackupSection";
import { RecoveryBotsSection } from "./RecoveryBotsSection";
import { ModerationSection } from "./ModerationSection";
import { useRecoveryCodes, useRegenerateRecoveryCodes } from "@/lib/chat-queries";

/**
 * Security — change password and manage active sessions ("log out everywhere").
 *
 * Password changes require the current password and go through Better Auth, so
 * the new credential is hashed with the same code path used at sign-up. Session
 * listing/revocation reads the real DB session table, never the client cookie.
 */
export function SecurityModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const translateStaticLabel = usePersianText();
  return (
    <Modal open={open} onClose={onClose} size="sm">
      <div className="flex max-h-[84vh] flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-line/60 px-5 py-3.5">
          <h2 className="text-[16px] font-bold text-ink"><Trans text={"Security"} /></h2>
          <button
            onClick={onClose}
            aria-label={translateStaticLabel("Close security")}
            className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          <ChangePasswordSection />
          <PasskeysSection />
          <RecoveryBotsSection />
          <RecoveryCodesSection />
          <SecretKeyBackupSection />
          <ActiveSessionsSection />
          <LoginHistorySection />
          <ModerationSection />
          <DeleteAccountSection />
        </div>
      </div>
    </Modal>
  );
}

// ── Change password ──────────────────────────────────────────────────────────
function ChangePasswordSection() {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const changePassword = useChangePassword();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);

  const mismatch = next !== confirm;
  const tooShort = next.length > 0 && next.length < PASSWORD_MIN_LENGTH;
  const sameAsCurrent = current.length > 0 && current !== "" && current === next;
  const canSave =
    current.length > 0 &&
    next.length >= PASSWORD_MIN_LENGTH &&
    !mismatch &&
    !sameAsCurrent &&
    !changePassword.isPending;

  const submit = () => {
    if (!canSave) return;
    changePassword.mutate(
      { currentPassword: current, newPassword: next },
      {
        onSuccess: () => {
          setCurrent("");
          setNext("");
          setConfirm("");
          toast.success("Password changed");
        },
        onError: (err) => {
          toast.error((err as Error)?.message || "Couldn't change your password");
        },
      }
    );
  };

  const type = show ? "text" : "password";

  return (
    <section className="mb-5">
      <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">
        <Trans text={"Change password"} />
      </h3>
      <div className="rounded-2xl border border-line/60 bg-panel-2/80 p-4">
        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-mist"><Trans text={"Current password"} /></span>
            <input
              type={type}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
              className="mc-input"
              placeholder={translateStaticLabel("Your current password")}
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs font-medium text-mist"><Trans text={"New password"} /></span>
            <input
              type={type}
              value={next}
              onChange={(e) => setNext(e.target.value.slice(0, PASSWORD_MAX_LENGTH))}
              autoComplete="new-password"
              className="mc-input"
              placeholder={`At least ${PASSWORD_MIN_LENGTH} characters`}
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs font-medium text-mist"><Trans text={"Confirm new password"} /></span>
            <input
              type={type}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value.slice(0, PASSWORD_MAX_LENGTH))}
              autoComplete="new-password"
              className="mc-input"
              placeholder={translateStaticLabel("Repeat your new password")}
            />
          </label>

          <label className="flex items-center gap-2 text-xs text-mist">
            <input
              type="checkbox"
              checked={show}
              onChange={(e) => setShow(e.target.checked)}
              className="accent-accent"
            />
            <Trans text={"Show passwords"} />
          </label>

          <div className="min-h-[18px] text-xs">
            {tooShort && <p className="text-danger"><Trans text={"New password is too short."} /></p>}
            {mismatch && <p className="text-danger"><Trans text={"New passwords don't match."} /></p>}
            {sameAsCurrent && <p className="text-danger"><Trans text={"New password must differ from the current one."} /></p>}
          </div>

          <button
            onClick={submit}
            disabled={!canSave}
            className="w-full rounded-xl bg-accent py-2.5 text-[15px] font-semibold text-white transition-colors hover:bg-accent-strong active:scale-[0.99] disabled:opacity-50"
          >
            {changePassword.isPending ? localizedUi("Saving…") : localizedUi("Save new password")}
          </button>
        </div>
      </div>
    </section>
  );
}

// ── Active sessions ─────────────────────────────────────────────────────────
// ── Passkeys ─────────────────────────────────────────────────────────────────
type PasskeyRow = {
  id: string;
  name?: string | null;
  deviceType?: string | null;
  createdAt?: string | Date | null;
};

/**
 * WebAuthn passkeys — list, add, delete (docs/PASSKEYS.md).
 *
 * All three go through the @better-auth/passkey client, which talks to the
 * auth API directly; the server requires a live session for every one of
 * them, and a session that has not cleared two-step gets a 423 — the same
 * gate as password change and session revocation, because a passkey planted
 * on someone's account outlives the session that planted it.
 */
function PasskeysSection() {
  const localizedUi = useUiText();
  const [passkeys, setPasskeys] = useState<PasskeyRow[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const load = useCallback(() => {
    void authClient.passkey
      .listUserPasskeys()
      .then((res) => {
        if (res.error) {
          setLoadError((res.error as { message?: string }).message ?? "Couldn't load your passkeys.");
          setPasskeys([]);
        } else {
          setLoadError("");
          setPasskeys((res.data as PasskeyRow[] | null) ?? []);
        }
      })
      .catch(() => {
        setLoadError("Couldn't load your passkeys.");
        setPasskeys([]);
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const add = async () => {
    setBusy(true);
    try {
      const res = await authClient.passkey.addPasskey({});
      if (res.error) {
        const message =
          (res.error as { message?: string }).message ||
          (res.error as { code?: string }).code ||
          "Couldn't add the passkey.";
        toast.error(message);
      } else {
        toast.success("Passkey added");
        load();
      }
    } catch {
      toast.error("Couldn't add the passkey.");
    } finally {
      setBusy(false);
    }
  };

  const tryDelete = (id: string) => {
    if (confirmId !== id) {
      setConfirmId(id);
      return;
    }
    setConfirmId(null);
    void authClient.passkey
      .deletePasskey({ id })
      .then((res) => {
        if (res.error) {
          toast.error((res.error as { message?: string }).message ?? "Couldn't remove that passkey.");
        } else {
          toast.success("Passkey removed");
          load();
        }
      })
      .catch(() => toast.error("Couldn't remove that passkey."));
  };

  return (
    <section>
      <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><Trans text={"Passkeys"} /></h3>

      <div className="overflow-hidden rounded-2xl border border-line/60 bg-panel-2/80">
        {passkeys === null ? (
          <div className="px-4 py-6 text-center text-sm text-fog"><Trans text={"Loading passkeys…"} /></div>
        ) : (
          <>
            {loadError && !passkeys.length && (
              <div className="px-4 py-4 text-center text-sm text-fog">{loadError}</div>
            )}
            {passkeys.map((pk) => (
              <div
                key={pk.id}
                className="flex items-center justify-between gap-3 border-b border-line/40 px-4 py-3 last:border-b-0"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-ink">{pk.name || localizedUi("Passkey")}</div>
                  <div className="truncate text-xs text-fog">
                    {pk.deviceType === "singleDevice" ? localizedUi("Device-bound") : localizedUi("Synced")}
                    {pk.createdAt ? ` · ${new Date(pk.createdAt).toLocaleDateString()}` : ""}
                  </div>
                </div>
                <button
                  onClick={() => tryDelete(pk.id)}
                  className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-danger transition-colors hover:bg-danger/10"
                >
                  {confirmId === pk.id ? localizedUi("Confirm remove?") : "Remove"}
                </button>
              </div>
            ))}
            {!passkeys.length && !loadError && (
              <div className="px-4 py-4 text-center text-sm text-fog">
                <PersianText text={"No passkeys yet. Add one and sign in with your face, fingerprint or security key."} />
              </div>
            )}
            <div className="border-t border-line/40 p-2.5">
              <button
                onClick={add}
                disabled={busy}
                className="w-full rounded-xl bg-panel py-2.5 text-sm font-semibold text-accent transition-colors hover:bg-elev disabled:opacity-60"
              >
                {busy ? localizedUi("Waiting for your device…") : localizedUi("Add a passkey")}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function ActiveSessionsSection() {
  const localizedUi = useUiText();
  const { data, isLoading, isError, refetch } = useSessions();
  const revoke = useRevokeSession();
  const revokeOthers = useRevokeOtherSessions();
  const sessions = data?.sessions ?? [];
  const current = sessions.find((s) => s.isCurrent);

  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  const tryRevoke = (session: ActiveSession) => {
    if (confirmId !== session.id) {
      setConfirmId(session.id);
      setConfirmAll(false);
      return;
    }
    setConfirmId(null);
    revoke.mutate(session.id, {
      onSuccess: () => toast.success("Session signed out"),
      onError: (err) => toast.error((err as Error)?.message || "Couldn't sign out that session"),
    });
  };

  const tryRevokeOthers = () => {
    if (!confirmAll) {
      setConfirmAll(true);
      setConfirmId(null);
      return;
    }
    setConfirmAll(false);
    revokeOthers.mutate(undefined, {
      onSuccess: (res) =>
        toast.success(
          res.revokedCount > 0
            ? `Signed out ${res.revokedCount} other device${res.revokedCount === 1 ? "" : "s"}`
            : "No other active sessions"
        ),
      onError: (err) => toast.error((err as Error)?.message || "Couldn't sign out other devices"),
    });
  };

  return (
    <section>
      <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">
        <Trans text={"Active sessions"} />
      </h3>

      <div className="overflow-hidden rounded-2xl border border-line/60 bg-panel-2/80">
        {isLoading ? (
          <div className="px-4 py-6 text-center text-sm text-fog"><Trans text={"Loading sessions…"} /></div>
        ) : isError ? (
          <div className="px-4 py-6 text-center text-sm text-fog">
            <Trans text={"Couldn't load your sessions."} />{" "}
            <button onClick={() => refetch()} className="text-accent underline">
              <Trans text={"Retry"} />
            </button>
          </div>
        ) : sessions.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-fog"><Trans text={"No active sessions."} /></div>
        ) : (
          <ul className="divide-y divide-line/60">
            {sessions.map((session) => {
              const { os, browser } = describeDevice(session.userAgent);
              const title = session.isCurrent ? "This device" : sessionLabel(browser, os);
              return (
                <li key={session.id} className="flex items-center gap-3 px-4 py-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/12 text-accent">
                    <DeviceGlyph />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-[14px] font-medium text-ink">{title}</span>
                      {session.isCurrent && (
                        <span className="rounded-md bg-online/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-online">
                          <Trans text={"Active now"} />
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-xs text-fog">
                      {formatDate(new Date(session.createdAt))}
                      {session.ipAddress ? ` · ${session.ipAddress}` : ""}
                    </span>
                  </span>
                  {!session.isCurrent && (
                    <button
                      onClick={() => tryRevoke(session)}
                      disabled={revoke.isPending}
                      className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                        confirmId === session.id
                          ? "bg-danger text-white hover:bg-danger/90"
                          : "text-danger hover:bg-danger/12"
                      }`}
                    >
                      {confirmId === session.id ? localizedUi("Confirm?") : "Sign out"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {sessions.length > 0 && current && (
        <button
          onClick={tryRevokeOthers}
          disabled={revokeOthers.isPending}
          className={`mt-3 w-full rounded-xl py-2.5 text-[14px] font-semibold transition-colors disabled:opacity-50 ${
            confirmAll
              ? "bg-danger text-white hover:bg-danger/90"
              : "border border-danger/40 text-danger hover:bg-danger/10"
          }`}
        >
          {revokeOthers.isPending
            ? localizedUi("Signing out…")
            : confirmAll
              ? localizedUi("Confirm — sign out everywhere else?")
              : localizedUi("Log out everywhere else")}
        </button>
      )}
    </section>
  );
}

// ── helpers ─────────────────────────────────────────────────────────────────
function formatDate(d: Date): string {
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function describeDevice(ua: string | null): { os: string; browser: string } {
  const raw = ua ?? "";
  let browser = "Browser";
  let os = "Unknown device";

  const lower = raw.toLowerCase();
  if (lower.includes("edg/")) browser = "Edge";
  else if (lower.includes("chrome/")) browser = "Chrome";
  else if (lower.includes("safari/") && !lower.includes("chrome/")) browser = "Safari";
  else if (lower.includes("firefox/")) browser = "Firefox";
  else if (lower.includes("opera/") || lower.includes("opr/")) browser = "Opera";

  if (lower.includes("windows")) os = "Windows";
  else if (lower.includes("android")) os = "Android";
  else if (lower.includes("iphone") || lower.includes("ipad") || lower.includes("ios")) os = "iOS";
  else if (lower.includes("mac os") || lower.includes("macintosh")) os = "macOS";
  else if (lower.includes("linux")) os = "Linux";

  return { os, browser };
}

function sessionLabel(browser: string, os: string): string {
  if (browser !== "Browser") return `${browser} · ${os}`;
  return os !== "Unknown device" ? os : "Other device";
}

function DeviceGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6" y="2" width="12" height="20" rx="2" />
      <path d="M12 18h.01" />
    </svg>
  );
}

// ── Login history ────────────────────────────────────────────────────────────
function LoginHistorySection() {
  const { data, isLoading, isError, refetch } = useLoginHistory();
  const events = data ?? [];

  return (
    <section className="mb-5">
      <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">
        <Trans text={"Login history"} />
      </h3>
      <div className="overflow-hidden rounded-2xl border border-line/60 bg-panel-2/80">
        {isLoading ? (
          <div className="px-4 py-6 text-center text-sm text-fog"><Trans text={"Loading history…"} /></div>
        ) : isError ? (
          <div className="px-4 py-6 text-center text-sm text-fog">
            <Trans text={"Couldn't load your history."} />{" "}
            <button onClick={() => refetch()} className="text-accent underline"><Trans text={"Retry"} /></button>
          </div>
        ) : events.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-fog">
            <Trans text={"No sign-ins recorded yet."} />
          </div>
        ) : (
          <ul className="divide-y divide-line/60">
            {events.map((e) => {
              const { os, browser } = describeDevice(e.userAgent);
              return (
                <li key={e.id} className="flex items-center gap-3 px-4 py-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/12 text-accent">
                    <HistoryGlyph />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium text-ink">
                      {methodLabel(e.method)} · {sessionLabel(browser, os)}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-fog">
                      {formatDate(new Date(e.createdAt))}
                      {e.ipAddress ? ` · ${e.ipAddress}` : ""}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function methodLabel(method: string): string {
  if (method === "register") return "Account created";
  return "Signed in";
}

// ── Delete account ───────────────────────────────────────────────────────────
function DeleteAccountSection() {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const { data: me } = useMe();
  const del = useDeleteAccount();
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [arm, setArm] = useState(false);

  const emailMatches = confirm.trim().toLowerCase() === (me?.email ?? "").toLowerCase();
  const canDelete = del.isPending ? false : emailMatches && password.length > 0;

  const doDelete = () => {
    if (!me) return;
    del.mutate(
      { confirmation: confirm, password },
      {
        // The account is gone; so must be everything this tab knew about it.
        onSuccess: () => signOutAndLeave(),
        onError: (err) => {
          setArm(false);
          toast.error((err as Error)?.message || "Couldn't delete your account");
        },
      }
    );
  };

  return (
    <section className="mb-2">
      <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-danger">
        <Trans text={"Danger zone"} />
      </h3>
      <div className="overflow-hidden rounded-2xl border border-danger/30 bg-panel-2">
        <div className="p-4">
          {!arm ? (
            <button
              onClick={() => setArm(true)}
              className="w-full rounded-xl border border-danger/40 py-2.5 text-[14px] font-semibold text-danger transition-colors hover:bg-danger/10"
            >
              <Trans text={"Delete my account"} />
            </button>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-mist">
                <PersianText text={"This permanently deletes your account and data. Type your email"} />{" "}
                <span className="font-semibold text-ink">{me?.email}</span> <PersianText text={"and enter your password to confirm."} />
              </p>
              <input
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder={translateStaticLabel("Your email")}
                autoComplete="off"
                className="mc-input"
              />
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value.slice(0, PASSWORD_MAX_LENGTH))}
                  placeholder={translateStaticLabel("Your password")}
                  autoComplete="current-password"
                  className="mc-input pe-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? localizedUi("Hide password") : localizedUi("Show password")}
                  className="absolute inset-y-0 end-3 my-auto flex h-6 w-6 items-center justify-center text-mist hover:text-ink"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    {showPassword ? (
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22" />
                    ) : (
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" />
                    )}
                    {!showPassword && <circle cx="12" cy="12" r="3" />}
                  </svg>
                </button>
              </div>
              {!emailMatches && confirm.length > 0 && (
                <p className="text-xs text-danger"><PersianText text={"Email doesn't match your account."} /></p>
              )}
              <div className="flex gap-2">
                <button
                  onClick={() => setArm(false)}
                  disabled={del.isPending}
                  className="flex-1 rounded-xl py-2 text-sm text-mist transition-colors hover:bg-hover-2 disabled:opacity-50"
                >
                  <Trans text={"Cancel"} />
                </button>
                <button
                  onClick={doDelete}
                  disabled={!canDelete}
                  className="flex-1 rounded-xl bg-danger py-2 text-sm font-semibold text-white transition-colors hover:bg-danger/90 disabled:opacity-50"
                >
                  {del.isPending ? localizedUi("Deleting…") : localizedUi("Delete permanently")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function HistoryGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </svg>
  );
}

// ── Two-step recovery codes ──────────────────────────────────────────────────
/**
 * Codes are minted here and nowhere else, because this is the only moment they
 * can be shown: the server keeps only an HMAC of each one, so there is no
 * "reveal them again later" — a settings page that could would mean the table
 * stores plaintext, and a plaintext list of ten codes is a second password
 * database, one that is weaker than the passcode it replaces.
 *
 * So: the count is live, the codes are shown once per regeneration, and the user
 * is told plainly that generating a new set invalidates the old one.
 */
function RecoveryCodesSection() {
  const localizedUi = useUiText();
  const { data: me } = useMe();
  const enabled = !!me?.twoStepEnabled;
  const status = useRecoveryCodes(enabled);
  const regenerate = useRegenerateRecoveryCodes();
  const [revealed, setRevealed] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);

  if (!enabled) return null;

  const unused = status.data?.unused ?? 0;
  const total = status.data?.total ?? 10;

  const generate = async () => {
    const result = await regenerate.mutateAsync();
    setRevealed(result.codes);
    setCopied(false);
  };

  const copyAll = async () => {
    if (!revealed) return;
    try {
      await navigator.clipboard.writeText(revealed.join("\n"));
      setCopied(true);
    } catch {
      // A browser that blocks the clipboard (http, or permission denied) is not
      // a reason to lose the codes — they can always be selected by hand.
      setCopied(false);
    }
  };

  return (
    <section className="mt-5 border-t border-line pt-5">
      <h3 className="text-[13px] font-semibold uppercase tracking-wide text-mist"><Trans text={"Recovery codes"} /></h3>
      <p className="mt-1 text-[13px] leading-snug text-mist">
        <PersianText text={"Ten single-use codes for the day you cannot unlock MatChat. Store them somewhere that is not this account — a password manager vault, a printed card."} />
      </p>

      {revealed ? (
        <>
          <div className="mt-3 grid grid-cols-2 gap-1.5 rounded-xl border border-line bg-canvas p-3 font-mono text-[13px] text-ink">
            {revealed.map((code) => (
              <span key={code}>{code}</span>
            ))}
          </div>
          <p className="mt-2 text-[12px] leading-snug text-danger">
            <PersianText text={"These replace every code you had before. Copy them now — they will not be shown again."} />
          </p>
          <button
            onClick={copyAll}
            className="mt-3 rounded-xl border border-line px-3 py-2 text-[13px] font-semibold text-ink transition-colors hover:bg-hover-2"
          >
            {copied ? localizedUi("Copied") : localizedUi("Copy all 10")}
          </button>
        </>
      ) : (
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className={`text-[13px] ${unused === 0 ? "text-danger" : "text-ink"}`}>
            {unused === 0
              ? localizedUi("No unused codes left — generate a new set")
              : `${unused} of ${total} unused`}
          </span>
          <button
            onClick={generate}
            disabled={regenerate.isPending}
            className="rounded-xl border border-line px-3 py-2 text-[13px] font-semibold text-ink transition-colors hover:bg-hover-2 disabled:opacity-50"
          >
            {regenerate.isPending ? localizedUi("Generating…") : unused === 0 ? localizedUi("Generate codes") : localizedUi("Generate new set")}
          </button>
        </div>
      )}
    </section>
  );
}
