"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { toastInfo, toastOk } from "@/lib/ui-toast";
import { useRedeemInvite } from "@/lib/chat-queries";
import type { InvitePreview } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";

/**
 * Invite landing page.
 *
 * Joining is never automatic: the visitor sees which group the link leads to
 * and how many people are in it, then decides. A link that silently added you
 * to a room the moment you clicked it would be a trivial way to drag someone
 * into a group they never agreed to.
 *
 * An unauthenticated visitor never reaches this component — proxy.ts sends
 * them to /login?redirect=/invite/<code> and back here afterwards.
 */
export default function InvitePage() {
  const localizedUi = useUiText();
  const params = useParams<{ code: string }>();
  const code = Array.isArray(params.code) ? params.code[0] : params.code;
  const router = useRouter();
  const redeem = useRedeemInvite();

  // A plain query rather than a hand-rolled effect: it gives us the loading and
  // error states for free and matches how every other screen fetches.
  const preview = useQuery({
    queryKey: ["invite", code],
    queryFn: async (): Promise<InvitePreview> => {
      const res = await fetch(`/api/invites/${encodeURIComponent(code)}`);
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? "This invite link is not valid");
      return body as InvitePreview;
    },
    enabled: !!code,
    retry: false,
  });

  // Set only when redeeming fails, so a link that previews fine but is claimed
  // by someone else in the meantime still explains itself.
  const [joinError, setJoinError] = useState<string | null>(null);

  const group = preview.data ?? null;
  const error =
    joinError ?? (preview.isError ? (preview.error as Error).message : null);

  const join = () => {
    redeem.mutate(code, {
      onSuccess: (result) => {
        toastOk(result.already ? "You're already in this group" : "Joined the group");
        router.push(`/?chat=${encodeURIComponent(result.chatId)}`);
      },
      onError: (err) => {
        const message = (err as Error)?.message || "Couldn't join this group";
        setJoinError(message);
        toastInfo(message);
      },
    });
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-app px-4 py-10">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-panel p-6 text-center">
        {preview.isLoading ? (
          <p className="py-8 text-sm text-fog"><PersianText text={"Checking invite…"} /></p>
        ) : error ? (
          <>
            <h1 className="text-lg font-bold text-ink"><PersianText text={"Invite unavailable"} /></h1>
            <p className="mt-2 text-sm text-mist">{error}</p>
            <button
              onClick={() => router.push("/")}
              className="mt-5 w-full rounded-xl bg-accent py-2.5 text-[14px] font-semibold text-white"
            >
              <PersianText text={"Back to MatChat"} />
            </button>
          </>
        ) : group ? (
          <>
            <div className="flex justify-center">
              <Avatar label={group.name} src={group.image} size={80} rounded="2xl" />
            </div>
            <h1 className="mt-3 text-xl font-bold text-ink">{group.name}</h1>
            <p className="text-[13px] text-mist">
              {group.memberCount} {group.memberCount === 1 ? localizedUi("member") : localizedUi("members")}
            </p>
            {group.description ? (
              <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-mist">
                {group.description}
              </p>
            ) : null}

            {group.alreadyMember ? (
              <button
                onClick={() => router.push(`/?chat=${encodeURIComponent(group.chatId)}`)}
                className="mt-5 w-full rounded-xl bg-accent py-2.5 text-[14px] font-semibold text-white"
              >
                <PersianText text={"Open group"} />
              </button>
            ) : (
              <button
                onClick={join}
                disabled={redeem.isPending}
                className="mt-5 w-full rounded-xl bg-accent py-2.5 text-[14px] font-semibold text-white disabled:opacity-50"
              >
                {redeem.isPending ? "Joining…" : "Join group"}
              </button>
            )}

            <button
              onClick={() => router.push("/")}
              className="mt-2 w-full rounded-xl py-2.5 text-[14px] font-medium text-mist transition-colors hover:text-ink"
            >
              <PersianText text={"Not now"} />
            </button>
          </>
        ) : null}
      </div>
    </main>
  );
}
