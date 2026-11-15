import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { attachments, chatParticipants, chats, messages, uploadIntents } from "@/db/schema";
import { badRequest, notFound, readBody, requireUnlockedUser } from "@/lib/api";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { getObject } from "@/lib/storage";

// Separate opt-in from other AI features: recordings leave the deployment only
// after the user confirms, and secret/timed media are never eligible.
const schema = z.object({ attachmentId: z.uuid(), consent: z.literal(true) });
const MAX_BYTES = 10 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "voiceTranscription", `user:${gate.user.id}`);
  if (limited) return limited;
  const body = await readBody(req, schema);
  if (!body.ok) return body.response;

  const [file] = await db.select({
    key: attachments.key, type: attachments.type, mimeType: attachments.mimeType,
    size: uploadIntents.actualSize, encrypted: attachments.encIv, chatType: chats.type,
    timed: messages.timedSeconds,
  }).from(attachments)
    .innerJoin(messages, eq(messages.id, attachments.messageId))
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .leftJoin(uploadIntents, eq(uploadIntents.objectKey, attachments.key))
    .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, messages.chatId), eq(chatParticipants.userId, gate.user.id)))
    .where(and(eq(attachments.id, body.data.attachmentId), isNull(messages.deletedAt)))
    .limit(1);
  // Do not expose existence or attempt to decrypt protected media.
  if (!file || file.type !== "voice" || !file.key || file.encrypted || file.chatType === "secret" || file.timed) return notFound("Voice message");
  // Attachment metadata is client-supplied. Only the upload intent records a
  // measured size; refuse legacy objects without it before reading storage.
  if (!file.size || file.size > MAX_BYTES) return badRequest("Voice message is too large or its verified size is unavailable");
  const key = process.env.TRANSCRIPTION_OPENAI_API_KEY?.trim();
  if (!key) return NextResponse.json({ error: "Voice transcription is not configured on this server." }, { status: 503 });

  const object = await getObject(file.key);
  if (!object) return notFound("Voice message");
  if (object.body.byteLength !== file.size || object.body.byteLength > MAX_BYTES) return badRequest("Voice message size does not match its verified upload");
  // Fixed provider URL: no user-controlled URL or audio payload can be sent on
  // this server's credentials. Do not persist or log either audio or transcript.
  const form = new FormData();
  const mime = file.mimeType || object.contentType || "audio/webm";
  const extension = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : mime.includes("mpeg") ? "mp3" : mime.includes("wav") ? "wav" : "webm";
  form.set("file", new Blob([Uint8Array.from(object.body)], { type: mime }), `voice.${extension}`);
  form.set("model", "whisper-1");
  try {
    const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) return NextResponse.json({ error: "Transcription provider could not process this voice message." }, { status: 502 });
    const result: unknown = await response.json();
    const text = (result && typeof result === "object" && "text" in result) ? result.text : null;
    if (typeof text !== "string") return NextResponse.json({ error: "Transcription provider returned an invalid response." }, { status: 502 });
    return NextResponse.json({ text: text.slice(0, 20_000) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Transcription service could not be reached. Try again later." }, { status: 502 });
  }
}
