import { and, asc, eq, gt, lt } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  chatParticipants,
  chats,
  users,
  voiceRoomParticipants,
  voiceRoomSignals,
} from "@/db/schema";
import { blockedUserIds } from "@/lib/privacy-queries";

/** Active voice room participants must heartbeat at least once every 45s. */
export const VOICE_ROOM_TTL_MS = 45_000;
/** Ephemeral WebRTC SDP/ICE signals expire after 60s. */
export const VOICE_SIGNAL_TTL_MS = 60_000;
/** Browser P2P audio mesh cap to keep CPU & upstream bandwidth light for everyone. */
export const MAX_VOICE_ROOM_PEERS = 8;

export type VoiceParticipantSummary = {
  userId: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  avatarDecoration: string | null;
  muted: boolean;
  deafened: boolean;
  screenSharing: boolean;
  djMode: boolean;
  joinedAt: string;
};

export type VoiceSignalEnvelope = {
  id: number;
  senderId: string;
  recipientId: string;
  kind:
    | "offer"
    | "answer"
    | "ice"
    | "soundboard"
    | "reaction"
    | "ring"
    | "decline"
    | "camera";
  payload: Record<string, unknown>;
  createdAt: string;
};

/**
 * Free public STUN servers ($0 infrastructure cost) for browser-to-browser P2P
 * WebRTC audio mesh in group voice lounges.
 */
export function buildVoiceIceServers(_userId?: string): RTCIceServer[] {
  void _userId;
  return [
    {
      urls: [
        "stun:stun.l.google.com:19302",
        "stun:stun1.l.google.com:19302",
        "stun:stun.cloudflare.com:3478",
      ],
    },
  ];
}

export async function assertGroupVoiceAccess(
  db: Db,
  chatId: string,
  userId: string
): Promise<"ok" | "not-found" | "forbidden"> {
  const [chat] = await db
    .select({ type: chats.type })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  if (!chat || chat.type !== "group") return "not-found";

  const [part] = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(
      and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId))
    )
    .limit(1);
  if (!part) return "forbidden";
  return "ok";
}

/**
 * Access check for both Group Voice/Video Lounges AND 1:1 Private Direct Calls.
 * Secret chats, broadcast channels, saved-message spaces, and blocked 1:1 peers are rejected.
 */
export async function assertChatCallAccess(
  db: Db,
  chatId: string,
  userId: string
): Promise<"ok" | "not-found" | "forbidden"> {
  const [chat] = await db
    .select({ type: chats.type })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  if (!chat || (chat.type !== "group" && chat.type !== "direct")) {
    return "not-found";
  }

  const members = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(eq(chatParticipants.chatId, chatId));

  if (!members.some((m) => m.userId === userId)) return "forbidden";

  if (chat.type === "direct") {
    const barred = await blockedUserIds(db, userId);
    const peer = members.find((m) => m.userId !== userId);
    if (peer && barred.has(peer.userId)) return "forbidden";
  }
  return "ok";
}

export async function sweepStaleVoiceParticipants(
  db: Db,
  chatId: string
): Promise<void> {
  const cutoff = new Date(Date.now() - VOICE_ROOM_TTL_MS);
  await db
    .delete(voiceRoomParticipants)
    .where(
      and(
        eq(voiceRoomParticipants.chatId, chatId),
        lt(voiceRoomParticipants.heartbeatAt, cutoff)
      )
    );
}

export async function listVoiceRoomParticipants(
  db: Db,
  chatId: string,
  viewerId: string
): Promise<VoiceParticipantSummary[]> {
  await sweepStaleVoiceParticipants(db, chatId);

  const [rows, barred] = await Promise.all([
    db
      .select({
        userId: voiceRoomParticipants.userId,
        muted: voiceRoomParticipants.muted,
        deafened: voiceRoomParticipants.deafened,
        screenSharing: voiceRoomParticipants.screenSharing,
        djMode: voiceRoomParticipants.djMode,
        joinedAt: voiceRoomParticipants.joinedAt,
        username: users.username,
        name: users.name,
        displayName: users.displayName,
        image: users.image,
        avatarDecoration: users.avatarDecoration,
      })
      .from(voiceRoomParticipants)
      .innerJoin(users, eq(users.id, voiceRoomParticipants.userId))
      .where(eq(voiceRoomParticipants.chatId, chatId))
      .orderBy(asc(voiceRoomParticipants.joinedAt)),
    blockedUserIds(db, viewerId),
  ]);

  return rows
    .filter((r) => r.userId === viewerId || !barred.has(r.userId))
    .map((r) => ({
      userId: r.userId,
      username: r.username,
      name: r.name,
      displayName: r.displayName,
      image: r.image,
      avatarDecoration: r.avatarDecoration,
      muted: r.muted,
      deafened: r.deafened,
      screenSharing: r.screenSharing,
      djMode: r.djMode,
      joinedAt: r.joinedAt.toISOString(),
    }));
}

