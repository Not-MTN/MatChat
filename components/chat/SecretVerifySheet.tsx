"use client";
import React from "react";
import { Modal } from "@/components/ui/Modal";
import { IconButton } from "@/components/ui/IconButton";
import { useSecretIdentity, useTrustSecretIdentity } from "@/lib/chat-queries";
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
  const { data, isLoading, refetch } = useSecretIdentity(open ? chatId : null);
  const trust = useTrustSecretIdentity(chatId);

  const mine = data?.mine ?? null;
  const relayed = data?.relayed ?? null;
  const mismatch = data?.state === "mismatch";
  const match = data?.state === "match";

  return (
    <Modal open={open} onClose={onClose} size="md">
      <div className="p-4">
        <div className="mb-3 flex items-start gap-2">
          <h2 className="flex-1 text-sm font-semibold text-ink">Verify identity</h2>
          <IconButton label="Close" onClick={onClose}>
            <XMini />
          </IconButton>
        </div>

        <p className="mb-4 text-[13px] leading-snug text-mist">
          Compare these {SAFETY_NUMBER_DIGITS} digits with {peerName} somewhere you both
          already trust — a call, or in person. If they read the same, nobody is reading
          this chat between you.
        </p>

        {isLoading || !data ? (
          <div className="flex items-center justify-center py-8 text-mist">
            <Spinner />
          </div>
        ) : !mine || !relayed ? (
          <p className="rounded-xl border border-line bg-pop/60 p-3 text-[13px] text-mist">
            A safety number needs both keys. {peerName} has not shared theirs on this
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
              <section className="mt-3 rounded-xl border border-line bg-pop/60 p-3">
                <h3 className="text-[12px] font-semibold text-ink">
                  {peerName}&apos;s devices
                </h3>
                <p className="mb-2 text-[11px] text-mist">
                  Each one is verified on its own.
                </p>
                <ul className="space-y-1.5">
                  {(data.devices ?? []).map((d) => (
                    <li key={d.deviceId || "legacy"} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                        {d.deviceLabel || "A device"}
                        {d.deviceId === data.peerDeviceId ? (
                          <span className="ml-1 text-[11px] text-mist">· in use now</span>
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
                        Verify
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
                The number you verified on {shortDate(data.trusted?.trustedAt)} is no longer
                the number this chat uses. {peerName} may have moved to a new device — or
                someone may be intercepting. Check it again before trusting this chat.
              </p>
            )}

            {mismatch && (
              <p
                role="alert"
                className="mt-3 rounded-xl border border-danger/40 bg-danger/10 p-3 text-[13px] font-medium text-danger"
              >
                These numbers do not match. This chat may be intercepted — do not send
                anything sensitive in it until you have found out why.
              </p>
            )}

            {match && !data.changed && (
              <p
                role="status"
                className="mt-3 rounded-xl border border-line bg-pop/60 p-3 text-[13px] text-ink"
              >
                <span className="font-semibold">These numbers match.</span>{" "}
                <span className="text-mist">
                  Both halves of this chat are working from the same pair of keys.
                  {data.verified
                    ? ` You trusted this number on ${shortDate(data.trusted?.trustedAt)}.`
                    : " Compare them out of band, then trust the number below."}
                </span>
              </p>
            )}

            <div className="mt-4 flex items-center gap-2">
              {data.verified && !data.changed ? (
                <p className="flex-1 text-[12px] text-online">
                  Verified on this device{shortDate(data.trusted?.trustedAt) ? ` on ${shortDate(data.trusted?.trustedAt)}` : ""}.
                </p>
              ) : (
                <button
                  type="button"
                  disabled={trust.isPending || mismatch}
                  onClick={() => trust.mutate(undefined)}
                  className="flex-1 rounded-full bg-accent px-4 py-2 text-[13px] font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
                >
                  {trust.isPending ? "Trusting…" : "We compared them — trust this number"}
                </button>
              )}
              <button
                type="button"
                onClick={() => void refetch()}
                className="rounded-full border border-line px-4 py-2 text-[13px] font-semibold text-mist transition hover:text-ink"
              >
                Re-check
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** One half of the comparison: a label, and the 12 groups as a readable grid. */
function NumberHalf({ label, hint, groups }: { label: string; hint: string; groups: string[] }) {
  return (
    <section className="rounded-xl border border-line bg-pop/60 p-3">
      <h3 className="text-[12px] font-semibold text-ink">{label}</h3>
      <p className="mb-2 text-[11px] text-mist">{hint}</p>
      <p className="font-mono text-[13px] leading-relaxed tracking-[0.14em] text-ink">
        {formatSafetyNumber(groups.join(""))}
      </p>
    </section>
  );
}

function shortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { dateStyle: "medium" });
}
