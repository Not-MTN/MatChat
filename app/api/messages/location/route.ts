import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { forbidden, readBody, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { createMessage, findMessageByClientKey, getMessageForUser, isUniqueViolation, mayPostInChat } from "@/lib/queries";
import { sendLocationSchema } from "@/lib/validation";
import { announceMessage } from "@/lib/send";
import { logger } from "@/lib/log";

/**
 * POST /api/messages/location — share where you are standing.
 *
 * WHAT THE SERVER DOES NOT DO, and this is the part worth stating: it does not
 * look the coordinates up, does not resolve an address, does not fetch a map tile,
 * and does not keep a trail. Those would each need a third-party key or an outbound
 * request from the request path, and an outbound request built from a user's
 * numbers is a new way for the server to be pointed at an address it should not
 * reach (the lesson from the link-preview work, applied to a coordinate pair).
 *
 * So the row stores `{ latitude, longitude, label }` in `messages.metadata`, and
 * the bubble renders a link that opens the public map SITE — a navigation, from the
 * reader's own browser, with the reader's own consent. Accuracy is capped to ~3
 * decimal places on the way in: 0.001° is roughly 100 m, which answers "where's
 * the café", while six decimals would pin a doorway for as long as the chat exists.
 */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "locationSend", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, sendLocationSchema);
  if (!parsed.ok) return parsed.response;
  const { chatId, latitude, longitude, label, replyToId, clientKey } = parsed.data;

  const post = await mayPostInChat(db, chatId, user.id);
  if (post !== "ok") return forbidden();

  if (replyToId) {
    // `mayPostInChat` already proved membership plus the channel/blocked rules;
    // this second read only proves the target exists in THIS chat, so a chat id
    // cannot be used to quote a message from somewhere the sender is not.
    const replied = await getMessageForUser(db, replyToId, user.id);
    if (!replied || replied.chatId !== chatId) {
      return NextResponse.json({ error: "Reply target not found" }, { status: 404 });
    }
  }

  const metadata = {
    location: {
      latitude: roundToDeg(latitude, 3),
      longitude: roundToDeg(longitude, 3),
      ...(label ? { label: label.slice(0, 120) } : {}),
    },
  };

  let message: Awaited<ReturnType<typeof createMessage>>;
  try {
    message = await createMessage(db, chatId, user.id, label?.trim() || null, {
      type: "location",
      replyToId: replyToId ?? null,
      clientKey: clientKey ?? null,
      metadata,
    });
  } catch (err) {
    // Same race the text send handles: two retries in flight, the loser hits the
    // unique index, and the answer is the row that won.
    if (!clientKey || !isUniqueViolation(err)) throw err;
    const winner = await findMessageByClientKey(db, chatId, user.id, clientKey);
    if (!winner) throw err;
    return NextResponse.json(winner, { headers: { "x-matchat-replay": "1" } });
  }

  logger.info("location shared", { code: "location_shared", chatId, precision: 3 });

  await announceMessage(db, {
    chatId,
    message,
    sender: user,
    content: label ?? null,
    previewOverride: label ? `Location: ${label}` : "Shared a location",
  });

  return NextResponse.json(message, { status: 201 });
}

/** Fixed decimals, not `toFixed`: a string in a number column is a bug waiting. */
function roundToDeg(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
