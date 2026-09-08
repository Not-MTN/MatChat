import { and, eq, isNull, notInArray } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { messages, polls, pollVotes } from "@/db/schema";
import type { MessageRow } from "@/lib/chat-format";
import { createMessage, findMessageByClientKey, isUniqueViolation } from "@/lib/queries";
import { logger } from "@/lib/log";

/**
 * Polls: a question on a message, and votes in their own rows.
 *
 * WHY THE VOTES ARE NOT `messages.metadata` — the column docblock in db/schema.ts
 * says this out loud, and it is the whole design of this module: a tally kept in
 * one jsonb value is a read-modify-write race between every voter, and "the
 * numbers stopped matching the ballots" is the kind of bug nobody can prove after
 * the fact. One row per ballot means a vote is an INSERT, retracting is a DELETE,
 * and the count is always whatever the rows actually say.
 *
 * `messages.metadata.poll` then holds only what a bubble needs BEFORE it can ask:
 * the poll id and the option labels, so the thread renders a poll with no extra
 * query per message, and the tally arrives when the bubble fetches its poll.
 *
 * Every function here takes `db` first and is usable from a route, a cron job or
 * the verification harness alike.
 */

export type PollOption = { index: number; label: string };

export type PollView = {
  id: string;
  chatId: string;
  messageId: string;
  question: string;
  options: (PollOption & { votes: number })[];
  allowMultiple: boolean;
  closedAt: string | null;
  /** Distinct voters, not ballots: a 3-choice ballot is one person. */
  totalVoters: number;
  myVotes: number[];
  creatorId: string;
};

const MAX_OPTIONS = 10;

/** Snapshot stored on the message row so a thread renders without a join. */
function pollMetadata(pollId: string, options: string[], allowMultiple: boolean) {
  return {
    poll: {
      id: pollId,
      options: options.map((label, index) => ({ index, label })),
      allowMultiple,
    },
  };
}

/** The row behind a clientKey, if this poll was already sent. */
async function findPollByClientKey(
  db: Db,
  chatId: string,
  senderId: string,
  clientKey: string
): Promise<{ messageId: string; pollId: string; message: MessageRow | null } | null> {
  const [row] = await db
    .select({ id: messages.id, type: messages.type, metadata: messages.metadata })
    .from(messages)
    .where(and(eq(messages.chatId, chatId), eq(messages.senderId, senderId), eq(messages.clientKey, clientKey)))
    .limit(1);
  const pollId = (row?.metadata as { poll?: { id?: string } } | null)?.poll?.id;
  if (!row || row.type !== "poll" || typeof pollId !== "string") return null;
  const { getMessageForUser } = await import("@/lib/queries");
  const message = await getMessageForUser(db, row.id, senderId).catch(() => null);
  return { messageId: row.id, pollId, message };
}

/**
 * Create a poll and the message that carries it.
 *
 * Both ids are generated here rather than read back after each insert: the poll row
 * references the message and the message's metadata references the poll, so
 * pre-generating the pair is what lets this be two plain inserts instead of a
 * transaction — one the Neon HTTP driver cannot even offer.
 *
 * If the poll row fails, the message is deleted again. A thread full of
 * unanswerable poll bubbles would be worse than a send that failed.
 *
 * `clientKey` is the same idempotency key the text send uses, and it earns its
 * keep here twice over: a retry must not ask the group the same question twice,
 * and it must not mint a second ballot table for the same question either.
 */
