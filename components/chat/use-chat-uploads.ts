"use client";
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { maxBytesFor } from "@/lib/constants";
import { establishSecretSession, sealSecretFileForUpload } from "@/lib/secret-chat";
import {
  compressImage,
  fetchUploadLimits,
  formatLimit,
  probeFile,
  uploadFile,
  type UploadKind,
  type UploadMeta,
  type UploadOptions,
} from "./uploads";
import type { RecordingMode } from "./RecorderBar";

/**
 * Getting bytes into storage — the whole of it, in one place.
 *
 * Lifted out of ChatWindow because it is a concern of its own and because that
 * file was over its line budget: picking files, checking them against the active
 * backend's limits, shrinking photos, probing dimensions, sealing them for a
 * secret chat, uploading with progress, and then either parking them in the
 * composer or handing them to a send. None of that needs to know about popovers,
 * scroll anchors or the message list, and the window does not need to know how an
 * upload works.
 *
 * The one rule that must not be lost in the move: in a secret chat the bytes are
 * sealed on THIS device before they are handed to the upload flow, so the object
 * that lands in storage is ciphertext. See `uploadSecretFile`.
 */

/** What is currently being uploaded, shown as a progress strip in the composer. */
export interface MediaProgress {
  label: string;
  index: number;
  total: number;
  /** 0..1 of the current file. */
  fraction: number;
}

