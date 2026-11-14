"use client";
/**
 * Client data layer for platform roles: the official tick, and the staff panel.
 *
 * ── WHY THE TICK IS A SEPARATE, CACHED SET ──────────────────────────────────
 * A tick has to appear next to the same person's name in five places (profile,
 * message header, chat list, search, member rows). The alternative — stamping
 * `verified: true` into every payload that can name a human — is both more wire
 * and a lie with a long tail: a message written years ago would keep claiming its
 * author is an owner after they were demoted. One small cached set, read by
 * whoever renders a name, means a revocation is a revocation everywhere at once.
 *
 * The set holds owners only (see VERIFIED_ROLE in lib/platform-roles.ts), so the
 * cache being readable from devtools leaks exactly what the UI already shows.
 *
 * ── WHY THE STAFF ROSTER IS A DIFFERENT QUERY ───────────────────────────────
 * `useStaff` is the list of *who has power* — sensitive, gated on `staff.read`
 * server-side, and only ever fetched by a panel that has already decided it is
 * openable. It is deliberately not folded into the tick query: the moment one
 * response carries both, the public surface and the private one rot together.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { normalizeRole, type PlatformRole } from "@/lib/platform-roles";
import { musicKeys } from "@/lib/music/client";

export const staffKeys = {
  verified: ["users", "verified"] as const,
  roster: ["admin", "roles"] as const,
  /** 5.13 — the feature-flag list the staff panel renders. */
  flags: ["admin", "flags"] as const,
};

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

type VerifiedAccount = { id: string; username: string };

/**
 * Who is ticked. Fetched once per session and refetched on focus, so a grant or a
 * revocation shows up without a reload — and so a demotion cannot survive as a
 * stale badge.
 */
export function useVerifiedAccounts(enabled = true) {
  return useQuery({
    queryKey: staffKeys.verified,
    enabled,
    staleTime: 5 * 60 * 1000,
    // A failed tick query must not become a red toast: it is decoration, and the
    // retry policy in providers.tsx (retry: 1) already gives it a second chance.
    retry: 1,
    queryFn: () => getJson<{ role: string; accounts: VerifiedAccount[] }>("/api/users/verified"),
  });
}

/**
 * `isOfficial(userId)` for the places that have an id (messages, profiles, member
 * rows) and `isOfficialUsername(handle)` for the ones that only have a handle
 * (search hits, forwarded attribution). Both are pure lookups over the cached set.
 */
export function useOfficialCheck(): (idOrUsername: string | null | undefined) => boolean {
  const query = useVerifiedAccounts();
  const ids = useMemo(
    () => new Set((query.data?.accounts ?? []).map((a) => a.id)),
    [query.data]
  );
  const handles = useMemo(
    () => new Set((query.data?.accounts ?? []).map((a) => a.username.toLowerCase())),
    [query.data]
  );
  return useCallback(
    (idOrUsername) => {
      if (!idOrUsername) return false;
      return ids.has(idOrUsername) || handles.has(idOrUsername.replace(/^@/, "").toLowerCase());
    },
    [ids, handles]
  );
}

export type StaffRow = {
  id: string;
  username: string;
  name: string | null;
  role: PlatformRole;
  /** Their public catalog credit ("Added by …"), if one is set. */
  nickname: string | null;
  since: string | null;
  grantedBy: string | null;
};

export type GrantLogRow = {
  id: string;
  action: string;
  role: string;
  targetUsername: string;
  actorUsername: string | null;
  note: string | null;
  createdAt: string;
};

export type StaffRoster = {
  me: { role: PlatformRole; canGrant: boolean };
  staff: StaffRow[];
  log: GrantLogRow[];
  grantable: PlatformRole[];
};

/**
 * The roster. `enabled` must come from the caller's own role, so a member never
 * issues a request that would only be refused — the same rule the moderation panel
 * follows (see docs/MODERATION.md and verify:ui §32).
 */
