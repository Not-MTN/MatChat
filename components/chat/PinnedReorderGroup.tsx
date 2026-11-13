"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Reorder, useDragControls, type DragControls } from "framer-motion";
import { chatTitle, type ChatSummary } from "@/lib/chat-format";

/**
 * The pinned section, reorderable by dragging its grip (touch or mouse).
 *
 * This is the ONLY place a chat's order can be rearranged, and it deliberately
 * sits above the ordinary list so the two never share a gesture: dragging a
 * pinned row reorders it, while every other interaction (tap to open, swipe
 * actions, the long-press menu, right-click) still lives on the row and is
 * untouched by the grip. Committing sends the whole pinned arrangement through
 * useReorderPinnedChats, whose optimistic cache write + per-field rollback keep
 * the sidebar in sync with the server.
 *
 * ── WHY IT IS ITS OWN FILE, AND WHY IT TAKES A RENDER CALLBACK (6.7) ───────
 * `framer-motion` was imported at the top of `ChatList.tsx`, so the whole motion
 * runtime sat in the chunk the sidebar needs: every user downloaded a drag
 * library to draw a list of rows. The library is used properly here — hand-
 * rolling momentum-preserving reorder with pointer capture is not a small job —
 * so the answer is not to delete it but to isolate it: this module is the only
 * one that imports it, `ChatList` loads it with `next/dynamic`, and it draws the
 * rows through `renderRow` so the real row component stays where it belongs and
 * the two modules never import each other.
 */
export function PinnedReorderGroup({
  chats,
  onCommitOrder,
  renderRow,
}: {
  chats: ChatSummary[];
  onCommitOrder: (orderedIds: string[]) => void;
  renderRow: (
    chat: ChatSummary,
    grip: { label: string; onPointerDown: (e: React.PointerEvent<HTMLElement>) => void },
    last: boolean
  ) => React.ReactNode;
}) {
  // Local order during the drag; the authoritative order lives in the server
  // and arrives back through `chats`. Reset whenever the pinned set itself
  // changes (a pin/unpin elsewhere) — but never mid-drag.
  const [order, setOrder] = useState<string[]>(() => chats.map((c) => c.id));
  const dragging = useRef(false);
  useEffect(() => {
    if (dragging.current) return;
    setOrder((prev) => {
      const prevSet = new Set(prev);
      const nextSet = chats.map((c) => c.id);
      if (prev.length === nextSet.length && nextSet.every((id) => prevSet.has(id))) {
        return prev; // same members — keep the arrangement the user is making
      }
      return nextSet;
    });
  }, [chats]);

  const byId = useMemo(() => new Map(chats.map((c) => [c.id, c])), [chats]);
  const handleReorder = useCallback((next: string[]) => setOrder(next), []);
  const commit = useCallback(() => onCommitOrder(order), [onCommitOrder, order]);

  return (
    <Reorder.Group axis="y" values={order} onReorder={handleReorder} className="m-0 list-none p-0">
      {order.map((id, index) => {
        const c = byId.get(id);
        if (!c) return null;
        return (
          <PinnedChatItem
            key={id}
            id={id}
            last={index === order.length - 1}
            onDragStart={() => {
              dragging.current = true;
            }}
            onDragEnd={() => {
              dragging.current = false;
              commit();
            }}
            renderRow={renderRow}
            chat={c}
          />
        );
      })}
    </Reorder.Group>
  );
}

function PinnedChatItem({
  id,
  chat,
  onDragStart,
  onDragEnd,
  last,
  renderRow,
}: {
  id: string;
  chat: ChatSummary;
  onDragStart: () => void;
  onDragEnd: () => void;
  last: boolean;
  renderRow: React.ComponentProps<typeof PinnedReorderGroup>["renderRow"];
}) {
  const controls: DragControls = useDragControls();
  return (
    <Reorder.Item
      value={id}
      dragListener={false}
      dragControls={controls}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className="m-0 list-none p-0"
      style={{ marginBottom: last ? 4 : 0 }}
    >
      {renderRow(
        chat,
        {
          label: chatTitle(chat),
          // Starting the drag from the grip only: the rest of the row keeps its
          // tap/swipe/long-press behaviour untouched. `snapToCursor` keeps the
          // row under the finger from the very first pixel.
          onPointerDown: (e) => controls.start(e, { snapToCursor: true }),
        },
        last
      )}
    </Reorder.Item>
  );
}
