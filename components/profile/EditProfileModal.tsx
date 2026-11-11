"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { useMe, useUpdateMe } from "@/lib/chat-queries";
import { userLabel, type ProfileSummary } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { compressImage, formatLimit, fetchUploadLimits, uploadFile } from "@/components/chat/uploads";

const LIMITS = {
  name: 64,
  status: 80,
  pronouns: 40,
  location: 120,
  website: 200,
  bio: 320,
  image: 2048,
};

/**
 * Edit your own profile — display name, a short status line, pronouns,
 * location, website and bio, with a live preview of how the top of your
 * profile card will look.
 */
export function EditProfileModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const translateStaticLabel = usePersianText();
  const { data: me, isLoading } = useMe();
  const update = useUpdateMe();

  return (
    <Modal open={open} onClose={onClose} size="sm">
      <div className="flex flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-line/60 px-5 py-3.5">
          <h2 className="text-[16px] font-bold text-ink"><PersianText text={"Edit profile"} /></h2>
          <button
            onClick={onClose}
            aria-label={translateStaticLabel("Close")}
            className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        {isLoading || !me ? (
          <div className="px-6 py-12 text-center text-sm text-fog"><PersianText text={"Loading your profile…"} /></div>
        ) : (
          <Editor
            key={me.id}
            me={me}
            saving={update.isPending}
            error={update.error ?? null}
            onSave={(fields) =>
              update.mutate(fields, {
                onSuccess: () => {
                  toast.success("Profile updated");
                  onClose();
                },
              })
            }
          />
        )}
      </div>
    </Modal>
  );
}

type EditableFields = {
  displayName?: string;
  bio?: string;
  image?: string | null;
  status?: string;
  pronouns?: string;
  location?: string;
  website?: string;
};

