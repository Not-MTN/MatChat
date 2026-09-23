import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { logger } from "@/lib/log";
import { requireUnlockedUser, readBody, readQuery, badRequest, notFound } from "@/lib/api";
import { announceMessage } from "@/lib/send";
import { enforceLimit } from "@/lib/rate-limit";
import { gameChallengeSchema, gameListQuerySchema } from "@/lib/games/schemas";
import { kindLabel } from "@/lib/games";
import {
  createGameChallenge,
  gameStats,
  HISTORY_PAGE_SIZE,
  listGameHistory,
  listMyGames,
} from "@/lib/games/queries";

/**
 * Game sessions — the hub list (GET) and the challenge (POST).
 *
 * POST /api/games — `{ opponentId, kind, clientKey? }` → 201 with
 * `{ ok, chatId, game, message, existed }`. The card message is server-minted
 * (queries layer) so the transcript and the session can never disagree, and
 * `clientKey` makes a lost response replay-safe via the message idempotency
 * machinery. 200 instead of 201 on an `existed` replay — a retry must not look
 * like a second event to the client. The blocking matrix and the rate limit are
 * enforced server-side; a 403/429 here carries the same vocabulary as
 * POST /api/chats so clients can share one handler.
 *
 * GET /api/games — `?scope=mine|history&before=&limit=&stats=1` →
 * `{ games, stats?, nextBefore? }`. One joined select for the list (no N+1);
 * `stats=1` adds the lifetime W/L/D aggregate as one extra COUNT. `nextBefore`
 * is returned on a full history page and is the keyset cursor for the next one.
 *
 * Deliberately no rate limit on GET: it is a read with no fan-out, the poll
 * and message GETs are unlimited for the same reason, and the hub refetches on
 * mount — metering a mount would punish the cheapest possible client.
 */

export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const parsed = readQuery(req, gameListQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { scope, before, limit, stats } = parsed.data;

  try {
    if (scope === "history") {
      // The wire cursor is an ISO string (z.iso.datetime); the query speaks Date.
      const beforeDate = before ? new Date(before) : null;
      const rows = await listGameHistory(db, user.id, { before: beforeDate, limit });
      // A FULL page means there is probably more; the oldest row's createdAt is
      // the next keyset cursor. Half-full pages return none — nothing follows.
      const pageSize = Math.min(limit ?? HISTORY_PAGE_SIZE, 50);
      const nextBefore = rows.length >= pageSize ? rows[rows.length - 1].createdAt : undefined;
      return NextResponse.json({ games: rows, nextBefore });
    }
    const games = await listMyGames(db, user.id);
    const withStats = stats ? await gameStats(db, user.id) : undefined;
    return NextResponse.json({ games, stats: withStats });
  } catch (error) {
    logger.error("games list failed", error, { code: "games_list_failed" });
    return NextResponse.json({ error: "Failed to load games" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "gameChallenge", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, gameChallengeSchema);
  if (!parsed.ok) return parsed.response;
  const { opponentId, opponentIds, kind, aiMode, config, clientKey } = parsed.data;

  try {
    const created = await createGameChallenge(db, {
      challengerId: user.id,
      opponentId: opponentId ?? opponentIds?.[0],
      opponentIds,
      kind,
      aiMode,
      config,
      clientKey,
    });
    if (!created.ok) {
      if (created.reason === "self") return badRequest("Cannot challenge yourself");
      if (created.reason === "no-user") return notFound("User");
      // The engine's configSchema is the judge — its own sentence (the move
      // route's style) tells the host exactly which setting was refused.
      if (created.reason === "config") {
        return badRequest(created.detail ?? "Those settings aren't available for this game.");
      }
      // The computer exists (fixed user id) but this kind has no bot, or the
      // challenge named no difficulty: 400, because refetching will not grow
      // a brain into a kind.
      if (created.reason === "no-bot") return badRequest("The computer can't take that challenge");
      // The two blocked verdicts stay distinguishable for the same reason they
      // do in POST /api/chats: one is actionable (unblock to play), the other
      // deliberately says nothing about the other side's block list.
      if (created.reason === "blocked") {
        return NextResponse.json(
          { error: "You have blocked this person. Unblock them to start a game." },
          { status: 403 }
        );
      }
      if (created.reason === "blocked-by") {
        return NextResponse.json({ error: "You can't start a game with this person." }, { status: 403 });
      }
      return badRequest("Unknown game");
    }

    // The card message exists before this line and survives it (announceMessage
    // swallows its own failures): worst case is a missing push notification,
    // never a missing or phantom game. The preview override keeps the
    // notification and the chat list saying "challenge" instead of "".
    await announceMessage(db, {
      chatId: created.chatId,
      message: created.message,
      sender: {
        id: user.id,
        name: user.name ?? "",
        displayName: user.displayName ?? null,
        username: user.username ?? null,
      },
      content: null,
      previewOverride: `🎮 ${kindLabel(created.view.kind)} challenge`,
    });

    return NextResponse.json(
      {
        ok: true,
        chatId: created.chatId,
        game: created.view,
        message: created.message,
        existed: created.existed,
      },
      { status: created.existed ? 200 : 201 }
    );
  } catch (error) {
    logger.error("game challenge failed", error, { code: "game_challenge_failed" });
    return NextResponse.json({ error: "Failed to start game" }, { status: 500 });
  }
}