export async function joinOrHeartbeatVoiceRoom(
  db: Db,
  chatId: string,
  userId: string,
  state: {
    muted: boolean;
    deafened: boolean;
    screenSharing?: boolean;
    djMode?: boolean;
  }
): Promise<
  | { ok: true; participants: VoiceParticipantSummary[] }
  | { ok: false; reason: "full" }
> {
  await sweepStaleVoiceParticipants(db, chatId);

  const existingRows = await db
    .select({ userId: voiceRoomParticipants.userId })
    .from(voiceRoomParticipants)
    .where(eq(voiceRoomParticipants.chatId, chatId));

  const alreadyIn = existingRows.some((r) => r.userId === userId);
  if (!alreadyIn && existingRows.length >= MAX_VOICE_ROOM_PEERS) {
    return { ok: false, reason: "full" };
  }

  const now = new Date();
  await db
    .insert(voiceRoomParticipants)
    .values({
      chatId,
      userId,
      muted: state.muted,
      deafened: state.deafened,
      screenSharing: Boolean(state.screenSharing),
      djMode: Boolean(state.djMode),
      joinedAt: now,
      heartbeatAt: now,
    })
    .onConflictDoUpdate({
      target: [voiceRoomParticipants.chatId, voiceRoomParticipants.userId],
      set: {
        muted: state.muted,
        deafened: state.deafened,
        screenSharing: Boolean(state.screenSharing),
        djMode: Boolean(state.djMode),
        heartbeatAt: now,
      },
    });

  const participants = await listVoiceRoomParticipants(db, chatId, userId);
  return { ok: true, participants };
}

export async function leaveVoiceRoom(
  db: Db,
  chatId: string,
  userId: string
): Promise<void> {
  await Promise.all([
    db
      .delete(voiceRoomParticipants)
      .where(
        and(
          eq(voiceRoomParticipants.chatId, chatId),
          eq(voiceRoomParticipants.userId, userId)
        )
      ),
    db
      .delete(voiceRoomSignals)
      .where(
        and(
          eq(voiceRoomSignals.chatId, chatId),
          eq(voiceRoomSignals.recipientId, userId)
        )
      ),
    db.delete(voiceRoomSignals).where(eq(voiceRoomSignals.senderId, userId)),
  ]);
}

export async function sendVoiceSignal(
  db: Db,
  input: {
    chatId: string;
    senderId: string;
    recipientId: string;
    kind: VoiceSignalEnvelope["kind"];
    payload: Record<string, unknown>;
  }
): Promise<{ ok: true; id: number } | { ok: false; reason: string }> {
  if (input.senderId === input.recipientId) {
    return { ok: false, reason: "Cannot signal yourself" };
  }

  const barred = await blockedUserIds(db, input.senderId);
  if (barred.has(input.recipientId)) {
    return { ok: false, reason: "Recipient unavailable" };
  }

  if (input.kind === "ring" || input.kind === "decline") {
    const members = await db
      .select({ userId: chatParticipants.userId })
      .from(chatParticipants)
      .where(eq(chatParticipants.chatId, input.chatId));
    const memberSet = new Set(members.map((m) => m.userId));
    if (!memberSet.has(input.senderId) || !memberSet.has(input.recipientId)) {
      return { ok: false, reason: "Both peers must belong to this chat" };
    }
  } else {
    const cutoff = new Date(Date.now() - VOICE_ROOM_TTL_MS);
    const activePeers = await db
      .select({ userId: voiceRoomParticipants.userId })
      .from(voiceRoomParticipants)
      .where(
        and(
          eq(voiceRoomParticipants.chatId, input.chatId),
          gt(voiceRoomParticipants.heartbeatAt, cutoff)
        )
      );
    const activeSet = new Set(activePeers.map((p) => p.userId));
    if (!activeSet.has(input.senderId) || !activeSet.has(input.recipientId)) {
      return { ok: false, reason: "Both peers must be active in the voice lounge" };
    }
  }

  const [row] = await db
    .insert(voiceRoomSignals)
    .values({
      chatId: input.chatId,
      senderId: input.senderId,
      recipientId: input.recipientId,
      kind: input.kind,
      payload: input.payload,
    })
    .returning({ id: voiceRoomSignals.id });

  return { ok: true, id: Number(row!.id) };
}

