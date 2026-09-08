import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { deletePushSubscription, savePushSubscription } from "@/lib/queries";
import { badRequest, readBody, requireUnlockedUser } from "@/lib/api";
import { assertPushEndpointDeliverable, pushEnabled, pushPublicKey } from "@/lib/push";
import { increment, logger } from "@/lib/log";
import { pushSubscriptionSchema, pushUnsubscribeSchema } from "@/lib/validation";

/**
 * GET /api/push/subscribe — what the browser needs to subscribe.
 *
 * Returns whether this deployment can send push at all, plus the VAPID public
 * key. The key is public by definition (the browser hands it to the push
 * service), so serving it is not a disclosure; the private key never leaves the
 * server. When push is unconfigured the client hides the control rather than
 * offering a switch that does nothing.
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  return NextResponse.json({
    enabled: pushEnabled(),
    publicKey: pushPublicKey(),
  });
}

/**
 * POST /api/push/subscribe — register this browser for push.
 *
 * The subscription is bound to the SERVER-derived user id, never to anything in
 * the body: a caller cannot register a device against someone else's account.
 */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: pushSubscribe. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "pushSubscribe", `user:${user.id}`);
  if (limited) return limited;

  if (!pushEnabled()) {
    // Nothing to store: without VAPID keys the row could never be delivered to.
    return NextResponse.json({ error: "Push notifications are not configured" }, { status: 503 });
  }

  const parsed = await readBody(req, pushSubscriptionSchema);
  if (!parsed.ok) return parsed.response;

  const { endpoint, keys } = parsed.data;

  // The endpoint is a URL THIS server will POST to later, so it is validated before
  // it is stored, not merely shape-checked: a browser-supplied subscription is
  // otherwise a standing offer to send authenticated traffic anywhere the caller
  // likes, including the deployment's own network. Reason goes to the log, never to
  // the client, which learns only that it was refused.
  const deliverable = await assertPushEndpointDeliverable(endpoint);
  if (!deliverable.ok) {
    increment("push.endpoint_refused");
    logger.warn("push subscription refused: the endpoint is not a deliverable public https service", {
      code: "push_endpoint_refused",
      reason: deliverable.reason,
    });
    return badRequest("That push service cannot be reached from this deployment");
  }

  await savePushSubscription(db, user.id, {
    endpoint,
    p256dh: keys.p256dh,
    auth: keys.auth,
    // Informational only, and truncated so a hostile client cannot use it to
    // stuff arbitrary data into the table.
    userAgent: req.headers.get("user-agent")?.slice(0, 255) ?? null,
  });

  return NextResponse.json({ ok: true });
}

/**
 * DELETE /api/push/subscribe — forget this browser.
 *
 * Scoped to the caller, so knowing an endpoint URL is not enough to unsubscribe
 * somebody else's device.
 */
export async function DELETE(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: pushSubscribe. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "pushSubscribe", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, pushUnsubscribeSchema);
  if (!parsed.ok) return badRequest("An endpoint is required");

  await deletePushSubscription(db, user.id, parsed.data.endpoint);
  return NextResponse.json({ ok: true });
}
