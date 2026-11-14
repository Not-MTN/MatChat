"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMe, useUpdateMe } from "@/lib/chat-queries";
import { type ProfileSummary, userLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { compressImage, uploadFile } from "@/components/chat/uploads";
import { enablePush, requestPermission } from "@/lib/notifications";
import { useT } from "@/lib/i18n";

/** Only new registrations enter here; existing users are not interrupted. */
export default function OnboardingPage() {
  const { data: me, isError } = useMe();
  const router = useRouter();
  if (isError) return <div className="m-auto p-5 text-ink">Could not load your profile. <button className="underline" onClick={() => router.push("/")}>Go to chats</button></div>;
  if (!me) return <div role="status" className="m-auto text-mist">Loading…</div>;
  return <Onboarding key={me.id} me={me} />;
}

function Onboarding({ me }: { me: ProfileSummary }) {
  const t = useT();
  const router = useRouter();
  const updateMe = useUpdateMe();
  const [step, setStep] = useState<"photo" | "name" | "notifications" | "tips">("photo");
  const [name, setName] = useState(me.displayName || me.name || "");
  const [photo, setPhoto] = useState(me.image);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notificationNote, setNotificationNote] = useState("");

  const choosePhoto = async (file: File) => {
    if (!file.type.startsWith("image/") || file.type === "image/svg+xml") { setError(t("Choose an image file")); return; }
    setBusy(true); setError("");
    try {
      const small = await compressImage(file, { maxEdge: 640, quality: 0.86 });
      const uploaded = await uploadFile(small, { kind: "avatar" });
      await updateMe.mutateAsync({ image: uploaded.url });
      setPhoto(uploaded.url);
    } catch (e) { setError(e instanceof Error ? e.message : t("Could not save photo")); }
    finally { setBusy(false); }
  };
  const saveName = async () => {
    if (!name.trim()) { setError(t("Enter a display name")); return; }
    setBusy(true); setError("");
    try { await updateMe.mutateAsync({ displayName: name.trim() }); setStep("notifications"); }
    catch (e) { setError(e instanceof Error ? e.message : t("Could not save name")); }
    finally { setBusy(false); }
  };
  const notifications = async () => {
    setBusy(true); setError("");
    try {
      // Permission must be requested immediately from the button gesture.
      const permission = await requestPermission();
      if (permission !== "granted") {
        setNotificationNote(permission === "unsupported" ? t("This browser does not support notifications.") : t("Notifications were not allowed. You can change this in browser settings."));
        return;
      }
      const push = await enablePush();
      setNotificationNote(push ? t("Notifications are enabled.") : t("In-app notifications are enabled. Background push is not available on this device or server."));
    } catch { setNotificationNote(t("Could not enable notifications. You can try again in Settings.")); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-0 w-full items-center justify-center overflow-y-auto bg-canvas p-4">
      <section className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 text-ink shadow-elevated-2" aria-labelledby="onboarding-title">
        <p className="text-xs font-semibold uppercase tracking-wider text-accent">{t("Welcome to MatChat")}</p>
        <h1 id="onboarding-title" className="mt-2 text-2xl font-bold">{t(step === "photo" ? "Add a photo" : step === "name" ? "Your display name" : step === "notifications" ? "Stay in the loop" : "You're ready")}</h1>
        <p className="mt-1 text-sm text-mist">{t(step === "photo" ? "Help people recognise you. You can change this later." : step === "name" ? "Choose the name people will see in conversations." : step === "notifications" ? "Choose whether this device may notify you about messages." : "Three quick ways to get started:")}</p>
        {step === "photo" && <div className="mt-6 flex flex-col items-center gap-4"><Avatar label={userLabel(me)} src={photo} size={96} /><label className="cursor-pointer rounded-xl bg-hover px-4 py-3 text-sm font-semibold">{busy ? t("Uploading…") : t("Choose photo")}<input type="file" accept="image/*" className="sr-only" disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; e.currentTarget.value = ""; if (file) void choosePhoto(file); }} /></label></div>}
        {step === "name" && <label className="mt-6 block text-sm font-semibold">{t("Display name")}<input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} disabled={busy} className="mt-2 w-full rounded-xl border border-line bg-inset px-3 py-3 text-ink" autoComplete="name" /></label>}
        {step === "notifications" && <div className="mt-6"><button type="button" onClick={() => void notifications()} disabled={busy} className="rounded-xl bg-hover px-4 py-3 text-sm font-semibold disabled:opacity-50">{t("Enable notifications")}</button>{notificationNote && <p role="status" className="mt-3 text-sm text-mist">{notificationNote}</p>}</div>}
        {step === "tips" && <ol className="mt-6 list-inside list-decimal space-y-3 text-sm text-mist"><li>{t("Use New chat to start a conversation.")}</li><li>{t("Use search to find conversations and messages.")}</li><li>{t("Open Settings to change your appearance and notifications.")}</li></ol>}
        {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex items-center justify-between gap-3">
          <button type="button" disabled={busy} onClick={() => router.replace("/")} className="rounded-xl px-3 py-3 text-sm text-mist hover:bg-hover">{t("Skip setup")}</button>
          <button type="button" disabled={busy} onClick={() => { setError(""); if (step === "photo") setStep("name"); else if (step === "name") void saveName(); else if (step === "notifications") setStep("tips"); else { try { sessionStorage.setItem("matchat:coach-user", me.id); } catch {} router.replace("/"); } }} className="rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">{t(step === "tips" ? "Start chatting" : "Continue")}</button>
        </div>
      </section>
    </div>
  );
}
