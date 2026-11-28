"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { toastInfo } from "@/lib/ui-toast";
import { maxBytesFor } from "@/lib/constants";
import { establishSecretSession, sealSecretFileForUpload } from "@/lib/secret-chat";
import {
  compressImage,
  fetchUploadLimits,
  formatLimit,
  isUploadCancel,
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

/**
 * The chat an upload belongs to.
 *
 * Captured when the upload is STARTED, not read when it finishes. The composer
 * stays mounted as the user moves between chats (the page swaps the `chatId`
 * prop rather than remounting), so every callback below would otherwise read the
 * conversation that is on screen at the moment the bytes land — which is how a
 * file picked in one chat ended up sent to the next one.
 *
 * `replyToId` rides along for the same reason: a reply target belongs to the
 * conversation it was chosen in.
 */
export interface UploadBatch {
  chatId: string;
  replyToId: string | null;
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
  /**
   * Timed media and voice notes go straight out:
   * (attachments, caption, timer, the batch they belong to).
   */
  onSendMedia: (
    attachments: UploadMeta[],
    caption: string,
    timedSeconds: number | null,
    batch: UploadBatch
  ) => void;
  /**
   * Everything else is parked for a caption:
   * (attachments, caption, the batch they belong to).
   */
  onStaged: (attachments: UploadMeta[], caption: string, batch: UploadBatch) => void;
}) {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const musicInputRef = useRef<HTMLInputElement>(null);
  const [mediaProgress, setMediaProgress] = useState<(MediaProgress & { chatId: string }) | null>(null);
  /**
   * The cancel handle for the transfer that is running (4.21).
   *
   * One at a time on purpose: uploads run in sequence, so there is exactly one
   * button that could mean "stop" and exactly one signal for it to abort. A
   * cancel that merely hid the bar would leave the bytes moving and the message
   * still arriving, which is worse than no cancel at all.
   */
  const uploadAbortRef = useRef<AbortController | null>(null);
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
        toastInfo(`${file.name} is too large`, {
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
    // Use the captured destination, not the currently displayed chat. A
    // recording can finish after navigation, but its encryption and intent must
    // always name the same conversation.
    if (!opts.chatId) throw new Error("A secret upload needs its destination chat.");
    await establishSecretSession(opts.chatId);
    const payload = await sealSecretFileForUpload(opts.chatId, file);
    const meta = await uploadFile(payload.file, { ...opts, resumable: false });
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

  /*
   * The newest callbacks, read when an upload finishes.
   *
   * An upload runs for as long as it runs, and the render that started it may be
   * long gone by the time the last byte lands. Calling the callback captured back
   * then would hand the finished file to a closure that still believes its chat
   * is on screen — which is the exact confusion this section exists to prevent.
   * Whether a file is still the current chat's business is a question about the
   * chat on screen NOW, so the owner that answers it must be the newest function,
   * not the one the upload began with.
   */
  const owners = useRef({ onStaged, onSendMedia });
  useEffect(() => {
    owners.current = { onStaged, onSendMedia };
  }, [onStaged, onSendMedia]);

  /*
   * The confirm sheet belongs to the chat it was opened in.
   *
   * Nothing has been uploaded at this point — the files are still on the device,
   * waiting for a caption — so leaving the chat means dropping them rather than
   * carrying them into the next conversation, where their Send button would have
   * uploaded them under the WRONG chat's id. Re-picking a file costs nothing;
   * a file that arrives in the wrong conversation cannot be un-sent.
   */
  const pendingChatRef = useRef(chatId);
  useEffect(() => {
    if (pendingChatRef.current === chatId) return;
    pendingChatRef.current = chatId;
    setPendingFiles(null);
    setPendingKind(undefined);
    setPendingCaption("");
    setPendingTimed(null);
  }, [chatId]);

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
  const sendFiles = async (
    files: File[],
    kind?: UploadKind,
    caption = "",
    timedSeconds: number | null = null,
    batch: UploadBatch = { chatId, replyToId: null }
  ) => {
    const list = (await checkSizes(Array.from(files), kind)).filter((f) => f.size > 0);
    if (!list.length) return;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    try {
      const metas: UploadMeta[] = [];
      for (let i = 0; i < list.length; i++) {
        const original = list[i];
        // Shrink photos in the browser first: a phone photo is often 5–12 MB and
        // nobody needs that in a chat bubble.
        const f = original.type.startsWith("image/")
          ? await compressImage(original, { maxEdge: 1920, quality: 0.85 })
          : original;
        setMediaProgress({ label: f.name || "file", index: i, total: list.length, fraction: 0, chatId: batch.chatId });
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
          chatId: batch.chatId,
          signal: controller.signal,
          onProgress: (fraction) =>
            setMediaProgress({
              label: f.name || "file",
              index: i,
              total: list.length,
              fraction,
              chatId: batch.chatId,
            }),
        };
        // A secret chat seals the bytes on the way out; every other chat uploads
        // the file the user picked.
        metas.push(secret ? await uploadSecretFile(f, uploadOpts) : await uploadFile(f, uploadOpts));
      }
      setMediaProgress(null);
      if (timedSeconds != null) {
        owners.current.onSendMedia(metas, caption, timedSeconds, batch);
      } else {
        owners.current.onStaged(metas, caption, batch);
      }
    } catch (err) {
      // A cancel is a decision that was carried out, not a failure to report:
      // saying "Upload failed" to someone who just pressed Cancel would be the
      // app arguing with them.
      if (isUploadCancel(err)) {
        toastInfo("Upload cancelled");
      } else {
        console.error(err);
        toastInfo("Upload failed", { description: (err as Error)?.message });
      }
    } finally {
      uploadAbortRef.current = null;
      setMediaProgress(null);
    }
  };

  /** Stop the transfer in flight, if there is one. */
  const cancelUpload = useCallback(() => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setMediaProgress(null);
  }, []);

  const pickImages = () => imageInputRef.current?.click();
  const pickDocument = () => docInputRef.current?.click();
  const pickMusic = () => musicInputRef.current?.click();

  /** Pure upload/send logic for a finished clip; the gesture state around it
   *  (lock included) is reset by useRecorderHold's finishRecording. */
  const uploadRecording = async (
    mode: RecordingMode,
    blob: Blob,
    durationMs: number,
    batch: UploadBatch = { chatId, replyToId: null }
  ) => {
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
      setMediaProgress({
        label: kind === "voice" ? "Voice message" : "Video message",
        index: 0,
        total: 1,
        fraction: 0,
        chatId: batch.chatId,
      });
      const controller = new AbortController();
      uploadAbortRef.current = controller;
      const recordOpts: UploadOptions = {
        kind,
        chatId: batch.chatId,
        duration: durationMs,
        signal: controller.signal,
        onProgress: (fraction) =>
          setMediaProgress({
            label: kind === "voice" ? "Voice message" : "Video message",
            index: 0,
            total: 1,
            fraction,
            chatId: batch.chatId,
          }),
      };
      const meta = secret ? await uploadSecretFile(file, recordOpts) : await uploadFile(file, recordOpts);
      setMediaProgress(null);
      owners.current.onSendMedia([meta], "", null, batch);
    } catch (err) {
      if (isUploadCancel(err)) toastInfo("Upload cancelled");
      else {
        console.error(err);
        toastInfo("Couldn't send your recording", { description: (err as Error)?.message });
      }
    } finally {
      uploadAbortRef.current = null;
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

  /*
   * Progress and "busy" are reported only for the chat on screen.
   *
   * An upload for another chat keeps running (that is the whole point — leaving
   * the chat must not cancel it), but it must not disable the composer the user
   * is actually typing in, show another conversation's filename above it, or
   * make the send button a spinner. Come back and the strip is there again.
   */
  const mine = mediaProgress?.chatId === chatId ? mediaProgress : null;

  return {
    removePendingFile,
    replacePendingFile,
    imageInputRef,
    docInputRef,
    musicInputRef,
    mediaProgress: mine,
    /** True while an upload for THIS chat is in flight — the composer disables itself. */
    sendingMedia: mine !== null,
    pendingFiles,
    pendingKind,
    pendingCaption,
    pendingTimed,
    setPendingCaption,
    setPendingTimed,
    stageFiles,
    cancelUpload,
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
