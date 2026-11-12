import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { users } from "@/db/schema";
import { db } from "@/lib/db";
import { auth, takeResetSendResult } from "@/lib/auth";
import { enforceAuthRateLimit } from "@/lib/auth-rate-limit";
import { enterRequestScope, logger } from "@/lib/log";
import { readBody } from "@/lib/api";
import { findRecoveryBotLink, RECOVERY_BOT_PROVIDERS, type RecoveryBotProvider } from "@/lib/recovery-bots";
import { withBotPasswordResetDelivery } from "@/lib/password-reset-delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const schema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  provider: z.enum(RECOVERY_BOT_PROVIDERS),
});

const NO_STORE = { "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate", pragma: "no-cache" };
const neutralResponse = () => NextResponse.json({
  status: true,
  message: "If that account has this recovery bot linked, a reset code will be sent there. If it does not arrive, try another recovery method.",
}, { headers: NO_STORE });

/**
 * Bot-delivered Better Auth reset tokens use the same 15-minute expiry,
 * single-use redemption and session revocation as email reset links. Unknown
 * accounts and accounts without this provider linked receive the same response.
 */
export async function POST(req: NextRequest) {
  enterRequestScope(req);
  const limited = await enforceAuthRateLimit(req);
  if (limited) return limited;
  const parsed = await readBody(req, schema);
  if (!parsed.ok) return parsed.response;
  const { email, provider } = parsed.data;

  try {
    const [user] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(sql`lower(${users.email}) = lower(${email})`)
      .limit(1);
    if (!user) return neutralResponse();

    const link = await findRecoveryBotLink(db, user.id, provider as RecoveryBotProvider);
    if (!link) return neutralResponse();

    let result: unknown;
    try {
      result = await withBotPasswordResetDelivery(
        { userId: user.id, provider: provider as RecoveryBotProvider, chatId: link.chatId },
        () => auth.api.requestPasswordReset({
          body: { email: user.email, redirectTo: "/reset-password" },
          headers: req.headers,
        })
      );
    } catch (err) {
      logger.error("bot password-reset request failed", err, { code: "bot_reset_request_failed", provider });
      takeResetSendResult(user.id);
      return neutralResponse();
    }
    const delivery = takeResetSendResult(user.id);
    if ((result as { status?: boolean } | null)?.status !== true || !delivery?.ok) {
      logger.error("bot password-reset delivery was not confirmed", undefined, {
        code: "bot_reset_delivery_unconfirmed",
        provider: delivery?.provider ?? provider,
      });
    }
    return neutralResponse();
  } catch (err) {
    logger.error("bot password-reset route failed", err, { code: "bot_reset_route_failed" });
    return neutralResponse();
  }
}