function Editor({
  me,
  onSave,
  saving,
  error,
}: {
  me: ProfileSummary;
  onSave: (fields: EditableFields) => void;
  saving: boolean;
  error: unknown;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [displayName, setDisplayName] = useState(me.displayName ?? me.name ?? "");
  const [status, setStatus] = useState(me.status ?? "");
  const [pronouns, setPronouns] = useState(me.pronouns ?? "");
  const [location, setLocation] = useState(me.location ?? "");
  const [website, setWebsite] = useState(me.website ?? "");
  const [bio, setBio] = useState(me.bio ?? "");
  const [image, setImage] = useState(me.image ?? "");

  const liveName = displayName.trim() || userLabel(me);
  const label = liveName;
  const statusDirty = status !== (me.status ?? "");
  const pronounText = pronouns.trim();

  const websiteWarning = website.trim() && !looksLikeUrl(website.trim());

  const save = () => {
    onSave({
      displayName: displayName.trim() || undefined,
      status: status.trim() || undefined,
      pronouns: pronouns.trim() || undefined,
      location: location.trim() || undefined,
      website: website.trim() || undefined,
      bio: bio.trim() || undefined,
      image: image.trim() || null,
    });
  };

  const hasChanges =
    displayName !== (me.displayName ?? me.name ?? "") ||
    statusDirty ||
    pronouns !== (me.pronouns ?? "") ||
    location !== (me.location ?? "") ||
    website !== (me.website ?? "") ||
    bio !== (me.bio ?? "") ||
    image !== (me.image ?? "");

  return (
    <div className="space-y-4 px-5 py-5">
      {/* Live preview */}
      <div className="overflow-hidden rounded-2xl border border-line bg-panel-2">
        <div className="h-16 bg-gradient-to-r from-accent/40 via-fuchsia-400/30 to-accent/20" />
        <div className="-mt-8 flex flex-col items-center px-4 pb-3">
          <div className="rounded-full bg-panel-2 p-1">
            <Avatar label={label || "you"} src={image.trim() || me.image} size={72} online={me.isOnline} />
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="max-w-[220px] truncate text-[16px] font-bold text-ink">{label}</span>
            {pronounText && (
              <span className="rounded-md bg-hover-2 px-1.5 py-0.5 text-[11px] font-medium text-mist">
                {pronounText}
              </span>
            )}
          </div>
          {status.trim() ? (
            <span className="mt-0.5 flex items-center justify-center gap-1.5 text-center text-[13px] text-mist">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
              <span className="max-w-[260px] break-words text-balance">{status.trim()}</span>
            </span>
          ) : (
            <span className="mt-0.5 text-[13px] text-fog">@{me.username}</span>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-mist">
            {location.trim() ? (
              <span className="inline-flex items-center gap-1"><PinGlyph />{location.trim()}</span>
            ) : null}
            {website.trim() ? (
              <span className="inline-flex items-center gap-1 text-accent"><LinkGlyph />{displayWebsite(website.trim())}</span>
            ) : null}
          </div>
        </div>
      </div>

      <Field label="Display name">
        <input value={displayName} onChange={(e) => setDisplayName(e.target.value.slice(0, LIMITS.name))} maxLength={LIMITS.name} placeholder={translateStaticLabel("How people see you")} className="mc-input" />
        <Counter n={displayName.length} max={LIMITS.name} />
      </Field>

      <Field label="Status">
        <input value={status} onChange={(e) => setStatus(e.target.value.slice(0, LIMITS.status))} maxLength={LIMITS.status} placeholder={translateStaticLabel("What are you up to? (optional)")} className="mc-input" />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Pronouns">
          <input value={pronouns} onChange={(e) => setPronouns(e.target.value.slice(0, LIMITS.pronouns))} maxLength={LIMITS.pronouns} placeholder="she/her" className="mc-input" />
        </Field>
        <Field label="Location">
          <input value={location} onChange={(e) => setLocation(e.target.value.slice(0, LIMITS.location))} maxLength={LIMITS.location} placeholder="Helsinki, Finland" className="mc-input" />
        </Field>
      </div>

      <Field label="Website">
        <input value={website} onChange={(e) => setWebsite(e.target.value.slice(0, LIMITS.website))} maxLength={LIMITS.website} placeholder="https://yoursite.com" inputMode="url" autoCapitalize="none" className="mc-input" />
        {websiteWarning && <p className="mt-1 text-xs text-danger"><PersianText text={"Add https:// so it opens as a link."} /></p>}
      </Field>

      <Field label="About">
        <textarea value={bio} onChange={(e) => setBio(e.target.value.slice(0, LIMITS.bio))} maxLength={LIMITS.bio} rows={3} placeholder={translateStaticLabel("Tell people a little about yourself")} className="mc-textarea resize-none" />
        <Counter n={bio.length} max={LIMITS.bio} />
      </Field>

      <PhotoPicker image={image} onImage={setImage} />

      <div className="rounded-xl bg-panel-2 px-3.5 py-3 text-sm">
        <div className="text-xs text-fog"><PersianText text={"Username"} /></div>
        <div className="text-ink">@{me.username}</div>
      </div>

      {error ? (
        <p className="text-sm text-danger">{(error as Error)?.message ?? "Couldn&apos;t save your profile."}</p>
      ) : null}

      <button
        onClick={save}
        disabled={saving || !hasChanges}
        className="w-full rounded-xl bg-gradient-to-r from-accent to-accent-strong py-3 text-[15px] font-semibold text-white shadow-md transition-all hover:shadow-lg active:scale-[0.99] disabled:opacity-60"
      >
        {saving ? localizedUi("Saving…") : hasChanges ? localizedUi("Save changes") : localizedUi("No changes to save")}
      </button>
    </div>
  );
}

/**
 * Profile picture picker.
 *
 * Picking a file uploads it straight away (shrunk to 512px in the browser
 * first, so a 9 MB phone photo becomes ~40 KB) and the new picture shows up in
 * the preview above; pressing Save stores it on the profile. Pasting a URL is
 * still available behind a toggle for anyone who already hosts their avatar.
 */
function PhotoPicker({ image, onImage }: { image: string; onImage: (next: string) => void }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [showUrl, setShowUrl] = useState(false);

  const take = useCallback(
    async (file: File | undefined | null) => {
      if (!file || busy) return;
      if (!file.type.startsWith("image/")) {
        toast("Pick an image file", { description: "JPG, PNG, WebP or GIF." });
        return;
      }
      setBusy(true);
      setProgress(0);
      try {
        const small = await compressImage(file, { maxEdge: 512, quality: 0.85 });
        const limits = await fetchUploadLimits();
        const limit = limits.avatar;
        if (limit && small.size > limit) {
          throw new Error(`That image is too large (max ${formatLimit(limit)} after shrinking).`);
        }
        const meta = await uploadFile(small, { kind: "avatar", onProgress: setProgress });
        onImage(meta.url);
        toast("Photo ready", { description: "Press Save changes to keep it." });
      } catch (err) {
        toast("Couldn't upload that photo", { description: (err as Error)?.message });
      } finally {
        setBusy(false);
        setProgress(0);
      }
    },
    [busy, onImage]
  );

  const urlValue = image.startsWith("/api/files/") || image.startsWith("blob:") ? "" : image;

  return (
    <div>
      <span className="mb-1.5 block text-xs font-medium text-mist"><PersianText text={"Profile photo"} /></span>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void take(e.dataTransfer.files?.[0]);
        }}
        className={`flex items-center gap-3 rounded-2xl border border-dashed p-3 transition-colors ${
          dragging ? "border-accent bg-accent/[0.07]" : "border-line bg-panel-2/60"
        }`}
      >
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          aria-label={translateStaticLabel("Upload a profile photo")}
          className="relative shrink-0 rounded-full transition-transform hover:scale-[1.03] active:scale-95 disabled:opacity-70"
        >
          <span className="block rounded-full ring-2 ring-line">
            <Avatar label="you" src={image || null} size={64} />
          </span>
          <span className="absolute -bottom-0.5 -end-0.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-panel bg-accent text-white">
            {busy ? (
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/40 border-t-white" />
            ) : (
              <CameraGlyph />
            )}
          </span>
        </button>

        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-ink">
            {busy ? `Uploading… ${Math.round(progress * 100)}%` : image ? localizedUi("Change photo") : localizedUi("Upload a photo")}
          </div>
          <p className="mt-0.5 text-xs leading-snug text-fog">
            {busy ? localizedUi("Shrunk to 512px automatically.") : localizedUi("Tap to choose a file, or drop one here.")}
          </p>
          <div className="mt-1.5 flex items-center gap-3">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={busy}
              className="rounded-lg bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/25 disabled:opacity-60"
            >
              <PersianText text={"Choose file"} />
            </button>
            {image && !busy ? (
              <button
                type="button"
                onClick={() => onImage("")}
                className="rounded-lg px-2 py-1 text-xs font-medium text-danger transition-colors hover:bg-danger/10"
              >
                <PersianText text={"Remove"} />
              </button>
            ) : null}
          </div>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void take(file);
          }}
        />
      </div>

      <button
        type="button"
        onClick={() => setShowUrl((v) => !v)}
        className="mt-1.5 text-xs text-fog underline-offset-2 transition-colors hover:text-mist hover:underline"
      >
        {showUrl ? localizedUi("Hide the link option") : localizedUi("Use a picture link instead")}
      </button>

      {showUrl && (
        <div className="mt-1.5">
          <input
            value={urlValue}
            onChange={(e) => onImage(e.target.value.slice(0, LIMITS.image))}
            maxLength={LIMITS.image}
            placeholder="https://…  (optional)"
            className="mc-input"
          />
          {urlValue.trim() && !isImageUrl(urlValue.trim()) && (
            <p className="mt-1 text-xs text-danger"><PersianText text={"That doesn't look like a valid URL."} /></p>
          )}
        </div>
      )}
    </div>
  );
}

function CameraGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14.5 4h-5L8 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-4l-1.5-2Z" />
      <circle cx="12" cy="13" r="3.2" />
    </svg>
  );
}

function isImageUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function looksLikeUrl(v: string): boolean {
  return isImageUrl(v);
}

/** Best-effort bare host for display (strips scheme + path). */
function displayWebsite(v: string): string {
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return u.host + u.pathname.replace(/\/$/, "");
  } catch {
    return v;
  }
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="block">
      <span className="mb-1.5 block text-xs font-medium text-mist">{label}</span>
      {children}
    </div>
  );
}

function Counter({ n, max }: { n: number; max: number }) {
  const near = n > max - 20;
  return (
    <span className={`mt-1 block text-end text-[11px] ${near ? "text-amber-400/90" : "text-fog"}`}>
      {n}/{max}
    </span>
  );
}

function PinGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
      <circle cx="12" cy="10" r="3" />
    </svg>
  );
}
function LinkGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}
