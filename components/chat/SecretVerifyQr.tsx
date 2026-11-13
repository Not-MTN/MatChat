"use client";
import { Trans as PersianText } from "@/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { judgeVerifyQrPayload, buildVerifyQrPayload, type VerifyQrVerdict } from "@/lib/secret-verify-qr";

/**
 * The scan half of identity verification.
 *
 * Reading sixty digits to each other is the correct way to check a key and the
 * way nobody does. This is the same check with the reading taken out: each side
 * shows a code carrying its safety number, the other side points a camera at it,
 * and the comparison happens on the device — nothing is uploaded, and the code
 * contains no key material (it is a hash of two public keys).
 *
 * Two ways in, because one of them is not always available:
 *
 *   • a live camera, when the browser exposes `BarcodeDetector` (Chrome, Edge,
 *     Android). Started on a tap, never before, and stopped when the sheet
 *     closes.
 *   • a screenshot, everywhere else. Desktop browsers have no detector, but a
 *     video call puts the other person's code on your screen, and jsQR reads it
 *     out of the image locally.
 *
 * What it does NOT prove is worth restating next to the button: a scan shows the
 * two devices agree about the keys. Whether the person holding the other device
 * is who you think is still only established by doing this somewhere you already
 * trust them.
 */
export function SecretVerifyQr({
  chatId,
  digits,
  peerName,
  onMatch,
}: {
  chatId: string;
  /** This device's safety number, as 60 digits. */
  digits: string;
  peerName: string;
  /** Called once per matching scan, so the sheet can offer to pin the number. */
  onMatch: () => void;
}) {
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<VerifyQrVerdict | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);

  // qrcode and jsQR are both browser-only and neither belongs in the main chunk:
  // this sheet is opened rarely, so both are pulled in when it opens.
  useEffect(() => {
    let cancelled = false;
    void import("qrcode").then((mod) => {
      const toDataURL = mod.default?.toDataURL ?? mod.toDataURL;
      return toDataURL(buildVerifyQrPayload(chatId, digits), {
        margin: 1,
        width: 220,
        errorCorrectionLevel: "M",
      });
    }).then((url: string) => {
      if (!cancelled) setQrUrl(url);
    }).catch(() => {
      // Without the code the digits are still on screen; the comparison is not
      // blocked, it is just back to being read aloud.
    });
    return () => {
      cancelled = true;
    };
  }, [chatId, digits]);

  const handle = useCallback(
    (raw: string) => {
      const result = judgeVerifyQrPayload(raw, chatId, digits);
      setVerdict(result);
      if (result === "match") onMatch();
      return result;
    },
    [chatId, digits, onMatch]
  );

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    setScanning(false);
  }, []);

  useEffect(() => stopCamera, [stopCamera]);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    const Detector = (
      window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (s: CanvasImageSource) => Promise<{ rawValue: string }[]> } }
    ).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setCameraError("This browser cannot read a camera. Upload a screenshot of their code instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      const detector = new Detector({ formats: ["qr_code"] });
      setScanning(true);
      timerRef.current = window.setInterval(() => {
        void detector
          .detect(videoRef.current as CanvasImageSource)
          .then((codes) => {
            const raw = codes[0]?.rawValue;
            if (!raw) return;
            // Stop on the first readable code, good or bad: a verdict that keeps
            // flipping under a moving phone is worse than one you can read.
            stopCamera();
            handle(raw);
          })
          .catch(() => {});
      }, 250);
    } catch {
      setCameraError("The camera would not start. Upload a screenshot of their code instead.");
    }
  }, [handle, stopCamera]);

  /** Screenshot fallback: decode the image on this device with jsQR. */
  const onFile = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setCameraError(null);
      try {
        const jsQR = (await import("jsqr")).default;
        const bitmap = await createImageBitmap(file);
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(bitmap, 0, 0);
        const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const found = jsQR(data, width, height);
        handle(found?.data ?? "");
      } catch {
        setVerdict("unreadable");
      }
    },
    [handle]
  );

  const verdictText: Record<VerifyQrVerdict, { tone: string; text: string }> = {
    match: {
      tone: "border-online/40 bg-online/10 text-online",
      text: `That code is ${peerName}'s number for this chat, and it is the same one this device shows.`,
    },
    mismatch: {
      tone: "border-danger/40 bg-danger/10 text-danger",
      text: "That code is for this chat but the number is different. Do not send anything sensitive here — this chat may be intercepted.",
    },
    "wrong-chat": {
      tone: "border-danger/40 bg-danger/10 text-danger",
      text: "That code was generated in a different chat, so it says nothing about this one. Ask for the code shown on this screen.",
    },
    unreadable: {
      tone: "border-line bg-pop/60 text-mist",
      text: "That is not a MatChat verification code, or it did not scan cleanly. Try again, or compare the digits out loud.",
    },
  };

  return (
    <section className="mt-4 rounded-xl border border-line bg-pop/60 p-3">
      <h3 className="text-[12px] font-semibold text-ink"><PersianText text={"Or scan instead of reading"} /></h3>
      <p className="mb-3 text-[11px] leading-snug text-mist">
        <PersianText text={"Show this to"} /> {peerName} and scan the code on their screen. The code carries the
        safety number, not a key — and it only counts if you are somewhere you already
        trust them.
      </p>

      <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
        {qrUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a locally generated data URL, not a remote asset
          <img
            src={qrUrl}
            width={168}
            height={168}
            alt="Your verification code"
            className="rounded-lg bg-white p-2"
            data-verify-qr="" loading="lazy" decoding="async" />
        ) : (
          <div className="flex h-[168px] w-[168px] items-center justify-center rounded-lg border border-dashed border-line text-[11px] text-mist">
            <PersianText text={"Building code…"} />
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <button
            type="button"
            onClick={() => void startCamera()}
            className="rounded-full border border-line px-4 py-2 text-[13px] font-semibold text-mist transition hover:text-ink"
          >
            <PersianText text={"Scan their code"} />
          </button>
          <label className="cursor-pointer rounded-full border border-line px-4 py-2 text-center text-[13px] font-semibold text-mist transition hover:text-ink">
            <PersianText text={"Upload a screenshot"} />
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
            />
          </label>
          {cameraError ? <p className="text-[11px] text-mist">{cameraError}</p> : null}
          {scanning ? (
            <video ref={videoRef} playsInline muted className="w-full rounded-lg" data-verify-camera="" />
          ) : null}
          {verdict ? (
            <p
              role={verdict === "match" ? "status" : "alert"}
              className={`rounded-lg border p-2 text-[12px] leading-snug ${verdictText[verdict].tone}`}
              data-verify-verdict={verdict}
            >
              {verdictText[verdict].text}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
