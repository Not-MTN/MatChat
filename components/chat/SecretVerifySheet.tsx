"use client";
import { useFormat, useT as useUiText, type UiFormat } from "@/lib/i18n";
import { Trans as PersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { IconButton } from "@/components/ui/IconButton";
import { useSecretIdentity, useTrustSecretIdentity } from "@/lib/chat-queries";
import { setThisDeviceLabel, thisDeviceLabel } from "@/lib/secret-device";
import { republishSecretKeyLabel } from "@/lib/secret-chat";
import { SAFETY_NUMBER_DIGITS, formatSafetyNumber } from "@/lib/secret-fingerprint";
import { Spinner, XMini } from "./icons";
import { SecretVerifyQr } from "./SecretVerifyQr";

/**
 * "Verify identity" — the screen that answers the one question encryption cannot:
 * is the key on the other end actually theirs?
 *
 * Two 60-digit numbers are shown side by side:
 *
 *   • the number THIS device derives from the keys it holds, and
 *   • the number the server derived from the two keys it published for the chat.
 *
 * When they agree, the two sides of the conversation are working from the same
 * pair of keys. When they do not, something is wrong with the key material — and
 * the screen says, out loud, that the chat may be intercepted. Neither number is
 * proof that the keys belong to the person you think they do: only reading the
 * digits to each other over a channel you already trust does that, which is what
 * the sheet asks for. Pressing "trust" pins the number on this device, so a key
 * that changes later is reported instead of quietly accepted.
 *
 * Nothing in here leaves the device. Both numbers are derived from public keys,
 * and the pin is written to this browser's storage only.
 */
export function SecretVerifySheet({
  open,
  onClose,
  chatId,
  peerName,
}: {
  open: boolean;
  onClose: () => void;
  chatId: string;
  peerName: string;
}) {
  /*
   * The contents are their own component, and that is deliberate. A closed Modal
   * renders nothing, so everything inside it MOUNTS when the sheet opens — which
   * is the only moment React Query will honour "always read this again". When the
   * identity hook lived out here, in a component that is mounted for as long as
   * the chat is, opening the sheet was a change of query key rather than a mount,
   * and a number read a minute ago was shown as it stood.
   */
  return (
    <Modal open={open} onClose={onClose} size="md">
      <SecretVerifyContent onClose={onClose} chatId={chatId} peerName={peerName} />
    </Modal>
  );
}

function SecretVerifyContent({
  onClose,
  chatId,
  peerName,
}: {
  onClose: () => void;
  chatId: string;
  peerName: string;
}) {
  const localizedUi = useUiText();
  const fmt = useFormat();
  // `fresh`: the numbers on this screen are about to be compared with another
  // person's, so they are read again every time it opens (see useSecretIdentity).
  // Until that read has come back the numbers are not shown at all: a cached one
  // would be on screen — and in the QR code — for exactly as long as it takes
  // somebody to point a camera at it.
  const { data, isLoading, isFetchedAfterMount, refetch } = useSecretIdentity(chatId, true, { fresh: true });
  const trust = useTrustSecretIdentity(chatId);
  /*
   * Naming this device. The auto-guess ("Chrome on Linux") is the same string on
   * every machine a person owns that runs that browser, so a verification list
   * full of it is a list nobody can act on — and acting on it is the whole point of
   * this screen. The name is what the other person reads when deciding which
   * device to verify.
   */
  const [label, setLabel] = useState(() => thisDeviceLabel());
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);

  const saveLabel = async () => {
    // An unchanged name is not a save. Writing it anyway would post to every secret
    // chat this device is in and report "Saved." for a change that never happened,
    // and the other person would see a device flicker for no reason.
    if (draft.trim() === label) {
      setEditing(false);
      setSaveNote(null);
      return;
    }
    setSaving(true);
    setSaveNote(null);
    setThisDeviceLabel(draft);
    setLabel(thisDeviceLabel());
    setEditing(false);
    // The label lives in a per-chat row on the server, so this is one write per
    // secret chat, not one. Chats that fail are reported rather than dropped: a
    // rename that half-applied and claimed success would leave the other person
    // looking at two names for the same machine with no way to reconcile them.
    const { ok, failed } = await republishSecretKeyLabel();
    setSaving(false);
    setSaveNote(
      failed.length === 0
        ? "Saved."
        : `Saved on ${ok}, but ${failed.length} chat${failed.length === 1 ? "" : "s"} could not be reached — reopen them to finish.`
    );
    void refetch();
  };

  const mine = data?.mine ?? null;
  const relayed = data?.relayed ?? null;
  const mismatch = data?.state === "mismatch";
  const match = data?.state === "match";

  return (
    <div className="p-4">
      <div className="mb-3 flex items-start gap-2">
        <h2 className="flex-1 text-sm font-semibold text-ink"><PersianText text={"Verify identity"} /></h2>
        <IconButton label="Close" onClick={onClose}>
          <XMini />
        </IconButton>
      </div>

      <p className="mb-4 text-[13px] leading-snug text-mist">
        <PersianText text={"Compare these"} /> {SAFETY_NUMBER_DIGITS} <PersianText text={"digits with"} /> {peerName} <PersianText text={"somewhere you both already trust — a call, or in person. Matching numbers help verify who you are talking to."} />
      </p>
      <p className="mb-4 rounded-lg border border-line p-3 text-[12px] leading-snug text-mist">
        <PersianText text="Secret chat has not had an independent security review. If your stored device keys are compromised, older messages may also be at risk. Keep your encrypted key backup and its password safe; lost keys cannot be recovered by the server." />
      </p>

          <div className="mb-3 rounded-xl border border-line/60 bg-pop/80 p-3">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                <span className="text-mist"><PersianText text={"This device is called"} /> </span>
                <span className="font-semibold" data-device-label="">
                  {label}
                </span>
              </span>
              {editing ? null : (
                <button
                  type="button"
                  onClick={() => {
                    setDraft(label);
                    setEditing(true);
                    setSaveNote(null);
                  }}
                  className="shrink-0 rounded-full border border-line px-2 py-1 text-[11px] font-semibold text-mist transition hover:text-ink"
                  data-device-rename=""
                >
                  <PersianText text={"Rename"} />
                </button>
              )}
            </div>
            {editing ? (
              <div className="mt-2 flex items-center gap-2">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  maxLength={60}
                  placeholder="Kitchen laptop"
                  autoFocus
                  className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-2 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                  data-device-name-input=""
                />
                <button
                  type="button"
                  onClick={() => void saveLabel()}
                  disabled={saving || draft.trim().length === 0}
                  className="shrink-0 rounded-full bg-accent px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                  data-device-name-save=""
                >
                  {saving ? localizedUi("Saving…") : "Save"}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="shrink-0 rounded-full border border-line px-2 py-1 text-[11px] text-mist hover:text-ink"
                >
                  <PersianText text={"Cancel"} />
                </button>
              </div>
            ) : null}
            <p className="mt-1.5 text-[11px] leading-snug text-mist">
              {peerName} sees this name when deciding which of your devices to
              verify. Saving an empty name goes back to guessing one.
              {saveNote ? <span className="ms-1 text-ink">{saveNote}</span> : null}
            </p>
          </div>

      {isLoading || !data || !isFetchedAfterMount ? (
        <div className="flex items-center justify-center py-8 text-mist">
          <Spinner />
        </div>
      ) : !mine || !relayed ? (
        <p className="rounded-xl border border-line/60 bg-pop/80 p-3 text-[13px] text-mist">
          <PersianText text={"A safety number needs both keys."} /> {peerName} has not shared theirs on this
          device yet — this screen fills in as soon as they do.
        </p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <NumberHalf
              label="On this device"
              hint="derived from the keys this browser holds"
              groups={mine.groups}
            />
            <NumberHalf
              label={`On record for this chat`}
              hint="derived from the two published keys"
              groups={relayed.groups}
            />
          </div>

          {/*
            One row per device they have, each with its own number. A pin is a
            claim about a specific key pair, so trusting their phone must not
            mark their laptop trusted — a laptop whose number nobody ever read
            is exactly the one that should still be asking.
          */}
          {(data.devices ?? []).length > 1 ? (
            <section className="mt-3 rounded-xl border border-line/60 bg-pop/80 p-3">
              <h3 className="text-[12px] font-semibold text-ink">
                {peerName}&apos;s devices
              </h3>
              <p className="mb-2 text-[11px] text-mist">
                <PersianText text={"Each one is verified on its own."} />
              </p>
              <ul className="space-y-1.5">
                {(data.devices ?? []).map((d) => (
                  <li key={d.deviceId || "legacy"} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                      {d.deviceLabel || localizedUi("A device")}
                      {d.deviceId === data.peerDeviceId ? (
                        <span className="ms-1 text-[11px] text-mist">· in use now</span>
                      ) : null}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-mist">
                      {formatSafetyNumber(d.digits).slice(0, 11)}…
                    </span>
                    <button
                      type="button"
                      onClick={() => trust.mutate(d.deviceId)}
                      disabled={trust.isPending}
                      className="shrink-0 rounded-full border border-line px-2 py-1 text-[11px] font-semibold text-mist transition hover:text-ink disabled:opacity-50"
                    >
                      <PersianText text={"Verify"} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <SecretVerifyQr
            chatId={chatId}
            digits={mine.digits}
            peerName={peerName}
            onMatch={() => {
              // A matching scan is the comparison the button below asks for, so
              // it pins the number the same way — but only on a match. A
              // mismatch or a code from another chat pins nothing.
              if (!trust.isPending) trust.mutate(undefined);
            }}
          />

          {data.changed && (
            <p
              role="alert"
              className="mt-3 rounded-xl border border-danger/40 bg-danger/10 p-3 text-[13px] font-medium text-danger"
            >
              <PersianText text={"The number you verified on"} /> {shortDate(data.trusted?.trustedAt, fmt)} <PersianText text={"is no longer the number this chat uses."} /> {peerName} <PersianText text={"may have moved to a new device — or someone may be intercepting. Check it again before trusting this chat."} />
            </p>
          )}

          {mismatch && (
            <p
              role="alert"
              className="mt-3 rounded-xl border border-danger/40 bg-danger/10 p-3 text-[13px] font-medium text-danger"
            >
              <PersianText text={"These numbers do not match. This chat may be intercepted — do not send anything sensitive in it until you have found out why."} />
            </p>
          )}

          {match && !data.changed && (
            <p
              role="status"
              className="mt-3 rounded-xl border border-line bg-pop/60 p-3 text-[13px] text-ink"
            >
              <span className="font-semibold"><PersianText text={"These numbers match."} /></span>{" "}
              <span className="text-mist">
                <PersianText text={"Both halves of this chat are working from the same pair of keys."} />
                {data.verified
                  ? ` You trusted this number on ${shortDate(data.trusted?.trustedAt, fmt)}.`
                  : " Compare them out of band, then trust the number below."}
              </span>
            </p>
          )}

          <div className="mt-4 flex items-center gap-2">
            {data.verified && !data.changed ? (
              <p className="flex-1 text-[12px] text-online">
                <PersianText text={"Verified on this device"} />{shortDate(data.trusted?.trustedAt, fmt) ? ` on ${shortDate(data.trusted?.trustedAt, fmt)}` : ""}.
              </p>
            ) : (
              <button
                type="button"
                disabled={trust.isPending || mismatch}
                onClick={() => trust.mutate(undefined)}
                className="flex-1 rounded-full bg-gradient-to-r from-accent to-accent-strong px-4 py-2 text-[13px] font-semibold text-white shadow-md transition-colors hover:shadow-lg disabled:opacity-50"
              >
                {trust.isPending ? localizedUi("Trusting…") : localizedUi("We compared them — trust this number")}
              </button>
            )}
            <button
              type="button"
              onClick={() => void refetch()}
              className="rounded-full border border-line px-4 py-2 text-[13px] font-semibold text-mist transition hover:text-ink"
            >
              <PersianText text={"Re-check"} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** One half of the comparison: a label, and the 12 groups as a readable grid. */
function NumberHalf({ label, hint, groups }: { label: string; hint: string; groups: string[] }) {
  return (
    <section className="rounded-xl border border-line/60 bg-pop/80 p-3">
      <h3 className="text-[12px] font-semibold text-ink">{label}</h3>
      <p className="mb-2 text-[11px] text-mist">{hint}</p>
      <p className="font-mono text-[13px] leading-relaxed tracking-[0.14em] text-ink">
        {formatSafetyNumber(groups.join(""))}
      </p>
    </section>
  );
}

function shortDate(iso: string | null | undefined, fmt: UiFormat): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return fmt.day(d);
}
