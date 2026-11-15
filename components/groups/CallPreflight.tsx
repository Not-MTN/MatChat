"use client";
import React, { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Trans, useT } from "@/lib/i18n";

/** Optional device check before a call. No stream survives closing the sheet. */
export function CallPreflight({ open, initialVideo, allowVideo = true, onClose, onConfirm }: {
  open: boolean; initialVideo: boolean; allowVideo?: boolean; onClose: () => void; onConfirm: (video: boolean) => void;
}) {
  const t = useT();
  const [video, setVideo] = useState(initialVideo);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const generation = useRef(0);
  const stop = () => { generation.current++; streamRef.current?.getTracks().forEach((track) => track.stop()); streamRef.current = null; };
  useEffect(() => {
    if (!open) return;
    const token = generation;
    const stream = streamRef;
    return () => { token.current++; stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null; };
  }, [open]);
  const check = async () => {
    stop();
    const version = generation.current;
    setBusy(true); setStatus("");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error(t("Your browser cannot access a microphone here."));
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
      if (version !== generation.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; void videoRef.current.play().catch(() => {}); }
      setStatus(t("Device access works. The call will request access again when you join."));
    } catch (err) {
      if (version === generation.current) setStatus(err instanceof Error ? err.message : t("Could not access your devices."));
    } finally { if (version === generation.current) setBusy(false); }
  };
  return <Modal open={open} onClose={() => { stop(); onClose(); }} label={t("Prepare for call")} size="sm" aboveCalls>
    <div className="space-y-3 p-4 text-ink">
      <h2 className="text-base font-semibold"><Trans text="Prepare for call" /></h2>
      <p className="text-sm text-mist"><Trans text="Choose audio or video and optionally check your devices before joining. Your browser will ask for permission." /></p>
      <fieldset className="flex gap-4 text-sm"><legend className="sr-only"><Trans text="Call type" /></legend>
        <label className="flex min-h-11 items-center gap-2"><input type="radio" name="call-kind" checked={!video} onChange={() => { stop(); setBusy(false); setStatus(""); setVideo(false); }} /><Trans text="Audio" /></label>
        {allowVideo && <label className="flex min-h-11 items-center gap-2"><input type="radio" name="call-kind" checked={video} onChange={() => { stop(); setBusy(false); setStatus(""); setVideo(true); }} /><Trans text="Video" /></label>}
      </fieldset>
      {video && <video ref={videoRef} muted playsInline className="aspect-video w-full rounded-xl bg-black object-cover" aria-label={t("Camera preview")} />}
      <button type="button" disabled={busy} onClick={() => void check()} className="min-h-11 rounded-xl bg-panel-2 px-3 text-sm disabled:opacity-50"><Trans text="Check microphone and camera" /></button>
      {status && <p role="status" className="text-sm text-mist">{status}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => { stop(); onClose(); }} className="min-h-11 rounded-xl px-3"><Trans text="Cancel" /></button>
        <button type="button" disabled={busy} onClick={() => { stop(); onConfirm(video); }} className="min-h-11 rounded-xl bg-accent px-4 text-white disabled:opacity-50"><Trans text="Join call" /></button>
      </div>
    </div>
  </Modal>;
}