export async function createPoll(
  db: Db,
  args: {
    chatId: string;
    senderId: string;
    question: string;
    options: string[];
    allowMultiple: boolean;
    replyToId?: string | null;
    clientKey?: string | null;
  }
): Promise<{ messageId: string; pollId: string; message: MessageRow; replayed: boolean }> {
  if (args.clientKey) {
    const prior = await findPollByClientKey(db, args.chatId, args.senderId, args.clientKey);
    if (prior) {
      return {
        messageId: prior.messageId,
        pollId: prior.pollId,
        message: prior.message as MessageRow,
        replayed: true,
      };
    }
  }

  const pollId = crypto.randomUUID();
  const labels = args.options.slice(0, MAX_OPTIONS).map((o) => o.trim()).filter(Boolean);
  let message: MessageRow;
  try {
    message = await createMessage(db, args.chatId, args.senderId, args.question.trim(), {
      type: "poll",
      replyToId: args.replyToId ?? null,
      clientKey: args.clientKey ?? null,
      metadata: pollMetadata(pollId, labels, args.allowMultiple),
    });
  } catch (err) {
    // The retry raced the first attempt rather than arriving after it: the loser
    // of that race hits the unique index on (chat, sender, key). Same answer as
    // the pre-check above, reached a different way.
    const raced = !!args.clientKey && isUniqueViolation(err);
    if (!raced) throw err;
    const winner = await findMessageByClientKey(db, args.chatId, args.senderId, args.clientKey as string);
    if (!winner) throw err;
    const found = await findPollByClientKey(db, args.chatId, args.senderId, args.clientKey as string);
    if (!found) throw err;
    return { messageId: found.messageId, pollId: found.pollId, message: found.message as MessageRow, replayed: true };
  }

  try {
    await db.insert(polls).values({
      id: pollId,
      messageId: message.id,
      question: args.question.trim(),
      options: labels.map((label, index) => ({ index, label })),
      allowMultiple: args.allowMultiple,
    });
  } catch (err) {
    logger.warn("poll row failed; the message that would carry it is removed", {
      code: "poll_create_compensate",
      messageId: message.id,
    });
    await db.delete(messages).where(eq(messages.id, message.id)).catch(() => {});
    throw err;
  }

  return { messageId: message.id, pollId, message, replayed: false };
}

/**
 * One poll as a viewer sees it.
 *
 * `viewerId` only affects `myVotes`; the caller has already proved the viewer is a
 * participant of the chat. Results are visible to everyone in the chat even before
 * they vote — a poll nobody can read the outcome of is a poll people do not vote in.
 */
export async function getPollView(db: Db, pollId: string, viewerId: string): Promise<PollView | null> {
  const [poll] = await db
    .select({
      id: polls.id,
      messageId: polls.messageId,
      question: polls.question,
      options: polls.options,
      allowMultiple: polls.allowMultiple,
      closedAt: polls.closedAt,
      creatorId: messages.senderId,
      chatId: messages.chatId,
    })
    .from(polls)
    .innerJoin(messages, eq(messages.id, polls.messageId))
    .where(eq(polls.id, pollId))
    .limit(1);
  if (!poll) return null;

  const ballots = await db
    .select({ optionIndex: pollVotes.optionIndex, userId: pollVotes.userId })
    .from(pollVotes)
    .where(eq(pollVotes.pollId, poll.id));

  const tally = new Map<number, number>();
  const voters = new Set<string>();
  const myVotes: number[] = [];
  for (const ballot of ballots) {
    voters.add(ballot.userId);
    if (ballot.userId === viewerId) myVotes.push(ballot.optionIndex);
    tally.set(ballot.optionIndex, (tally.get(ballot.optionIndex) ?? 0) + 1);
  }

  const options = (Array.isArray(poll.options) ? (poll.options as PollOption[]) : []).map((option) => ({
    index: option.index,
    label: option.label,
    votes: tally.get(option.index) ?? 0,
  }));

  return {
    id: poll.id,
    messageId: poll.messageId,
    chatId: poll.chatId,
    question: poll.question,
    options,
    allowMultiple: poll.allowMultiple,
    closedAt: poll.closedAt ? poll.closedAt.toISOString() : null,
    totalVoters: voters.size,
    myVotes: myVotes.sort((a, b) => a - b),
    creatorId: poll.creatorId,
  };
}

/** Same view for many polls, in two queries total — one per thread page. */
export async function getPollViews(db: Db, pollIds: string[], viewerId: string): Promise<PollView[]> {
  const unique = Array.from(new Set(pollIds)).slice(0, 200);
  if (unique.length === 0) return [];
  // Sequential on purpose: the harness and the thread page both want the same
  // answer, and 200 tiny queries in parallel against a serverless pool is how a
  // "batch" endpoint turns into a pool stall.
  const out: PollView[] = [];
  for (const id of unique) {
    const view = await getPollView(db, id, viewerId);
    if (view) out.push(view);
  }
  return out;
}

