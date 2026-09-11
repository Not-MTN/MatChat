import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { isParticipant, isSecretChat, listSecretChatKeys, secretChatSafetyNumber, upsertSecretKey } from "@/lib/queries";
import { secretKeySchema } from "@/lib/validation";
import { badRequest, forbidden, notFound, readBody, requireUnlockedUser } from "@/lib/api";

/**
 * GET/POST /api/secret/[chatId]/key — the public-key half of the handshake.
 *
 * The server is the key-relay, not the key-holder: it stores and serves PUBLIC
 * keys (which are public by definition), while each client keeps its private
 * key and derives the shared AES key locally. Nothing here can decrypt a
 * message, and nothing here ever sees a private key or a plaintext.
 *
 * GET returns the counterpart's public key (null until they have joined), so a
 * client can tell whether the chat is ready to send/read. POST publishes the
 * caller's own public key, upserting on (chat, user) so a re-publish replaces.
 * Both are participant-gated: a stranger must not be able to read which keys a
 * secret chat is using, or inject a key into a chat they are not in.
 */

function readChatId(ctx: { params: Promise<{ chatId: string }> }): Promise<string | null> {
  return (async () => {
    const { chatId } = await ctx.params;
    return z.uuid().safeParse(chatId).success ? chatId : null;
  })();
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const chatId = await readChatId(ctx);
  if (!chatId) return badRequest("Invalid chat id");
  if (!(await isSecretChat(db, chatId))) return notFound("Chat");
  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const url = new URL(req.url);
  // Which of their devices to compare against. Omitted means "the one they are
  // using now", which is what the chat itself encrypts to.
  const peerDeviceId = url.searchParams.get("peerDeviceId") ?? undefined;
  const myDeviceId = url.searchParams.get("myDeviceId") ?? undefined;

  const keys = await listSecretChatKeys(db, chatId);
  const peerKey = Array.from(keys.entries()).find(([userId]) => userId !== user.id)?.[1] ?? null;

  // The safety number rides the same relay as the keys, and for the same reason:
  // it is derived from public keys only, so the server may compute it — but it
  // is participant-gated (secretChatSafetyNumber checks membership itself), so a
  // stranger cannot read which key pair this chat uses. It is null until BOTH
  // sides have published: with one key there is no pair to fingerprint, and a
  // number invented from a single half would be something to compare that proves
  // nothing.
  const view = await secretChatSafetyNumber(db, chatId, user.id, {
    ...(myDeviceId ? { myDeviceId } : {}),
    ...(peerDeviceId ? { peerDeviceId } : {}),
  });
  return NextResponse.json({
    chatId,
    peerPublicKey: peerKey,
    fingerprint:
      view.state === "ready" ? { digits: view.digits, groups: view.groups } : null,
    keysPublished: view.state === "ready" ? 2 : view.state === "pending" ? view.published : 0,
    /*
     * The device roster, so the verification screen can list every device the
     * other person has and check each one separately. Trusting their phone says
     * nothing about their laptop: a number that quietly covered both would be a
     * number nobody actually compared.
     */
    devices: view.state === "ready" ? view.peerDevices : [],
    myDeviceId: view.state === "ready" ? view.myDeviceId : null,
    peerDeviceId: view.state === "ready" ? view.peerDeviceId : null,
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const chatId = await readChatId(ctx);
  if (!chatId) return badRequest("Invalid chat id");
  if (!(await isSecretChat(db, chatId))) return notFound("Chat");
  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  // Publishing is a write (an upsert), so it gets a bucket like every other
  // mutation. The ceiling is generous: a real client publishes once per device
  // per chat, and the bound is only here to stop an unbounded key-write loop.
  const limited = await enforceLimit(db, "secretKey", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, secretKeySchema);
  if (!parsed.ok) return parsed.response;

  await upsertSecretKey(
    db,
    chatId,
    user.id,
    parsed.data.publicKey,
    parsed.data.deviceId ?? "",
    parsed.data.deviceLabel ?? null
  );
  return NextResponse.json({ ok: true });
}