export async function pollVoiceSignals(
  db: Db,
  chatId: string,
  recipientId: string,
  afterId = 0
): Promise<{ signals: VoiceSignalEnvelope[]; cursor: number }> {
  const signalCutoff = new Date(Date.now() - VOICE_SIGNAL_TTL_MS);

  await db
    .delete(voiceRoomSignals)
    .where(
      and(
        eq(voiceRoomSignals.chatId, chatId),
        eq(voiceRoomSignals.recipientId, recipientId),
        lt(voiceRoomSignals.createdAt, signalCutoff)
      )
    );

  const [rows, barred] = await Promise.all([
    db
      .select()
      .from(voiceRoomSignals)
      .where(
        and(
          eq(voiceRoomSignals.chatId, chatId),
          eq(voiceRoomSignals.recipientId, recipientId),
          gt(voiceRoomSignals.id, afterId)
        )
      )
      .orderBy(asc(voiceRoomSignals.id))
      .limit(100),
    blockedUserIds(db, recipientId),
  ]);

  const signals: VoiceSignalEnvelope[] = rows
    .filter(
      (r) =>
        !barred.has(r.senderId) &&
        (r.kind === "offer" ||
          r.kind === "answer" ||
          r.kind === "ice" ||
          r.kind === "soundboard" ||
          r.kind === "reaction" ||
          r.kind === "ring" ||
          r.kind === "decline" ||
          r.kind === "camera")
    )
    .map((r) => ({
      id: Number(r.id),
      senderId: r.senderId,
      recipientId: r.recipientId,
      kind: r.kind as VoiceSignalEnvelope["kind"],
      payload: (r.payload ?? {}) as Record<string, unknown>,
      createdAt: r.createdAt.toISOString(),
    }));

  const lastRow = rows[rows.length - 1];
  const cursor = lastRow ? Number(lastRow.id) : afterId;
  return { signals, cursor };
}

export async function broadcastVoiceRoomEffect(
  db: Db,
  input: {
    chatId: string;
    senderId: string;
    kind: "soundboard" | "reaction" | "camera";
    payload: Record<string, unknown>;
  }
): Promise<{ ok: true; sent: number } | { ok: false; reason: string }> {
  const cutoff = new Date(Date.now() - VOICE_ROOM_TTL_MS);
  const [activePeers, barred] = await Promise.all([
    db
      .select({ userId: voiceRoomParticipants.userId })
      .from(voiceRoomParticipants)
      .where(
        and(
          eq(voiceRoomParticipants.chatId, input.chatId),
          gt(voiceRoomParticipants.heartbeatAt, cutoff)
        )
      ),
    blockedUserIds(db, input.senderId),
  ]);
  const activeSet = new Set(activePeers.map((p) => p.userId));
  if (!activeSet.has(input.senderId)) {
    return { ok: false, reason: "Join the voice lounge first" };
  }
  const targets = activePeers
    .map((p) => p.userId)
    .filter((uid) => uid !== input.senderId && !barred.has(uid));

  if (targets.length > 0) {
    await db.insert(voiceRoomSignals).values(
      targets.map((recipientId) => ({
        chatId: input.chatId,
        senderId: input.senderId,
        recipientId,
        kind: input.kind,
        payload: input.payload,
      }))
    );
  }
  return { ok: true, sent: targets.length };
}