export function useChatUploads({
  chatId,
  secret,
  onSendMedia,
  onStaged,
}: {
  chatId: string;
  /** A secret chat seals every file before it is uploaded. */
  secret: boolean;
  /** Timed media and voice notes go straight out: (attachments, caption, timer). */
  onSendMedia: (attachments: UploadMeta[], caption: string, timedSeconds: number | null) => void;
  /** Everything else is parked in the composer for a caption: (attachments, caption). */
  onStaged: (attachments: UploadMeta[], caption: string) => void;
}) {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const musicInputRef = useRef<HTMLInputElement>(null);
  const [mediaProgress, setMediaProgress] = useState<MediaProgress | null>(null);
  /** Files picked but not yet sent, awaiting an optional caption. */
  const [pendingFiles, setPendingFiles] = useState<File[] | null>(null);
  const [pendingKind, setPendingKind] = useState<UploadKind | undefined>(undefined);
  const [pendingCaption, setPendingCaption] = useState("");
  /** Seconds a staged single media item should self-destruct after first open. */
  const [pendingTimed, setPendingTimed] = useState<number | null>(null);

  /** Reject files the active storage backend cannot take, before uploading them. */
  const checkSizes = async (files: File[], kind?: UploadKind): Promise<File[]> => {
    const limits = await fetchUploadLimits();
    const allowed: File[] = [];
    for (const file of files) {
      const effective = kind ?? (file.type.startsWith("image/") ? "photo"
        : file.type.startsWith("video/") ? "video"
        : file.type.startsWith("audio/") ? "audio"
        : "document");
      const limit = limits[effective] ?? maxBytesFor(effective);
      if (file.size > limit) {
        toast(`${file.name} is too large`, {
          description: `Max ${formatLimit(limit)} for this type.`,
        });
        continue;
      }
      allowed.push(file);
    }
    return allowed;
  };

  /**
   * Stage picked files instead of sending them straight away.
   *
   * Previously choosing a photo uploaded and sent it in one motion, so there
   * was no way to add a caption and no chance to back out after picking the
   * wrong file. The confirm step is where both of those live.
   */
  /**
   * Upload a file into a secret chat: seal the bytes first, then hand the
   * CIPHERTEXT to the ordinary upload flow.
   *
   * Nothing about the upload changes — same intent, same object key, same
   * storage backend, same authorization — because the server has no way to tell
   * ciphertext from a file and no need to. What it does get is the marker
   * (`enc`) saying the bytes were sealed, which is what lets the send route
   * refuse an attachment that was not.
   *
   * The mime type is restored from the original file afterwards: what the server
   * sniffs out of random-looking bytes is meaningless, and the recipient's
   * player needs the real one to know what it is holding. The name and the
   * dimensions stay as they are — metadata is not encrypted here, and
   * lib/secret-attachment.ts says so out loud.
   */
  const uploadSecretFile = async (file: File, opts: UploadOptions): Promise<UploadMeta> => {
    await establishSecretSession(chatId);
    const payload = await sealSecretFileForUpload(chatId, file);
    const meta = await uploadFile(payload.file, opts);
    return { ...meta, mimeType: payload.mimeType, size: payload.size, enc: payload.enc };
  };

  const stageFiles = async (files: File[], kind?: UploadKind) => {
    const list = (await checkSizes(Array.from(files), kind)).filter((f) => f.size > 0);
    if (!list.length) return;
    setPendingKind(kind);
    setPendingCaption("");
    setPendingTimed(null);
    setPendingFiles(list);
  };

  const cancelPending = useCallback(() => {
    setPendingFiles(null);
    setPendingKind(undefined);
    setPendingCaption("");
    setPendingTimed(null);
  }, []);

  /**
   * Upload the chosen files to storage, then either send them (timed media, or
   * the hosted sticker/GIF path which never reaches this function) or stage them
   * in the composer.
   *
   * Staging is what makes a media draft persist: the uploaded bytes are parked
   * as `draftAttachments`, the caption joins the composer text, and the user's
   * send button ships them together — so closing the tab or switching chats no
   * longer throws an upload away. Timed media stays on the direct path, because
   * a self-destruct timer is a property of the send, not of a draft that might
   * sit for a week.
   */
  const sendFiles = async (files: File[], kind?: UploadKind, caption = "", timedSeconds: number | null = null) => {
    const list = (await checkSizes(Array.from(files), kind)).filter((f) => f.size > 0);
    if (!list.length) return;
    try {
      const metas: UploadMeta[] = [];
      for (let i = 0; i < list.length; i++) {
        const original = list[i];
        // Shrink photos in the browser first: a phone photo is often 5–12 MB and
        // nobody needs that in a chat bubble.
        const f = original.type.startsWith("image/")
          ? await compressImage(original, { maxEdge: 1920, quality: 0.85 })
          : original;
        setMediaProgress({ label: f.name || "file", index: i, total: list.length, fraction: 0 });
        const probe =
          f.type.startsWith("image/") || f.type.startsWith("video/")
            ? await probeFile(f)
            : { width: null, height: null, duration: null };
        const uploadOpts: UploadOptions = {
          kind,
          ...probe,
          // The destination chat travels with the upload so the server can
          // authorize the key against it (only members may park bytes for a
          // chat) and so the cleanup job knows what the object was for.
          chatId,
          onProgress: (fraction) => setMediaProgress({ label: f.name || "file", index: i, total: list.length, fraction }),
        };
        // A secret chat seals the bytes on the way out; every other chat uploads
        // the file the user picked.
        metas.push(secret ? await uploadSecretFile(f, uploadOpts) : await uploadFile(f, uploadOpts));
      }
      setMediaProgress(null);
      if (timedSeconds != null) {
        onSendMedia(metas, caption, timedSeconds);
      } else {
        onStaged(metas, caption);
      }
    } catch (err) {
      console.error(err);
      toast("Upload failed", { description: (err as Error)?.message });
    } finally {
      setMediaProgress(null);
    }
  };

  const pickImages = () => imageInputRef.current?.click();
  const pickDocument = () => docInputRef.current?.click();
  const pickMusic = () => musicInputRef.current?.click();

  /** Pure upload/send logic for a finished clip; the gesture state around it
   *  (lock included) is reset by useRecorderHold's finishRecording. */
  const uploadRecording = async (mode: RecordingMode, blob: Blob, durationMs: number) => {
    try {
      const kind: UploadKind = mode;
      const type = blob.type || (kind === "voice" ? "audio/webm" : "video/webm");
      const name = recordingFilename(kind, type);
      const file = new File([blob], name, { type });

      // Video messages join the same staged flow as any recorded/sent video:
      // the confirm sheet offers a caption and the timed-media option, so a
      // clip can be reviewed (and its timer set) before anything is uploaded.
      // Voice messages stay instant, matching Telegram.
      if (kind === "video_message") {
        await stageFiles([file], "video_message");
        return;
      }
      setMediaProgress({ label: kind === "voice" ? "Voice message" : "Video message", index: 0, total: 1, fraction: 0 });
      const recordOpts: UploadOptions = {
        kind,
        chatId,
        duration: durationMs,
        onProgress: (fraction) =>
          setMediaProgress({ label: kind === "voice" ? "Voice message" : "Video message", index: 0, total: 1, fraction }),
      };
      const meta = secret ? await uploadSecretFile(file, recordOpts) : await uploadFile(file, recordOpts);
      setMediaProgress(null);
      onSendMedia([meta], "", null);
    } catch (err) {
      console.error(err);
      toast("Couldn't send your recording", { description: (err as Error)?.message });
    } finally {
      setMediaProgress(null);
    }
  };


  /** Take one file back out of the confirm sheet; an empty sheet closes itself. */
  const removePendingFile = useCallback((index: number) => {
    setPendingFiles((prev) => {
      const next = (prev ?? []).filter((_, i) => i !== index);
      return next.length ? next : null;
    });
  }, []);

  /**
   * Swap a staged file for its edited version.
   *
   * The replacement is a freshly re-encoded JPEG, so the timer is reset with it:
   * a self-destruct length chosen for the original was a choice about that file.
   */
  const replacePendingFile = useCallback((index: number, edited: File) => {
    setPendingFiles((prev) => (prev ?? []).map((f, i) => (i === index ? edited : f)));
    setPendingTimed(null);
  }, []);

  return {
    removePendingFile,
    replacePendingFile,
    imageInputRef,
    docInputRef,
    musicInputRef,
    mediaProgress,
    /** True while an upload is in flight — the composer disables itself. */
    sendingMedia: mediaProgress !== null,
    pendingFiles,
    pendingKind,
    pendingCaption,
    pendingTimed,
    setPendingCaption,
    setPendingTimed,
    stageFiles,
    cancelPending,
    sendFiles,
    uploadRecording,
    pickImages,
    pickDocument,
    pickMusic,
  };
}

function recordingFilename(kind: UploadKind, mime: string): string {
  const base = kind === "voice" ? "voice-message" : "video-message";
  const type = mime.split(";")[0].trim().toLowerCase();
  if (type === "audio/mp4" || type === "audio/aac") return `${base}.m4a`;
  if (type === "video/mp4" || type === "video/quicktime") return `${base}.mp4`;
  return `${base}.webm`;
}
