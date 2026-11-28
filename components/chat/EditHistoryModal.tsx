"use client";
import { Trans as PersianText, useFormat, type UiFormat } from "@/lib/i18n";
import React from "react";
import type { MessageRow } from "@/lib/chat-format";
import { useMessageEdits, useRestoreEdit } from "@/lib/chat-queries";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "./icons";

/**
 * The edit history of a message, newest-first: the current text, then each
 * earlier version with its timestamp. The message's sender sees a "Restore"
 * button on every older version — restoring is recorded as another edit, so the
 * history is never rewound, only extended.
 */
export function EditHistoryModal({
  open,
  onClose,
  message,
  canRestore,
}: {
  open: boolean;
  onClose: () => void;
  message: MessageRow | null;
  canRestore: boolean;
}) {
  const fmt = useFormat();
  const { data, isLoading } = useMessageEdits(open ? message?.id ?? null : null);
  const restore = useRestoreEdit(message?.chatId ?? null);

  const edits = data?.edits ?? [];
  const rows = [
    { id: "current", content: message?.content ?? "", at: message?.editedAt ?? message?.createdAt ?? null, current: true },
    ...edits.map((e) => ({ id: e.id, content: e.content, at: e.createdAt, current: false })),
  ];

  return (
    <Modal open={open} onClose={onClose} size="sm">
      {/* Body only while open — see ForwardModal: it sits under every chat
          and would otherwise be rebuilt on each keystroke in the composer. */}
      {open && (
        <div className="p-4">
          <h2 className="mb-3 text-sm font-semibold text-ink"><PersianText text={"Edit history"} /></h2>

          {isLoading ? (
            <div className="flex items-center justify-center py-6 text-mist">
              <Spinner />
            </div>
          ) : (
            <ol className="max-h-[60vh] space-y-2 overflow-y-auto pe-1">
              {rows.map((row) => (
                <li
                  key={row.id}
                  className="rounded-xl border border-line/60 bg-pop/80 p-3"
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-mist">
                      {row.current ? "Current" : row.at ? formatStamp(row.at, fmt) : ""}
                    </span>
                    {!row.current && canRestore && (
                      <button
                        type="button"
                        onClick={() => restore.mutate(row.id)}
                        disabled={restore.isPending}
                        className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-accent transition-colors hover:bg-hover-2 disabled:opacity-50"
                      >
                        {restore.isPending && <Spinner />}
                        <PersianText text={"Restore"} />
                      </button>
                    )}
                  </div>
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-snug text-ink">
                    {row.content || <span className="text-mist"><PersianText text={"(empty)"} /></span>}
                  </p>
                </li>
              ))}
            </ol>
          )}

          {!isLoading && rows.length === 1 && !rows[0].content && (
            <p className="py-3 text-center text-xs text-mist"><PersianText text={"This message has no edit history."} /></p>
          )}
        </div>
      )}
    </Modal>
  );
}

function formatStamp(iso: string, fmt: UiFormat): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : fmt.dateTime(d);
}
