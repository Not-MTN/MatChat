"use client";
import { useT as useUiText } from "@/lib/i18n";
import { LineSkeletonList } from "@/components/ui/RowSkeleton";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { toastBad, toastOk } from "@/lib/ui-toast";
import { formatWhen, userLabel } from "@/lib/chat-format";
import { useMe } from "@/lib/chat-queries";
import {
  useFeatureFlags,
  useGrantStaffRole,
  useSetFeatureFlag,
  useSetStaffNickname,
  useStaff,
  type StaffRow,
} from "@/lib/staff";
import {
  can,
  capabilitiesFor,
  VERIFIED_ROLE,
  normalizeRole,
  ROLE_HINTS,
  ROLE_LABELS,
  PLATFORM_ROLES,
  STAFF_NICKNAME_MAX,
  type PlatformRole,
} from "@/lib/platform-roles";
import { VerifiedTick } from "@/components/ui/VerifiedTick";
import { OpsSection } from "@/components/admin/OpsSection";
import { ModerationSection } from "@/components/settings/ModerationSection";
import { useOverlayBack } from "@/components/use-back-navigation";
import { useEscapeClose } from "@/components/use-escape-close";

/**
 * Who holds platform power, and the only UI for changing it.
 *
 * ── WHO SEES WHAT ────────────────────────────────────────────────────────────
 *   member   renders nothing and issues no request. A 403 is a correct answer but
 *            a bad experience, and a hidden panel that still fetches is a probe.
 *   admin    the roster and the log, read-only, plus the reason why: an account
 *            that can hand out roles can re-appoint itself after being demoted, so
 *            `platform.grant` stops at the owner. That sentence is shown rather
 *            than implied — an admin who cannot find the button should learn the
 *            rule, not assume a bug.
 *   owner    the grant form.
 *
 * ── WHY THE FORM IS HANDLE-FIRST ─────────────────────────────────────────────
 * You type `@mira`, not a UUID, because the server resolves the person from the
 * handle (see findByUsername in lib/permissions.ts). It is also why an operator
 * can check they picked the right person: the resolution is shown before and after
 * the write, and a renamed account fails loudly instead of landing on whoever now
 * holds the old id.
 *
 * ── WHY EVERY REFUSAL IS SHOWN VERBATIM ─────────────────────────────────────
 * The server's reasons ("you cannot change your own role", "that account is the
 * only owner") are the guardrails, so surfacing them exactly is the difference
 * between an operator understanding the model and filing a bug about a dead button.
 */
