"use client";
import React from "react";
import { useMe, useUpdateSettings } from "@/lib/chat-queries";
import { userLabel } from "@/lib/chat-format";
import { DEFAULT_PRIVACY, PRIVACY_LABELS, type PrivacyScope } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";

/**
 * Settings — privacy, notifications and account.
 *
 * Privacy preferences are enforced server-side (a "nobody"/"contacts" last-seen
 * scope hides your presence from people who shouldn't see it), so toggling here
 * actually changes what other users are shown.
 */
export function SettingsModal({
  open,
  onClose,
  onOpenEditProfile,
  onOpenSecurity,
}: {
  open: boolean;
  onClose: () => void;
  onOpenEditProfile?: () => void;
  onOpenSecurity?: () => void;
}) {
  const { data: me } = useMe();
  const update = useUpdateSettings();

  const privacy = me?.privacy ?? DEFAULT_PRIVACY;
  const notifications = me?.notificationsEnabled ?? true;

  const change = (fields: Parameters<typeof update.mutate>[0]) => {
    update.mutate(fields, {
      onError: () => {
        /* optimistic cache is rolled back by the mutation hook */
      },
    });
  };

  return (
    <Modal open={open} onClose={onClose} size="sm">
      <div className="flex max-h-[82vh] flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-[16px] font-bold text-ink">Settings</h2>
          <button
            onClick={onClose}
            aria-label="Close settings"
            className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink"
          >
            <XGlyph />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {/* Account */}
          <section className="mb-5">
            <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">
              Account
            </h3>
            {onOpenEditProfile && (
              <button
                onClick={onOpenEditProfile}
                className="flex w-full items-center gap-3 rounded-2xl border border-line bg-panel-2 px-3 py-3 text-left transition-colors hover:bg-white/[0.04]"
              >
                <Avatar label={me ? userLabel(me) : "me"} src={me?.image} size={48} online={me?.isOnline} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold text-ink">
                    {me ? userLabel(me) : "…"}
                  </span>
                  <span className="block truncate text-[13px] text-accent">
                    {me ? `@${me.username}` : ""}
                  </span>
                </span>
                <ChevronGlyph />
              </button>
            )}
          </section>

          {/* Privacy & Security */}
          <section className="mb-5">
            <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">
              Privacy & security
            </h3>
            <div className="overflow-hidden rounded-2xl border border-line bg-panel-2">
              <div className="px-4 py-3">
                <div className="text-[14px] font-medium text-ink">Last seen & online</div>
                <p className="mt-0.5 text-[13px] leading-snug text-mist">
                  Who can see when you were last online and your online status.
                </p>
                <div className="mt-3 grid grid-cols-3 gap-1 rounded-xl bg-black/20 p-1">
                  {(["everyone", "contacts", "nobody"] as PrivacyScope[]).map((scope) => (
                    <button
                      key={scope}
                      onClick={() => change({ lastSeen: scope })}
                      aria-pressed={privacy.lastSeen === scope}
                      className={`rounded-lg px-2 py-1.5 text-[13px] font-medium transition-colors ${
                        privacy.lastSeen === scope
                          ? "bg-accent text-white shadow"
                          : "text-mist hover:text-ink"
                      }`}
                    >
                      {PRIVACY_LABELS[scope]}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-xs text-fog">{privacyHint(privacy.lastSeen)}</p>
              </div>

              <div className="border-t border-line/60 px-4 py-3">
                <ToggleRow
                  title="Read receipts"
                  description="Let people you message see when you've read their messages."
                  checked={privacy.readReceipts}
                  onChange={(v) => change({ readReceipts: v })}
                />
              </div>

              {onOpenSecurity && (
                <div className="border-t border-line/60 px-2 py-1">
                  <button
                    onClick={onOpenSecurity}
                    className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-white/[0.04]"
                  >
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
                      <ShieldGlyph />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-medium text-ink">Password & sessions</span>
                      <span className="block text-xs text-fog">Change password, manage active devices</span>
                    </span>
                    <ChevronGlyph />
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Notifications */}
          <section className="mb-5">
            <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">
              Notifications
            </h3>
            <div className="rounded-2xl border border-line bg-panel-2 px-4 py-3">
              <ToggleRow
                title="Notifications"
                description="Receive notifications for new messages."
                checked={notifications}
                onChange={(v) => change({ notificationsEnabled: v })}
              />
            </div>
          </section>

          {/* Roadmap note (only 2FA remains deferred) */}
          <p className="px-1 text-xs leading-relaxed text-fog">
            🔒 Two-step verification (2FA) is coming in a future update. Password changes
            and active-session management are available above.
          </p>
        </div>
      </div>
    </Modal>
  );
}

function privacyHint(scope: PrivacyScope): string {
  switch (scope) {
    case "everyone":
      return "Any MatChat user who finds you can see your last-seen and online status.";
    case "contacts":
      return "Only people you've messaged can see your activity. Everyone else sees no presence.";
    case "nobody":
      return "No one can see when you're online or your last-seen time.";
  }
}

function ToggleRow({
  title,
  description,
  checked,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium text-ink">{title}</div>
        <p className="mt-0.5 text-[13px] leading-snug text-mist">{description}</p>
      </div>
      <button
        onClick={() => onChange(!checked)}
        role="switch"
        aria-checked={checked}
        aria-label={title}
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
          checked ? "bg-accent" : "bg-white/[0.12]"
        }`}
      >
        <span
          className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${
            checked ? "left-[22px]" : "left-0.5"
          }`}
        />
      </button>
    </div>
  );
}

function XGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
function ChevronGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-fog">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}
function ShieldGlyph() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}
