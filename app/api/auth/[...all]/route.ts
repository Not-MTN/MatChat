import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";

const handler = toNextJsHandler(auth);

export const GET = async (req: Request) => {
  try {
    return await handler.GET(req);
  } catch (err) {
    // Log detailed error for diagnosis (Vercel runtime logs).
    // Never log secrets, passwords, tokens.
    console.error("[/api/auth GET] Better Auth error:", err instanceof Error ? err.message : err, err instanceof Error ? err.stack : "");
    throw err;
  }
};

export const POST = async (req: Request) => {
  try {
    return await handler.POST(req);
  } catch (err) {
    // Log detailed error for diagnosis (Vercel runtime logs).
    // Never log secrets, passwords, tokens.
    console.error("[/api/auth POST] Better Auth error:", err instanceof Error ? err.message : err, err instanceof Error ? err.stack : "");
    throw err;
  }
};
