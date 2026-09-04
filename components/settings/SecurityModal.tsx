"use client";
import React, { useState } from "react";
import { toast } from "sonner";
import {
  useChangePassword,
  useRevokeOtherSessions,
  useRevokeSession,
  useSessions,
} from "@/lib/chat-queries";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/validation";
import type { ActiveSession } from "@/lib/chat-format";
import { Modal } from "@/components/ui/Modal";

/**
 * Security — change password and manage active sessions ("log out everywhere").
 *
 * Password changes require the current password and go through Better Auth, so
 * the new credential is hashed with the same code path used at sign-up. Session
 * listing/revocation reads the real DB session table, never the client cookie.
 */
export function SecurityModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} size="sm">
      <div className="flex max-h-[84vh] flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-[16px] font-bold text-ink">Security</h2>
          <button
            onClick={onClose}
            aria-label="Close security"
            className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          <ChangePasswordSection />
          <ActiveSessionsSection />
        </div>
      </div>
    </Modal>
  );
}

// ── Change password ──────────────────────────────────────────────────────────
function ChangePasswordSection() {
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
        Change password
      </h3>
      <div className="rounded-2xl border border-line bg-panel-2 p-4">
        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-mist">Current password</span>
            <input
              type={type}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
              className="mc-input"
              placeholder="Your current password"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs font-medium text-mist">New password</span>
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
            <span className="mb-1 block text-xs font-medium text-mist">Confirm new password</span>
            <input
              type={type}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value.slice(0, PASSWORD_MAX_LENGTH))}
              autoComplete="new-password"
              className="mc-input"
              placeholder="Repeat your new password"
            />
          </label>

          <label className="flex items-center gap-2 text-xs text-mist">
            <input
              type="checkbox"
              checked={show}
              onChange={(e) => setShow(e.target.checked)}
              className="accent-accent"
            />
            Show passwords
          </label>

          <div className="min-h-[18px] text-xs">
            {tooShort && <p className="text-danger">New password is too short.</p>}
            {mismatch && <p className="text-danger">New passwords don&apos;t match.</p>}
            {sameAsCurrent && <p className="text-danger">New password must differ from the current one.</p>}
          </div>

          <button
            onClick={submit}
            disabled={!canSave}
            className="w-full rounded-xl bg-accent py-2.5 text-[15px] font-semibold text-white transition-colors hover:bg-accent-strong active:scale-[0.99] disabled:opacity-50"
          >
            {changePassword.isPending ? "Saving…" : "Save new password"}
          </button>
        </div>
      </div>
    </section>
  );
}

// ── Active sessions ─────────────────────────────────────────────────────────
function ActiveSessionsSection() {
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
        Active sessions
      </h3>

      <div className="overflow-hidden rounded-2xl border border-line bg-panel-2">
        {isLoading ? (
          <div className="px-4 py-6 text-center text-sm text-fog">Loading sessions…</div>
        ) : isError ? (
          <div className="px-4 py-6 text-center text-sm text-fog">
            Couldn&apos;t load your sessions.{" "}
            <button onClick={() => refetch()} className="text-accent underline">
              Retry
            </button>
          </div>
        ) : sessions.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-fog">No active sessions.</div>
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
                          Active now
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
                      {confirmId === session.id ? "Confirm?" : "Sign out"}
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
            ? "Signing out…"
            : confirmAll
              ? "Confirm — sign out everywhere else?"
              : "Log out everywhere else"}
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
