"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import { useCallback, useState } from "react";
import { useSecretIdentity } from "@/lib/chat-queries";
import { LockIcon, ShieldAlertIcon, ShieldCheckIcon, XMini } from "./icons";
import { SecretVerifySheet } from "./SecretVerifySheet";

/**
 * Which key a "used a new device" notice was dismissed for, per chat.
 *
 * The notice has to be dismissible — a banner nobody can close is a banner
 * people stop reading — but dismissing it must not be the same as accepting it.
 * So what is remembered is the exact key that was waved away: the same key stays
 * quiet, and a THIRD key arriving later raises the notice again. Nothing here
 * touches the trust pin; only comparing the numbers does that.
 */
const DISMISSED_KEY = "matchat.secretDeviceNotice.v1";

function readDismissed(chatId: string): string | null {
  try {
    if (typeof window === "undefined") return null;
    const all = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? "{}") as Record<
      string,
      string
    >;
    return all[chatId] ?? null;
  } catch {
    return null;
  }
}

function writeDismissed(chatId: string, peerPublicKey: string): void {
  try {
    const all = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? "{}") as Record<
      string,
      string
    >;
    all[chatId] = peerPublicKey;
    window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(all));
  } catch {
    // Nowhere to remember it: the notice simply stays, which is the safe failure.
  }
}

/**
 * The strip above a secret chat: what encryption is doing here, and whether the
 * person on the other end has been checked.
 *
 * Lifted out of ChatWindow for two reasons. The first is the usual one — that
 * file is at its line budget and this is a self-contained view. The second is
 * that verification is a state of its own: it needs the identity query, the pin,
 * and the sheet it opens, and none of that belongs in the window that also owns
 * the composer, the popovers and the scroll anchor.
 *
 * The indicator has four things to say, and only one of them is green:
 *   • verified — the number this device shows is the one the user already
 *     compared and trusted, and the chat's keys still produce it, so a changed
 *     key would be reported rather than accepted;
 *   • changed  — a number they trusted is no longer the number, which is either
 *     a new device or an interception attempt;
 *   • mismatched — this device and the chat's recorded keys disagree right now,
 *     which is the same warning wearing different clothes;
 *   • not yet verified — the honest default, with the door to the comparison.
 *
 * Both warnings are rendered in the danger colour and both open the comparison,
 * because the answer to either is the same: go and check.
 *
 * Encryption is stated plainly either way without claiming that one browser is
 * the only copy: peers and restored keys can also read the conversation.
 */
export function SecretChatBanner({
  chatId,
  peerName,
  ready,
}: {
  chatId: string;
  peerName: string;
  /** Whether the counterpart's key has arrived (the chat can send/read). */
  ready: boolean;
}) {
  const translateStaticLabel = usePersianText();
  const [verifyOpen, setVerifyOpen] = useState(false);
  const { data } = useSecretIdentity(chatId);
  const changed = !!data?.changed;
  const mismatch = data?.state === "mismatch";
  const verified = !!data?.verified;
  const peerKey = data?.peerPublicKey ?? null;
  const [dismissed, setDismissed] = useState<string | null>(() => readDismissed(chatId));

  // A key the user already waved away is quiet. A different one is not: this is
  // the notice that says "the person you verified is not the person holding this
  // key any more", and it names them, because that is the claim being made.
  const newDevice = changed && !!peerKey && dismissed !== peerKey;
  const dismissNotice = useCallback(() => {
    if (!peerKey) return;
    writeDismissed(chatId, peerKey);
    setDismissed(peerKey);
  }, [chatId, peerKey]);

  const indicator = changed
    ? { tone: "danger", label: "Identity changed — verify again", shield: true }
    : mismatch
      ? { tone: "danger", label: "Keys don't match — verify", shield: true }
      : verified
        ? { tone: "safe", label: "Verified", shield: true }
        : { tone: "plain", label: "Verify", shield: false };

  const tone =
    indicator.tone === "danger"
      ? "border-danger/40 bg-danger/10 text-danger hover:brightness-110"
      : indicator.tone === "safe"
        ? "border-online/40 bg-online/10 text-online hover:brightness-110"
        : "border-line text-mist hover:text-ink";

  return (
    <>
      <div className="flex items-center gap-2 border-b border-line/60 bg-accent/[0.08] px-3 py-1.5 backdrop-blur-sm sm:px-6">
        <span className="text-accent">
          <LockIcon size={14} />
        </span>
        <span className="min-w-0 flex-1 text-[12px] text-ink">
          <span className="font-semibold"><PersianText text={"End-to-end encrypted"} /></span>
          <span className="text-mist">
            {ready
              ? " — encrypted on your devices"
              : " — waiting for the other person's key…"}
          </span>
        </span>

        <button
          type="button"
          onClick={() => setVerifyOpen(true)}
          className={`flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${tone}`}
        >
          {indicator.shield &&
            (indicator.tone === "danger" ? <ShieldAlertIcon size={12} /> : <ShieldCheckIcon size={12} />)}
          {indicator.label}
        </button>
      </div>

      {newDevice ? (
        /*
          Not a modal, and not the same line as the pill: a modal is dismissed
          without being read and a pill is small enough to ignore. This sits
          under the encryption line, names the person, says plainly what the two
          possible causes are, and offers the one action that resolves it.
        */
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-danger/30 bg-danger/10 px-3 py-2 sm:px-6"
        >
          <span className="mt-0.5 shrink-0 text-danger">
            <ShieldAlertIcon size={14} />
          </span>
          <p className="min-w-0 flex-1 text-[12px] leading-snug text-ink">
            <span className="font-semibold text-danger">{peerName} <PersianText text={"used a new device"} /></span>{" "}
            <span className="text-mist">
              <PersianText text={"— or someone is standing between you. Messages you read now may not be from the person you verified. Compare the new safety number before you trust them."} />
            </span>
          </p>
          <button
            type="button"
            onClick={() => setVerifyOpen(true)}
            className="shrink-0 rounded-full border border-danger/50 bg-danger/15 px-2.5 py-1 text-[11px] font-semibold text-danger transition hover:brightness-110"
          >
            <PersianText text={"Verify now"} />
          </button>
          <button
            type="button"
            onClick={dismissNotice}
            aria-label={translateStaticLabel("Dismiss this notice")}
            className="mt-0.5 shrink-0 text-mist transition-colors hover:text-ink"
          >
            <XMini />
          </button>
        </div>
      ) : null}

      <SecretVerifySheet
        open={verifyOpen}
        onClose={() => setVerifyOpen(false)}
        chatId={chatId}
        peerName={peerName}
      />
    </>
  );
}
