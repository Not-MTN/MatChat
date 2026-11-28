"use client";

import React from "react";
import type { GameConfigField, GameConfigOption } from "@/lib/games";

/**
 * The host's table settings — the controls, not the law.
 *
 * Every field here is DECLARED by an engine (`configFields`) and every value
 * sent is JUDGED by the same engine's `configSchema` on the server, so this
 * renderer never names a kind: it draws chips, steppers and switches from
 * metadata and stops. Untouched fields stay OUT of the config object — the
 * wire carries only what the host actually chose, and the engine's own
 * presets answer for the rest (which also keeps a "Defaults" reset a no-op
 * send rather than a snapshot that drifts from the engine).
 */

function getPath(obj: Record<string, unknown>, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const [head, ...rest] = path.split(".");
  if (rest.length === 0) {
    return { ...obj, [head]: value };
  }
  const child = (obj[head] ?? {}) as Record<string, unknown>;
  return { ...obj, [head]: setPath(child, rest.join("."), value) };
}

function dropPath(obj: Record<string, unknown>, path: string): Record<string, unknown> {
  const [head, ...rest] = path.split(".");
  if (rest.length === 0) {
    const left = { ...obj };
    delete left[head];
    return left;
  }
  const child = obj[head];
  if (child === null || typeof child !== "object") return obj;
  return { ...obj, [head]: dropPath(child as Record<string, unknown>, rest.join(".")) };
}

const fmtMoney = (v: number): string => `$${v.toLocaleString("en-US")}`; // locale-exempt: game currency is pinned to en-US dollars

/**
 * The seat rule a choice declares, as a sentence — the reason a chip is shut
 * (what the table would need), so a disabled chip can say WHY instead of just
 * looking dead. "Needs exactly 2 players", "Needs 3 or more players",
 * "Needs 4 or more players, an even table".
 */
function seatRuleSentence(rule: NonNullable<GameConfigOption["seatRule"]>): string {
  const parts: string[] = [];
  if (rule.min !== undefined && rule.max !== undefined) {
    parts.push(rule.min === rule.max ? `exactly ${rule.min} players` : `between ${rule.min} and ${rule.max} players`);
  } else if (rule.min !== undefined) {
    parts.push(`${rule.min} or more players`);
  } else if (rule.max !== undefined) {
    parts.push(`at most ${rule.max} players`);
  }
  if (rule.even) parts.push("an even table");
  return parts.length ? `Needs ${parts.join(", ")}` : "";
}

/**
 * Does the table the host is building fit the choice? Only a rule the sheet
 * can judge (a seat count was handed in) can disagree — with no seat count the
 * chip stays open and the engine still decides at creation time.
 */
function seatsDisagree(rule: GameConfigOption["seatRule"] | undefined, seats: number | undefined): boolean {
  if (!rule || seats === undefined) return false;
  if (rule.min !== undefined && seats < rule.min) return true;
  if (rule.max !== undefined && seats > rule.max) return true;
  if (rule.even && seats % 2 !== 0) return true;
  return false;
}

/**
 * The challenge path's answer to "does this config fit THIS table?": strip
 * every select whose chosen option's seat rule the seat count cannot satisfy
 * (the engine's engine-declared seat law is the engine's to enforce — a duel
 * must never ride a five-chair table), and report what fell by label so the
 * caller can toast "Left at the default: …". Steppers and toggles have no
 * seat rule; they ride along. Pure — the input config is never mutated.
 */
export function sanitizeConfigForSeats(
  fields: readonly GameConfigField[],
  value: Record<string, unknown>,
  seats: number
): { config: Record<string, unknown>; dropped: string[] } {
  let config = value;
  const dropped: string[] = [];
  for (const field of fields) {
    if (field.kind !== "select") continue;
    const current = getPath(config, field.id);
    if (typeof current !== "string") continue;
    const opt = (field.options ?? []).find((o) => o.value === current);
    if (!opt || !seatsDisagree(opt.seatRule, seats)) continue;
    config = dropPath(config, field.id);
    dropped.push(field.label);
  }
  return { config, dropped };
}

