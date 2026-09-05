"use client";
import React, { useRef, useState } from "react";
import { toast } from "sonner";
import { useMe, useUpdateMe } from "@/lib/chat-queries";
import { userLabel, type ProfileSummary } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { uploadFile } from "@/components/chat/uploads";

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
 *
 * The profile photo is a real upload: pick a file, it gets downscaled in the
 * browser (so a 12 MB phone photo becomes a fast ~100 KB avatar), lands in
 * attachment storage via /api/uploads, and only its URL is saved to your
 * profile row.
 */
export function EditProfileModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: me, isLoading } = useMe();
  const update = useUpdateMe();

  return (
    <Modal open={open} onClose={onClose} size="sm">
      <div className="flex flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-[16px] font-bold text-ink">Edit profile</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        {isLoading || !me ? (
          <div className="px-6 py-12 text-center text-sm text-fog">Loading your profile…</div>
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
                onError: (err) => toast.error("Couldn't save your profile", { description: (err as Error)?.message }),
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

/**
 * Shrink an image file in the browser before uploading: capped to `maxDim` on
 * its longest edge and re-encoded (WebP when available). Keeps avatar uploads
 * instant even for multi-megapixel phone photos.
 */
function downscaleImage(file: File, maxDim: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const finish = (blob: Blob | null) => {
      URL.revokeObjectURL(url);
      if (blob) resolve(blob);
      else reject(new Error("Couldn't process that image"));
    };
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(1, Math.round((img.naturalWidth || maxDim) * scale));
        const h = Math.max(1, Math.round((img.naturalHeight || maxDim) * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas unavailable");
        ctx.drawImage(img, 0, 0, w, h);
        // WebP when the browser can encode it; the fallback (PNG/JPEG) is accepted too.
        canvas.toBlob(finish, "image/webp", 0.9);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err instanceof Error ? err : new Error("Couldn't process that image"));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file doesn't look like an image"));
    };
    img.src = url;
  });
}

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
  const [displayName, setDisplayName] = useState(me.displayName ?? me.name ?? "");
  const [status, setStatus] = useState(me.status ?? "");
  const [pronouns, setPronouns] = useState(me.pronouns ?? "");
  const [location, setLocation] = useState(me.location ?? "");
  const [website, setWebsite] = useState(me.website ?? "");
  const [bio, setBio] = useState(me.bio ?? "");
  const [image, setImage] = useState(me.image ?? "");
  const [avatarBusy, setAvatarBusy] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const liveName = displayName.trim() || userLabel(me);
  const label = liveName;
  const statusDirty = status !== (me.status ?? "");
  const pronounText = pronouns.trim();

  const websiteWarning = website.trim() && !looksLikeUrl(website.trim());

  const pickAvatar = () => avatarInputRef.current?.click();

  const onAvatarFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Please choose an image file");
      return;
    }
    setAvatarBusy(true);
    try {
      const optimized = await downscaleImage(file, 512);
      const name = optimized.type === "image/webp" ? "avatar.webp" : "avatar.png";
      const meta = await uploadFile(new File([optimized], name, { type: optimized.type }), { kind: "photo" });
      setImage(meta.url);
    } catch (err) {
      console.error(err);
      toast.error("Couldn't upload that photo", { description: (err as Error)?.message });
    } finally {
      setAvatarBusy(false);
    }
  };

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
      {/* Hidden picker for the profile photo */}
      <input
        ref={avatarInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          void onAvatarFile(file);
          e.target.value = "";
        }}
      />

      {/* Live preview */}
      <div className="overflow-hidden rounded-2xl border border-line bg-panel-2">
        <div className="h-16 bg-gradient-to-r from-accent/40 via-fuchsia-400/30 to-accent/20" />
        <div className="-mt-8 flex flex-col items-center px-4 pb-3">
          <div className="rounded-full bg-panel-2 p-1">
            <div className="relative">
              <Avatar label={label || "you"} src={image.trim() || me.image} size={72} online={me.isOnline} />
              <button
                type="button"
                onClick={pickAvatar}
                disabled={avatarBusy}
                aria-label={image.trim() || me.image ? "Change profile photo" : "Upload profile photo"}
                title={image.trim() || me.image ? "Change profile photo" : "Upload profile photo"}
                className="absolute -bottom-0.5 -right-0.5 flex h-7 w-7 items-center justify-center rounded-full bg-accent text-white shadow-lg ring-2 ring-panel-2 transition-transform hover:scale-110 active:scale-95 disabled:opacity-70"
              >
                {avatarBusy ? <SpinnerMini /> : <CameraGlyph />}
              </button>
            </div>
          </div>

          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={pickAvatar}
              disabled={avatarBusy}
              className="rounded-lg bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/25 disabled:opacity-60"
            >
              {avatarBusy ? "Uploading…" : image.trim() || me.image ? "Change photo" : "Upload photo"}
            </button>
            {(image.trim() || me.image) && (
              <button
                type="button"
                onClick={() => setImage("")}
                disabled={avatarBusy}
                className="rounded-lg px-2.5 py-1 text-xs font-medium text-mist transition-colors hover:bg-white/[0.06] hover:text-ink disabled:opacity-60"
              >
                Remove
              </button>
            )}
          </div>

          <div className="mt-1 flex items-center gap-2">
            <span className="max-w-[220px] truncate text-[16px] font-bold text-ink">{label}</span>
            {pronounText && (
              <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-mist">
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
        <input value={displayName} onChange={(e) => setDisplayName(e.target.value.slice(0, LIMITS.name))} maxLength={LIMITS.name} placeholder="How people see you" className="mc-input" />
        <Counter n={displayName.length} max={LIMITS.name} />
      </Field>

      <Field label="Status">
        <input value={status} onChange={(e) => setStatus(e.target.value.slice(0, LIMITS.status))} maxLength={LIMITS.status} placeholder="What are you up to? (optional)" className="mc-input" />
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
        {websiteWarning && <p className="mt-1 text-xs text-danger">Add https:// so it opens as a link.</p>}
      </Field>

      <Field label="About">
        <textarea value={bio} onChange={(e) => setBio(e.target.value.slice(0, LIMITS.bio))} maxLength={LIMITS.bio} rows={3} placeholder="Tell people a little about yourself" className="mc-textarea resize-none" />
        <Counter n={bio.length} max={LIMITS.bio} />
      </Field>

      <div className="rounded-xl bg-panel-2 px-3.5 py-3 text-sm">
        <div className="text-xs text-fog">Username</div>
        <div className="text-ink">@{me.username}</div>
      </div>

      {error ? (
        <p className="text-sm text-danger">{(error as Error)?.message ?? "Couldn&apos;t save your profile."}</p>
      ) : null}

      <button
        onClick={save}
        disabled={saving || avatarBusy || !hasChanges}
        className="w-full rounded-xl bg-accent py-3 text-[15px] font-semibold text-white shadow-[0_8px_24px_-8px_rgba(47,155,255,0.6)] transition-colors hover:bg-accent-strong active:scale-[0.99] disabled:opacity-60"
      >
        {saving ? "Saving…" : hasChanges ? "Save changes" : "No changes to save"}
      </button>
    </div>
  );
}

function looksLikeUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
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
    <span className={`mt-1 block text-right text-[11px] ${near ? "text-amber-400/90" : "text-fog"}`}>
      {n}/{max}
    </span>
  );
}

function CameraGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" />
      <circle cx="12" cy="13" r="3" />
    </svg>
  );
}

function SpinnerMini() {
  return (
    <svg className="h-3.5 w-3.5 animate-spin" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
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
