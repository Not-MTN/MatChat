import type { Seat, StateEnvelope } from "./types";

/** Private event log, stored atomically with the position. Never send it to a client. */
export type ReplayLog = { initial: Record<string, unknown>; events: { seat: Seat; move?: unknown; concede?: true }[] };
const KEY = "__replay";
export function withoutReplay(raw: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...raw };
  delete copy[KEY];
  delete copy.__replayIncomplete;
  return copy;
}
export function appendReplay(raw: Record<string, unknown>, next: StateEnvelope, moveCount: number, event: ReplayLog["events"][number]): Record<string, unknown> {
  const prior = raw[KEY] as ReplayLog | undefined;
  const log = moveCount === 0 ? { initial: withoutReplay(raw), events: [] } : prior;
  const clean = withoutReplay(next as unknown as Record<string, unknown>);
  if (!log || !Array.isArray(log.events) || log.events.length !== moveCount || log.events.length >= 1000) return { ...clean, __replayIncomplete: true };
  const updated = { initial: log.initial, events: [...log.events, event] };
  // Replay is optional: never refuse a legal move because history is too large.
  if (JSON.stringify(updated).length > 512_000) return { ...clean, __replayIncomplete: true };
  return { ...clean, [KEY]: updated };
}
export function readReplay(raw: Record<string, unknown>): ReplayLog | null {
  const log = raw[KEY] as ReplayLog | undefined;
  return log && log.initial && typeof log.initial === "object" && Array.isArray(log.events) && log.events.length <= 1000 ? log : null;
}