export function useStaff(enabled: boolean) {
  return useQuery({
    queryKey: staffKeys.roster,
    enabled,
    queryFn: async () => {
      // `role` is a string on the wire — that is the whole point of normalizing it
      // here rather than asserting it: a role the client has never heard of must
      // read as "member" (no powers, no badge), not as a crash or a blank cell.
      type RawStaffRow = Omit<StaffRow, "role"> & { role: string };
      const raw = await getJson<Omit<StaffRoster, "staff"> & { staff: RawStaffRow[] }>(
        "/api/admin/roles"
      );
      return {
        ...raw,
        me: { ...raw.me, role: normalizeRole(raw.me?.role) },
        staff: raw.staff.map((s) => ({ ...s, role: normalizeRole(s.role) })),
      };
    },
  });
}

/** Grant (or revoke, with role "member"). Returns the refreshed roster. */
export function useGrantStaffRole() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { username: string; role: PlatformRole; note?: string }) =>
      fetch("/api/admin/roles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }).then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
        return body as { ok: true; changed: boolean; staff: StaffRow[]; log: GrantLogRow[] };
      }),
    onSuccess: (data) => {
      // The response already carries the new roster, so merging it into the cache is
      // the instant update without a second round trip. Merged into the existing
      // value rather than replacing it: the POST answers with the roster and the log,
      // while `me` and `grantable` only the GET sends. With no cached roster to
      // merge into, nothing is written — a half-populated object under the roster key
      // is how a later `data.me.role` becomes a crash, and the next mount fetches
      // the real thing anyway.
      queryClient.setQueryData<StaffRoster>(staffKeys.roster, (prev) => (prev ? { ...prev, staff: data.staff, log: data.log } : prev));
      // The tick may have just moved, if somebody became or stopped being an owner.
      void queryClient.invalidateQueries({ queryKey: staffKeys.verified });
      // And the music surface's buttons are drawn from the same ladder: a curator
      // who was just made an admin should not have to reload to see the roster row.
      void queryClient.invalidateQueries({ queryKey: musicKeys.access });
    },
  });
}

/**
 * Set or clear a staff nickname — the public "Added by …" credit on catalog
 * songs and playlists. Owner may relabel anyone; staff may relabel themselves
 * (the server re-decides; this hook only carries the request).
 */
export function useSetStaffNickname() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { username?: string; nickname: string }) =>
      fetch("/api/admin/nickname", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }).then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
        return body as { ok: true; changed: boolean; target: { username: string; nickname: string | null } };
      }),
    onSuccess: () => {
      // The roster row itself…
      void queryClient.invalidateQueries({ queryKey: staffKeys.roster });
      // …and every catalog read that renders the label, so a rename is a
      // rename everywhere at once rather than "new in search, old in Library".
      void queryClient.invalidateQueries({ queryKey: ["music", "catalog"] });
      void queryClient.invalidateQueries({ queryKey: ["music", "playlists"] });
    },
  });
}

/**
 * The feature flags, for the staff toggle screen (5.13).
 *
 * Read with `staff.read` and written with `flags.write` — two different rungs, so
 * an admin who can see the switches but not throw them still gets a truthful
 * list instead of an empty panel. The server decides both; `enabled` here only
 * stops a member's panel from issuing a request that can only be refused.
 */
export type FeatureFlagRow = {
  key: string;
  enabled: boolean;
  /** False when nothing has been stored and the code default is in force. */
  overridden: boolean;
  description: string;
  updatedAt: string | null;
};

export function useFeatureFlags(enabled: boolean) {
  return useQuery({
    queryKey: staffKeys.flags,
    enabled,
    queryFn: () => getJson<{ flags: FeatureFlagRow[] }>("/api/flags"),
  });
}

/**
 * Flip one flag.
 *
 * No optimistic write. Every flag here governs something with a visible effect
 * (previews, animation, the offline cache), and a switch that flips before the
 * server agrees is a switch that lies when the request fails. The list is
 * re-read on success, which is also what makes `overridden` become true.
 */
export function useSetFeatureFlag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { key: string; enabled: boolean }) =>
      fetch("/api/flags", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }).then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
        return body as { flag: FeatureFlagRow };
      }),
    onSuccess: (data) => {
      queryClient.setQueryData<{ flags: FeatureFlagRow[] }>(staffKeys.flags, (prev) =>
        prev ? { flags: prev.flags.map((f) => (f.key === data.flag.key ? data.flag : f)) } : prev
      );
    },
  });
}
