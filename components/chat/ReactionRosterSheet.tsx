"use client";
import { Trans, useT } from "@/lib/i18n";
import { RowSkeletonList } from "@/components/ui/RowSkeleton";
import { useCallback, useEffect, useState } from "react";
import { Sheet, SheetHeader } from "@/components/ui/Sheet";
import { Avatar } from "@/components/ui/Avatar";
import { useQuery } from "@tanstack/react-query";
import { useProfileCard } from "@/components/profile/ProfileCardProvider";
import { userLabel } from "@/lib/chat-format";
import type { ReactionRosterEntry } from "@/lib/queries";

/**
 * "Who reacted?" — the roster behind the counts.
 *
 * ── WHY THIS DID NOT EXIST ─────────────────────────────────────────────────
 * A bubble showed "👍 3" and the number was the end of the story: it was
 * aggregated server-side into `MessageReactionSummary`, and nothing anywhere
 * could name the three people. So a reaction was a receipt, not a conversation
 * — you could see that somebody reacted and never who, which is exactly
 * backwards for the "closer people" the product is about.
 *
 * ── WHY A SHEET AND NOT A TOOLTIP ──────────────────────────────────────────
 * On a phone there is no hover, and a roster in a tooltip cannot be scrolled,
 * tapped or opened. This is a list of people, so it is a sheet — the same one
 * the app uses for every other list of people.
 *
 * ── WHY IT IS NOT REALTIME ─────────────────────────────────────────────────
 * The roster is fetched when it is opened and dropped when it closes. Making it
 * live would mean a subscription per open sheet for a list that changes when
 * somebody taps an emoji — the counts on the bubble already update live, and
 * they are the part people watch.
 */
export function ReactionRosterSheet({
  messageId,
  onClose,
}: {
  messageId: string | null;
  onClose: () => void;
}) {
  const t = useT();
  const { openPopout } = useProfileCard();
  const query = useQuery({
    queryKey: ["reactions", messageId],
    queryFn: async (): Promise<ReactionRosterEntry[]> => {
      const res = await fetch(`/api/messages/${messageId}/reactions`, { cache: "no-store" });
      if (!res.ok) throw new Error("Could not load reactions");
      return (await res.json()) as ReactionRosterEntry[];
    },
    enabled: !!messageId,
    staleTime: 15_000,
  });

  if (!messageId) return null;

  const rows = query.data ?? [];
  // Group by emoji, keeping the server's order (emoji, then arrival).
  const groups: { emoji: string; people: ReactionRosterEntry[] }[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.emoji === row.emoji) last.people.push(row);
    else groups.push({ emoji: row.emoji, people: [row] });
  }

  return (
    <Sheet open onClose={onClose} label={t("Reactions")} maxWidth="sm">
      <SheetHeader title={t("Reactions")} onClose={onClose} />
      <div className="max-h-[60vh] overflow-y-auto px-2 pb-3">
        {query.isLoading ? (
          /* The roster has faces, so it draws faces — the sentence "Loading…"
             was slower to read than the rows it stood in for. */
          <RowSkeletonList rows={3} avatarSize={32} className="px-0" />
        ) : rows.length === 0 ? (
          <p className="px-3 py-8 text-center text-[13px] text-fog">
            <Trans text="No reactions on this message." />
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.emoji} className="mb-2">
              <h3 className="flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-[11px] font-bold text-fog">
                <span className="text-[15px] leading-none">{group.emoji}</span>
                <span>{group.people.length}</span>
              </h3>
              {group.people.map((person) => (
                <button
                  key={`${group.emoji}-${person.userId}`}
                  type="button"
                  onClick={(e) => openPopout(person.userId, e.currentTarget)}
                  className="flex w-full items-center gap-2.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-start transition-colors hover:bg-hover-2"
                >
                  <Avatar label={userLabel(person)} src={person.image} size={32} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium text-ink">
                      {person.displayName || userLabel(person)}
                    </span>
                    <span className="block truncate text-[11.5px] text-fog">@{person.username}</span>
                  </span>
                  {person.isSuper ? (
                    <span className="shrink-0 rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-accent">
                      <Trans text="big" />
                    </span>
                  ) : null}
                </button>
              ))}
            </section>
          ))
        )}
      </div>
    </Sheet>
  );
}

/**
 * Owns which message's roster is open. A one-value host: the thread mounts it
 * once and hands it an id, the same way it hands the palette an open flag.
 */
export function useReactionRoster() {
  const [messageId, setMessageId] = useState<string | null>(null);
  const open = useCallback((id: string) => setMessageId(id), []);
  const close = useCallback(() => setMessageId(null), []);
  // Escape is the Sheet's job; nothing else to wire.
  useEffect(() => () => setMessageId(null), []);
  return { messageId, open, close };
}