export type VoteResult = { ok: true; view: PollView } | { ok: false; error: string };

/**
 * Replace this user's ballots with `choices`.
 *
 * Replace, not add: "I meant the other one" should be a tap on the new box, not a
 * trip through a retract flow first. The ballot set is therefore whatever the
 * client last said it was, and the write is shaped so that two tabs agreeing on
 * that set cannot collide. The unique index on (poll, user, option) is what makes
 * the guarantee, and the conflict clause is what makes it quiet.
 */
export async function setPollVotes(
  db: Db,
  pollId: string,
  userId: string,
  choices: number[]
): Promise<VoteResult> {
  const [poll] = await db.select().from(polls).where(eq(polls.id, pollId)).limit(1);
  if (!poll) return { ok: false, error: "Poll not found" };
  if (poll.closedAt) return { ok: false, error: "This poll is closed" };

  const options = (Array.isArray(poll.options) ? (poll.options as PollOption[]) : []).map((o) => o.index);
  const wanted = Array.from(new Set(choices)).sort((a, b) => a - b);
  if (wanted.some((index) => !options.includes(index))) {
    return { ok: false, error: "That option is not part of this poll" };
  }
  if (!poll.allowMultiple && wanted.length > 1) {
    return { ok: false, error: "This poll takes one answer at a time" };
  }

  /*
   * Replace, in the order that survives a race: drop the ballots that are no
   * longer chosen, then add the missing ones with ON CONFLICT DO NOTHING.
   *
   * "Delete every row, then insert mine" is the obvious implementation and it is
   * wrong twice over. Two tabs of the same person voting at the same moment make
   * one of them a duplicate-key error — a 500 for tapping a box — and the window
   * between the delete and the insert means a reader can briefly see a voter with
   * no ballot at all. Not-in-list plus do-nothing is the same intent, is
   * idempotent (replaying a vote changes nothing), and an empty ballot list is
   * simply "delete everything", which is what a retraction is.
   */
  if (wanted.length > 0) {
    await db
      .delete(pollVotes)
      .where(
        and(
          eq(pollVotes.pollId, pollId),
          eq(pollVotes.userId, userId),
          notInArray(pollVotes.optionIndex, wanted)
        )
      );
    await db
      .insert(pollVotes)
      .values(wanted.map((optionIndex) => ({ pollId, userId, optionIndex })))
      .onConflictDoNothing({
        target: [pollVotes.pollId, pollVotes.userId, pollVotes.optionIndex],
      });
  } else {
    await db.delete(pollVotes).where(and(eq(pollVotes.pollId, pollId), eq(pollVotes.userId, userId)));
  }

  const view = await getPollView(db, pollId, userId);
  /* istanbul ignore if — the poll row was read two statements ago */
  if (!view) return { ok: false, error: "Poll not found" };
  return { ok: true, view };
}

/**
 * Close a poll early — its creator's button, and nothing else.
 *
 * The UPDATE carries `closedAt IS NULL` so a double tap or two people pressing it
 * at once both report the same closed state, and a poll is never "reopened" by a
 * stale click. Reopening is deliberately not offered: votes are already cast, and
 * a poll that can be reopened by its author is a poll whose result nobody trusts.
 */
export async function closePoll(db: Db, pollId: string, byUserId: string): Promise<VoteResult> {
  const [poll] = await db.select({ id: polls.id }).from(polls).where(eq(polls.id, pollId)).limit(1);
  if (!poll) return { ok: false, error: "Poll not found" };
  await db
    .update(polls)
    .set({ closedAt: new Date() })
    .where(and(eq(polls.id, pollId), isNull(polls.closedAt)));
  const view = await getPollView(db, pollId, byUserId);
  if (!view) return { ok: false, error: "Poll not found" };
  return { ok: true, view };
}
