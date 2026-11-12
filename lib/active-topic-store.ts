"use client";

import { useSyncExternalStore } from "react";

const activeTopicByChat = new Map<string, string>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;

function emit() {
  snapshotVersion += 1;
  for (const cb of listeners) cb();
}

export function getActiveChatTopic(chatId: string | null | undefined): string | null {
  if (!chatId) return null;
  return activeTopicByChat.get(chatId) ?? null;
}

export function setActiveChatTopic(chatId: string, topicId: string | null): void {
  const prev = activeTopicByChat.get(chatId) ?? null;
  if (prev === topicId) return;
  if (topicId) activeTopicByChat.set(chatId, topicId);
  else activeTopicByChat.delete(chatId);
  emit();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useActiveChatTopic(chatId: string | null | undefined): string | null {
  useSyncExternalStore(
    subscribe,
    () => snapshotVersion,
    () => 0
  );
  return getActiveChatTopic(chatId);
}
