"use client";

import React from "react";
import type { GameConfigField } from "@/lib/games";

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

const fmtMoney = (v: number): string => `$${v.toLocaleString("en-US")}`;

export function GameConfigFields({
  fields,
  value,
  onChange,
}: {
  fields: readonly GameConfigField[];
  /** Only the paths the host has touched; absent = the engine's preset. */
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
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
                {(field.options ?? []).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    title={opt.blurb}
                    aria-pressed={active === opt.value}
                    data-testid={`game-config-${field.id.replace(/\./g, "-")}-${opt.value}`}
                    className={`game-config-chip ${active === opt.value ? "game-config-chip-on" : ""}`}
                    onClick={() => {
                      if (field.preset === opt.value) onChange(dropPath(value, field.id));
                      else onChange(setPath(value, field.id, opt.value));
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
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