export function StaffPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const me = useMe();
  const myRole = normalizeRole(me.data?.role);
  const canRead = can(myRole, "staff.read");
  const canGrant = can(myRole, "platform.grant");
  // 5.13 — reading the list needs `staff.read` (which is how we got here at all);
  // throwing a switch needs its own rung, so an admin who can look but not touch
  // sees the real state instead of an empty panel.
  const canFlipFlags = can(myRole, "flags.write");

  // Gated on the caller's own role, so a member never fires a request that can
  // only be refused. This is also why nothing below re-checks `canRead` — the
  // early return IS the check, and the server still enforces it independently.
  const roster = useStaff(open && canRead);
  const flags = useFeatureFlags(open && canRead);
  const grant = useGrantStaffRole();
  const setNickname = useSetStaffNickname();
  const setFlag = useSetFeatureFlag();

  const [handle, setHandle] = useState("");
  const [role, setRole] = useState<PlatformRole>("curator");
  const [note, setNote] = useState("");

  /*
   * One history entry while the panel is actually on screen, so the system back
   * button closes it instead of leaving the app. This is the one full-screen
   * overlay in the app that does not render a <Modal> (it has its own backdrop
   * and a higher z-index), so it claims its own entry rather than inheriting
   * one. Gated on `canRead` to match the early return below: an entry claimed
   * for a panel that never rendered is a press the user has to spend twice.
   */
  useOverlayBack(open && canRead, onClose);
  useEscapeClose(open && canRead, onClose);

  if (!open || !canRead) return null;

  const staff = roster.data?.staff ?? [];
  const log = roster.data?.log ?? [];
  const target = handle.trim().replace(/^@+/, "");

  const submit = async (next: PlatformRole) => {
    if (!target) return;
    try {
      const res = await grant.mutateAsync({
        username: target,
        role: next,
        note: note.trim() || undefined,
      });
      const who = `@${target}`;
      toastOk(
        res.changed
          ? next === "member"
            ? `Revoked ${who}'s platform role.`
            : `${who} is now ${ROLE_LABELS[next].toLowerCase()}.`
          : `${who} already held that role.`
      );
      if (next !== "member") {
        setHandle("");
        setNote("");
      }
    } catch (err) {
      // The server's own sentence, not a generic "something went wrong": every
      // refusal here is a rule the operator needs to read.
      toastBad((err as Error)?.message || "Couldn't change that role.");
    }
  };

  return (
    <div className="fixed inset-0 z-[60]" data-staff-panel="">
      <div
        className="mc-backdrop fade-in absolute inset-0 backdrop-blur-[2px]"
        onClick={onClose}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClose();
          }
        }}
        role="presentation"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={translateStaticLabel("Staff and permissions")}
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-3xl border border-line bg-pop shadow-modal sm:bottom-auto sm:top-1/2 sm:max-h-[min(760px,90vh)] sm:-translate-y-1/2 sm:rounded-3xl"
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="min-w-0 flex-1 text-[15px] font-bold text-ink"><PersianText text={"Staff & permissions"} /></h2>
          <span className="rounded-full bg-inset px-2 py-0.5 text-[11px] font-semibold text-mist">
            <PersianText text={"You:"} /> {ROLE_LABELS[myRole]}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-mist transition-colors hover:bg-hover hover:text-ink"
          >
            <PersianText text={"Close"} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {!canGrant ? (
            <p className="mb-3 rounded-xl bg-inset px-3 py-2 text-[12px] leading-relaxed text-mist">
              <PersianText text={"Admins see the roster but cannot change it — only the owner can grant or revoke roles, so a single compromised admin can’t re-appoint itself."} />
            </p>
          ) : null}

          {canGrant ? (
            <section className="mb-4" data-grant-form="">
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-fog">
                <PersianText text={"Give someone a role"} />
              </h3>
              <label className="mb-2 block">
                <span className="mb-1 block text-[11px] font-semibold text-mist"><PersianText text={"Their @handle"} /></span>
                <input
                  className="mc-input w-full text-[13px]"
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                  placeholder="@username"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  data-grant-handle=""
                />
              </label>
              <div className="mb-2 flex flex-wrap gap-1.5">
                {(["curator", "admin", "owner"] as PlatformRole[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRole(r)}
                    aria-pressed={role === r}
                    aria-label={ROLE_LABELS[r]}
                    data-grant-role={r}
                    className={`rounded-full px-3 py-1.5 text-[12px] font-bold transition-colors ${
                      role === r ? "bg-accent text-white" : "bg-inset text-mist hover:bg-hover hover:text-ink"
                    }`}
                  >
                    {ROLE_LABELS[r]}
                  </button>
                ))}
              </div>
              <p className="mb-2 text-[11px] leading-relaxed text-fog">{ROLE_HINTS[role]}</p>
              <label className="mb-2 block">
                <span className="mb-1 block text-[11px] font-semibold text-mist">
                  <PersianText text={"Why (optional — goes in the audit log)"} />
                </span>
                <input
                  className="mc-input w-full text-[13px]"
                  value={note}
                  onChange={(e) => setNote(e.target.value.slice(0, 300))}
                  placeholder="e.g. curating the launch catalog"
                  maxLength={300}
                  data-grant-note=""
                />
              </label>
              <button
                type="button"
                disabled={!target || grant.isPending}
                onClick={() => void submit(role)}
                className="h-9 w-full rounded-full bg-accent text-[13px] font-bold text-white transition-opacity disabled:opacity-40"
                data-grant-submit=""
              >
                {grant.isPending ? localizedUi("Saving…") : `Make ${ROLE_LABELS[role].toLowerCase()}`}
              </button>
            </section>
          ) : null}

          <section className="mb-4">
            <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-fog">
              Who has power ({staff.length})
            </h3>
            {roster.isPending ? (
              <LineSkeletonList rows={3} className="px-0" />
            ) : staff.length === 0 ? (
              <p className="text-[12px] text-fog"><PersianText text={"Nobody yet."} /></p>
            ) : (
              <ul className="space-y-1.5">
                {staff.map((row) => (
                  <StaffRowView
                    key={row.id}
                    row={row}
                    canGrant={canGrant}
                    isMe={row.username === me.data?.username}
                    busy={grant.isPending}
                    onSetRole={(next) => void submitFor(row, next)}
                    onSetNickname={(nick) => void setNicknameFor(row, nick)}
                    nicknameBusy={setNickname.isPending}
                  />
                ))}
              </ul>
            )}
          </section>

          {/* 5.11 — the deployment's own health, for the rung that can act on it. */}
          <OpsSection open={open && canRead} />
          <ModerationSection />

          {/*
            5.13 — the flags. Above the ladder and below the roster because it is
            the section an operator reaches for mid-incident: the ladder explains
            who may act, this is where the acting happens.
          */}
          <section className="mb-4" data-feature-flags="">
            <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-fog">
              <PersianText text={"Features"} />
            </h3>
            {!canFlipFlags ? (
              <p className="mb-2 rounded-xl bg-inset px-3 py-2 text-[12px] leading-relaxed text-mist">
                <PersianText text={"You can see the switches but not throw them — turning a feature on or off is reserved for admins."} />
              </p>
            ) : null}
            {flags.isPending ? (
              <LineSkeletonList rows={3} className="px-0" />
            ) : (
              <ul className="space-y-1.5">
                {(flags.data?.flags ?? []).map((f) => (
                  <li
                    key={f.key}
                    className="flex items-start gap-3 rounded-xl bg-inset px-3 py-2"
                    data-feature-row={f.key}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] font-bold text-ink">{f.key}</p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-mist">{f.description}</p>
                      {/* A flag nobody has touched is running on its code
                          default; saying so is the difference between "off" and
                          "off because someone decided that". */}
                      <p className="mt-1 text-[10px] uppercase tracking-wide text-fog">
                        {f.overridden
                          ? `${localizedUi("Set")}${f.updatedAt ? ` · ${formatWhen(f.updatedAt)}` : ""}`
                          : localizedUi("Built-in default")}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={f.enabled}
                      aria-label={`${f.key}: ${f.enabled ? localizedUi("On") : localizedUi("Off")}`}
                      disabled={!canFlipFlags || setFlag.isPending}
                      onClick={() =>
                        void setFlag.mutateAsync({ key: f.key, enabled: !f.enabled }).catch((err) => {
                          toastBad((err as Error)?.message || "Couldn't change that flag.");
                        })
                      }
                      data-feature-switch={f.key}
                      className={`relative mt-0.5 h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
                        f.enabled ? "bg-accent" : "bg-hover-2"
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-[inset-inline-start] ${
                          f.enabled ? "start-[18px]" : "start-0.5"
                        }`}
                      />
                    </button>
                  </li>
                ))}
                {(flags.data?.flags ?? []).length === 0 ? (
                  <li className="text-[12px] text-fog">
                    <PersianText text={"No flags are defined in this build."} />
                  </li>
                ) : null}
              </ul>
            )}
          </section>

          <section className="mb-4">
            <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-fog"><PersianText text={"The ladder"} /></h3>
            <ul className="space-y-1">
              {PLATFORM_ROLES.map((r) => (
                <li key={r} className="text-[11px] leading-relaxed text-mist">
                  <span className="font-bold text-ink">{ROLE_LABELS[r]}</span> — {ROLE_HINTS[r]}
                  {capabilitiesFor(r).length ? (
                    <span className="text-fog"> ({capabilitiesFor(r).join(", ")})</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>

          {log.length > 0 ? (
            <section>
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-fog">
                <PersianText text={"Recent changes"} />
              </h3>
              <ul className="space-y-1">
                {log.slice(0, 12).map((g) => (
                  <li key={g.id} className="text-[11px] leading-relaxed text-fog" data-grant-log-row="">
                    <span className="text-mist">
                      {g.actorUsername ? `@${g.actorUsername}` : "the deployment"}{" "}
                      {g.action === "revoke" ? "revoked" : g.action === "bootstrap" ? "bootstrapped" : "granted"}{" "}
                      <span className="font-semibold text-ink">{ROLE_LABELS[normalizeRole(g.role)]}</span> for{" "}
                      <span className="font-semibold text-ink">@{g.targetUsername}</span>
                    </span>{" "}
                    · {formatWhen(g.createdAt)}
                    {g.note ? <span className="block italic">“{g.note}”</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );

  /** A row's own change/revoke, so the handle the server resolves is the row's. */
  async function submitFor(row: StaffRow, next: PlatformRole) {
    try {
      const res = await grant.mutateAsync({ username: row.username, role: next });
      toastOk(
        res.changed
          ? next === "member"
            ? `Revoked @${row.username}'s role.`
            : `@${row.username} is now ${ROLE_LABELS[next].toLowerCase()}.`
          : `@${row.username} already held that role.`
      );
    } catch (err) {
      toastBad((err as Error)?.message || "Couldn't change that role.");
    }
  }

  /**
   * Nickname writes go through the same row-first pattern as role writes: the
   * handle the server resolves is the one the row shows, never a free-typed id.
   */
  async function setNicknameFor(row: StaffRow, nickname: string) {
    try {
      const res = await setNickname.mutateAsync({ username: row.username, nickname });
      toastOk(
        res.changed
          ? nickname.trim()
            ? `@${row.username} is now credited as “${nickname.trim()}”.`
            : `Cleared @${row.username}'s nickname — their display name is used instead.`
          : "No change — that was already their nickname."
      );
    } catch (err) {
      // The server's sentence: "only the owner…", "already in use", etc.
      toastBad((err as Error)?.message || "Couldn't set that nickname.");
    }
  }
}

/**
 * One staff member. The row's buttons are rendered only for a caller who may use
 * them, and a self-row has no role buttons at all — the server refuses a
 * self-edit, so a button that is guaranteed to fail is a worse interface than no
 * button. Nicknames are the exception to "no self-edits": the server lets staff
 * set their OWN nickname (the owner may set anyone's), so the row offers it to
 * whoever the server would actually accept it from.
 */
function StaffRowView({
  row,
  canGrant,
  isMe,
  busy,
  onSetRole,
  onSetNickname,
  nicknameBusy,
}: {
  row: StaffRow;
  canGrant: boolean;
  isMe: boolean;
  busy: boolean;
  onSetRole: (next: PlatformRole) => void;
  onSetNickname: (nickname: string) => void;
  nicknameBusy: boolean;
}) {
  const [editingNick, setEditingNick] = useState(false);
  const [nick, setNick] = useState(row.nickname ?? "");

  // Mirror the server's rule: anyone may relabel themselves; only the owner may
  // relabel somebody else. (Curators never see this panel — staff.read stops at
  // admin — so "staff may set their own" resolves to admins and the owner here.)
  const canNickname = canGrant || isMe;

  return (
    <li
      className="rounded-xl bg-inset px-3 py-2"
      data-staff-row={row.username}
      data-staff-role={row.role}
    >
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1 truncate text-[13px] font-semibold text-ink">
            {userLabel({ name: row.name, displayName: row.name, username: row.username })}
            {/* The tick comes from the same constant the server query filters on, so
                a badge in this list can never disagree with a badge in a chat. */}
            {row.role === VERIFIED_ROLE ? <VerifiedTick size={13} /> : null}
          </p>
          <p className="truncate text-[11px] text-fog">
            @{row.username} · {ROLE_LABELS[row.role]}
            {row.nickname ? ` · credited as “${row.nickname}”` : ""}
            {row.since ? ` · since ${formatWhen(row.since)}` : ""}
            {row.grantedBy ? ` · by ${row.grantedBy}` : ""}
          </p>
        </div>
        {canGrant && !isMe ? (
          <div className="flex shrink-0 items-center gap-1">
            {row.role !== "curator" ? (
              <MiniButton disabled={busy} onClick={() => onSetRole("curator")} label="Curator" />
            ) : null}
            {row.role !== "admin" ? (
              <MiniButton disabled={busy} onClick={() => onSetRole("admin")} label="Admin" />
            ) : null}
            {row.role !== "owner" ? (
              <MiniButton disabled={busy} onClick={() => onSetRole("owner")} label="Owner" />
            ) : null}
            <MiniButton disabled={busy} onClick={() => onSetRole("member")} label="Remove" danger />
          </div>
        ) : null}
        {isMe ? <span className="shrink-0 text-[11px] font-semibold text-fog">you</span> : null}
        {canNickname ? (
          <MiniButton
            disabled={nicknameBusy}
            onClick={() => {
              setNick(row.nickname ?? "");
              setEditingNick((v) => !v);
            }}
            label="✎ Nickname"
          />
        ) : null}
      </div>
      {editingNick ? (
        <div className="mt-2 border-t border-line pt-2" data-nickname-editor={row.username}>
          <input
            className="mc-input w-full text-[13px]"
            value={nick}
            onChange={(e) => setNick(e.target.value.slice(0, STAFF_NICKNAME_MAX))}
            placeholder="e.g. DJ Lina"
            maxLength={STAFF_NICKNAME_MAX}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            data-nickname-input={row.username}
          />
          <p className="mt-1.5 text-[10px] leading-snug text-fog">
            <PersianText text={"The public credit under songs and playlists they add. Leave empty to use their name instead. Unique across staff,"} /> {STAFF_NICKNAME_MAX} characters max.
          </p>
          <div className="mt-1.5 flex justify-end gap-2">
            <MiniButton onClick={() => setEditingNick(false)} label="Cancel" />
            <button
              type="button"
              disabled={nicknameBusy || nick.trim() === (row.nickname ?? "")}
              onClick={() => {
                onSetNickname(nick);
                setEditingNick(false);
              }}
              className="rounded-full bg-accent px-3 py-1 text-[11px] font-bold text-white transition-opacity disabled:opacity-40"
              data-nickname-save={row.username}
            >
              <PersianText text={"Save"} />
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function MiniButton({
  onClick,
  label,
  disabled,
  danger,
}: {
  onClick: () => void;
  label: string;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full px-2 py-1 text-[11px] font-bold transition-colors disabled:opacity-40 ${
        danger ? "text-danger hover:bg-hover" : "text-mist hover:bg-hover hover:text-ink"
      }`}
    >
      {label}
    </button>
  );
}
