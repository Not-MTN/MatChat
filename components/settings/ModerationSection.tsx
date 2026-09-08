"use client";
import React, { useState } from "react";
import { toast } from "sonner";
import {
  useAdminReportDetail,
  useAdminReports,
  useMe,
  useResolveReport,
  type AdminReport,
} from "@/lib/chat-queries";

/**
 * The moderation queue, for the one kind of user who can open it.
 *
 * It lives inside the security panel rather than on a route of its own because that
 * is where an operator already proves who they are, and because the surface is
 * small on purpose: a queue of reports is a *reading* tool. The row expands into the
 * bounded snapshot the API is willing to give — the reported message alone, or the
 * reported person's public profile — never the chat around it.
 *
 * Two honest limits are printed in the panel itself rather than left in a comment:
 * every open here is logged against the operator's id, and this UI cannot
 * suspend, delete or mute anybody, because the request path enforces none of those
 * states. A button that claimed otherwise would be the worst part of this feature.
 */
export function ModerationSection() {
  const { data: me } = useMe();
  const isAdminUser = me?.role === "admin";
  const { data: queue } = useAdminReports(isAdminUser);
  const [openId, setOpenId] = useState<string | null>(null);
  const { data: detail } = useAdminReportDetail(openId);
  const resolve = useResolveReport();

  if (!isAdminUser) return null;
  const rows: AdminReport[] = queue?.reports ?? [];

  const act = (status: "dismissed" | "actioned") => {
    if (!openId) return;
    resolve.mutate(
      { id: openId, status },
      {
        onSuccess: (result) => {
          setOpenId(null);
          toast(result.resolved ? `Report ${status}` : "Another operator got there first");
        },
        onError: (err) => toast.error(err instanceof Error ? err.message : "Could not update that report"),
      }
    );
  };

  return (
    <section className="mt-5 border-t border-line pt-5">
      <h3 className="text-[13px] font-semibold uppercase tracking-wide text-mist">
        Moderation {queue?.openCount ? `· ${queue.openCount} open` : ""}
      </h3>
      <p className="mt-1 text-[13px] leading-snug text-mist">
        Reports wait here until someone dispositions them. Opening one is logged with
        your id, because you are about to read a private message you are not party to.
      </p>

      {rows.length === 0 ? (
        <p className="mt-2 text-[13.5px] text-mist">Nothing open.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {rows.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                onClick={() => setOpenId(openId === row.id ? null : row.id)}
                className={`w-full rounded-xl px-2 py-1.5 text-left text-[13.5px] transition-colors hover:bg-hover-2 ${
                  openId === row.id ? "bg-hover-2" : ""
                }`}
              >
                <span className="font-semibold text-ink">{row.reason.replace(/_/g, " ")}</span>
                <span className="text-mist">
                  {" "}
                  · {row.targetType} · {new Date(row.createdAt).toLocaleString()}
                </span>
                {row.reporter ? <span className="text-mist"> · from {row.reporter.label}</span> : null}
              </button>

              {openId === row.id && (
                <div className="mt-1 rounded-xl border border-line bg-canvas p-2.5">
                  {row.details ? (
                    <p className="whitespace-pre-wrap text-[13px] text-ink">{row.details}</p>
                  ) : (
                    <p className="text-[13px] italic text-mist">No extra note from the reporter.</p>
                  )}
                  <div className="mt-2 text-[13px] text-ink">
                    {detail?.target.kind === "message" &&
                      (detail.target.exists ? (
                        <>
                          <div className="font-semibold text-mist">Reported message</div>
                          <p className="mt-0.5 whitespace-pre-wrap">
                            {typeof detail.target.content === "string"
                              ? detail.target.content
                              : detail.target.deletedAt
                                ? "(deleted by its author)"
                                : "(no text — media or sticker)"}
                          </p>
                        </>
                      ) : (
                        <p className="text-mist">The message is gone from the database.</p>
                      ))}
                    {detail?.target.kind === "user" &&
                      (detail.target.exists ? (
                        <p>
                          @{String(detail.target.username ?? "unknown")} ·{" "}
                          {String(detail.target.accountStatus ?? "active")}
                        </p>
                      ) : (
                        <p className="text-mist">That account no longer exists.</p>
                      ))}
                    {!detail ? <p className="text-mist italic">Loading…</p> : null}
                  </div>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => act("dismissed")}
                      disabled={resolve.isPending}
                      className="rounded-xl border border-line px-2.5 py-1.5 text-[13px] font-semibold text-ink hover:bg-hover-2 disabled:opacity-50"
                    >
                      Dismiss
                    </button>
                    <button
                      type="button"
                      onClick={() => act("actioned")}
                      disabled={resolve.isPending}
                      className="rounded-xl bg-accent px-2.5 py-1.5 text-[13px] font-semibold text-white disabled:opacity-50"
                    >
                      Mark actioned
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <p className="mt-2 text-[12px] leading-snug text-mist">
        MatChat records the decision and who made it. It cannot suspend or delete an
        account from here — the request path enforces none of those states, so a button
        for them would only look like it did something.
      </p>
    </section>
  );
}
