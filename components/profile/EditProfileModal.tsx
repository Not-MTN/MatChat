"use client";
import React, { useState } from "react";
import { toast } from "sonner";
import { useMe, useUpdateMe } from "@/lib/chat-queries";
import { userLabel, type ProfileSummary } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";

const LIMITS = { name: 64, bio: 320, image: 2048 };

/**
 * Edit your own profile — Telegram-style "Edit profile": avatar preview + URL,
 * display name and a bio, with live counters.
 *
 * The editor is mounted only once the profile has loaded and is keyed by its id,
 * so it can seed its local form state in the initializer (no effect-driven
 * setState round-trip).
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
              })
            }
          />
        )}
      </div>
    </Modal>
  );
}

function Editor({
  me,
  onSave,
  saving,
  error,
}: {
  me: ProfileSummary;
  onSave: (fields: { displayName?: string; bio?: string; image?: string | null }) => void;
  saving: boolean;
  error: unknown;
}) {
  const [displayName, setDisplayName] = useState(me.displayName ?? me.name ?? "");
  const [bio, setBio] = useState(me.bio ?? "");
  const [image, setImage] = useState(me.image ?? "");

  const liveName = displayName.trim();
  const label = liveName || userLabel(me);

  const save = () => {
    onSave({
      displayName: displayName.trim() || undefined,
      bio: bio.trim() || undefined,
      image: image.trim() || null,
    });
  };

  return (
    <div className="space-y-4 px-5 py-5">
      <div className="flex flex-col items-center gap-3">
        <div className="rounded-full bg-accent/10 p-1">
          <Avatar label={label || "you"} src={image.trim() || me.image} size={92} online={me.isOnline} />
        </div>
      </div>

      <Field label="Display name">
        <input
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value.slice(0, LIMITS.name))}
          maxLength={LIMITS.name}
          placeholder="How people see you"
          className="mc-input"
        />
        <Counter n={displayName.length} max={LIMITS.name} />
      </Field>

      <Field label="About">
        <textarea
          value={bio}
          onChange={(e) => setBio(e.target.value.slice(0, LIMITS.bio))}
          maxLength={LIMITS.bio}
          rows={3}
          placeholder="Tell people a little about yourself"
          className="mc-textarea resize-none"
        />
        <Counter n={bio.length} max={LIMITS.bio} />
      </Field>

      <Field label="Profile photo URL">
        <input
          value={image}
          onChange={(e) => setImage(e.target.value.slice(0, LIMITS.image))}
          maxLength={LIMITS.image}
          placeholder="https://…  (optional)"
          className="mc-input"
        />
        {image.trim() && !isImageUrl(image.trim()) && (
          <p className="mt-1 text-xs text-danger">That doesn&apos;t look like a valid URL.</p>
        )}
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
        disabled={saving}
        className="w-full rounded-xl bg-accent py-3 text-[15px] font-semibold text-white shadow-[0_8px_24px_-8px_rgba(47,155,255,0.6)] transition-colors hover:bg-accent-strong active:scale-[0.99] disabled:opacity-60"
      >
        {saving ? "Saving…" : "Save changes"}
      </button>
    </div>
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
