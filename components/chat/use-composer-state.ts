"use client";

import { useState } from "react";
import type { MessageRow } from "@/lib/chat-format";
import type { UploadMeta } from "./uploads";

/** Keep unsent composer state in the conversation where it was created. */
export function useComposerState(chatId: string) {
  const [owner, setOwner] = useState(chatId);
  const [draft, setDraft] = useState("");
  const [draftAttachments, setDraftAttachments] = useState<UploadMeta[]>([]);
  const [replyTo, setReplyTo] = useState<MessageRow | null>(null);
  const [editing, setEditing] = useState<MessageRow | null>(null);
  const [secretTimer, setSecretTimer] = useState<number | null>(null);

  // The chat window stays mounted across conversations so uploads can finish in
  // their original chat. Reset during the render for a new chat, not in an effect:
  // an effect runs after paint and permits the previous draft to be sent to the
  // newly selected recipient before the new draft has arrived.
  if (owner !== chatId) {
    setOwner(chatId);
    setDraft("");
    setDraftAttachments([]);
    setReplyTo(null);
    setEditing(null);
    setSecretTimer(null);
  }

  return {
    draft, setDraft, draftAttachments, setDraftAttachments,
    replyTo, setReplyTo, editing, setEditing, secretTimer, setSecretTimer,
  };
}
