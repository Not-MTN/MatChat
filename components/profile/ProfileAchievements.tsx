"use client";
import React from "react";
import { useT } from "@/lib/i18n";
import {
  ACHIEVEMENTS,
  ACHIEVEMENT_TIER_META,
  type AchievementId,
  type ProfileAchievement,
} from "@/lib/profile-achievements";
import {
  ArcadePadIcon,
  CalendarEventIcon,
  MusicNoteIcon,
  QueueListIcon,
  StarBadgeIcon,
  TrophyCupIcon,
} from "@/components/ui/AppIcons";

function AchievementIcon({ id, size = 15 }: { id: AchievementId; size?: number }) {
  switch (id) {
    case "player":
      return <ArcadePadIcon size={size} />;
    case "winner":
      return <TrophyCupIcon size={size} />;
    case "all_rounder":
      return <StarBadgeIcon size={size} />;
    case "listener":
      return <MusicNoteIcon size={size} />;
    case "curator":
      return <QueueListIcon size={size} />;
    case "regular":
      return <CalendarEventIcon size={size} />;
  }
}

/**
 * The achievements block on the full profile.
 *
 * Other people see what has been earned. The owner also sees what has not been
 * yet, each with a bar towards its next tier, because for them the block is
 * also the answer to "what can I do next?".
 */
export function ProfileAchievements({
  achievements,
  isSelf,
}: {
  achievements?: ProfileAchievement[] | null;
  isSelf?: boolean;
}) {
  const t = useT();
  const list = achievements ?? [];
  const earned = list.filter((a) => a.tier);
  if (list.length === 0) return null;
  if (!isSelf && earned.length === 0) return null;

  const shown = isSelf ? list : earned;

  return (
    <div className="rounded-xl border border-white/10 bg-black/25 p-3" data-profile-achievements="">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-sky-300">
          <StarBadgeIcon size={13} />
          <span>{t("Achievements")}</span>
        </span>
        <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-bold">
          {isSelf ? `${earned.length} / ${list.length}` : earned.length} {t("earned")}
        </span>
      </div>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {shown.map((a) => {
          const spec = ACHIEVEMENTS[a.id];
          const tier = a.tier ? ACHIEVEMENT_TIER_META[a.tier] : null;
          const pct =
            a.nextGoal && a.nextGoal > 0 ? Math.min(100, Math.round((a.value / a.nextGoal) * 100)) : 100;
          return (
            <li
              key={a.id}
              data-achievement={a.id}
              data-achievement-tier={a.tier ?? "none"}
              className={`flex items-start gap-2.5 rounded-lg bg-white/5 p-2 ${tier ? "" : "opacity-60"}`}
            >
              <span
                className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2"
                style={{
                  color: tier ? tier.color : "currentColor",
                  borderColor: tier ? tier.color : "rgba(255,255,255,0.25)",
                  backgroundColor: tier ? `${tier.color}22` : "transparent",
                }}
                aria-hidden="true"
              >
                <AchievementIcon id={a.id} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[13px] font-bold">{t(spec.label)}</span>
                  <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider" style={tier ? { color: tier.color } : undefined}>
                    {tier ? t(tier.label) : t("Not yet")}
                  </span>
                </span>
                <span className="block text-[11px] opacity-75">
                  {isSelf ? a.value : `${a.value}+`} {t(isSelf && a.value === 1 ? spec.unitOne : spec.unit)}
                </span>
                {isSelf && a.nextGoal ? (
                  <span className="mt-1.5 flex items-center gap-2">
                    <span
                      className="h-1 flex-1 overflow-hidden rounded-full bg-white/10"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={a.nextGoal}
                      aria-valuenow={Math.min(a.value, a.nextGoal)}
                      aria-label={`${t(spec.label)}: ${a.value} / ${a.nextGoal}`}
                    >
                      <span
                        className="block h-full rounded-full"
                        style={{ width: `${pct}%`, backgroundColor: spec.color }}
                      />
                    </span>
                    <span className="shrink-0 text-[10px] opacity-70">
                      {t("Next")}: {a.nextGoal}
                    </span>
                  </span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