export function GameConfigFields({
  fields,
  value,
  onChange,
  seats,
}: {
  fields: readonly GameConfigField[];
  /** Only the paths the host has touched; absent = the engine's preset. */
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  /**
   * The chair count the host is building right now (host included). Given it,
   * a select chip whose option declares a seat rule the count cannot satisfy
   * is drawn disabled with the rule as its title — the sheet refuses a duel
   * for a five before the wire ever has to.
   */
  seats?: number;
}) {
  return (
    <div className="flex flex-col gap-2" data-testid="game-config-fields">
      {fields.map((field) => {
        const current = getPath(value, field.id);
        const touched = current !== undefined;
        if (field.kind === "select") {
          const active = typeof current === "string" ? current : typeof field.preset === "string" ? field.preset : null;
          return (
            <div key={field.id} className="game-config-row" data-testid={`game-config-${field.id.replace(/\./g, "-")}`}>
              <div className="min-w-0">
                <p className="game-config-label">{field.label}</p>
                {field.blurb && <p className="game-config-blurb">{field.blurb}</p>}
              </div>
              <div className="game-config-chips">
                {(field.options ?? []).map((opt) => {
                  // The seat-fit guard: a chip whose option declares a table
                  // shape this chair count cannot satisfy is shut (title says
                  // why), so the sheet cannot send a duel to a table of five.
                  const misfit = seatsDisagree(opt.seatRule, seats);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={misfit}
                      title={misfit && opt.seatRule ? seatRuleSentence(opt.seatRule) : opt.blurb}
                      aria-pressed={active === opt.value}
                      data-testid={`game-config-${field.id.replace(/\./g, "-")}-${opt.value}`}
                      className={`game-config-chip ${active === opt.value ? "game-config-chip-on" : ""} ${misfit ? "game-config-chip-off" : ""}`}
                      onClick={() => {
                        if (field.preset === opt.value) onChange(dropPath(value, field.id));
                        else onChange(setPath(value, field.id, opt.value));
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        }
        if (field.kind === "stepper") {
          const num = typeof current === "number" ? current : typeof field.preset === "number" ? field.preset : (field.min ?? 0);
          const clamp = (v: number): number => Math.min(field.max ?? v, Math.max(field.min ?? v, v));
          return (
            <div key={field.id} className="game-config-row" data-testid={`game-config-${field.id.replace(/\./g, "-")}`}>
              <div className="min-w-0">
                <p className="game-config-label">
                  {field.label}
                  {touched && <span className="game-config-set"> · set</span>}
                </p>
                {field.blurb && <p className="game-config-blurb">{field.blurb}</p>}
              </div>
              <div className="game-config-stepper">
                <button
                  type="button"
                  aria-label={`Less ${field.label}`}
                  disabled={num <= (field.min ?? num)}
                  onClick={() => {
                    const next = clamp(num - (field.step ?? 1));
                    if (field.preset === next) onChange(dropPath(value, field.id));
                    else onChange(setPath(value, field.id, next));
                  }}
                >
                  −
                </button>
                <b data-testid={`game-config-${field.id.replace(/\./g, "-")}-value`}>{fmtMoney(num)}</b>
                <button
                  type="button"
                  aria-label={`More ${field.label}`}
                  disabled={num >= (field.max ?? num)}
                  onClick={() => {
                    const next = clamp(num + (field.step ?? 1));
                    if (field.preset === next) onChange(dropPath(value, field.id));
                    else onChange(setPath(value, field.id, next));
                  }}
                >
                  +
                </button>
              </div>
            </div>
          );
        }
        // toggle
        const on = typeof current === "boolean" ? current : field.preset === true;
        return (
          <div key={field.id} className="game-config-row" data-testid={`game-config-${field.id.replace(/\./g, "-")}`}>
            <div className="min-w-0">
              <p className="game-config-label">
                {field.label}
                {touched && <span className="game-config-set"> · set</span>}
              </p>
              {field.blurb && <p className="game-config-blurb">{field.blurb}</p>}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={field.label}
              data-testid={`game-config-${field.id.replace(/\./g, "-")}-switch`}
              className={`game-config-switch ${on ? "game-config-switch-on" : ""}`}
              onClick={() => {
                const next = !on;
                if (field.preset === next) onChange(dropPath(value, field.id));
                else onChange(setPath(value, field.id, next));
              }}
            >
              <i />
            </button>
          </div>
        );
      })}
    </div>
  );
}
