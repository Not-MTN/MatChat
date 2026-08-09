import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";

const handler = toNextJsHandler(auth);

// Safe serializer - captures Postgres/adapter errors without secrets
function serializeError(err: unknown) {
  if (!err || typeof err !== "object") return { raw: String(err) };
  const e: any = err;
  return {
    name: e.name,
    message: e.message,
    code: e.code,
    pgCode: e.code || e.cause?.code,
    detail: e.detail || e.cause?.detail,
    hint: e.hint || e.cause?.hint,
    table: e.table || e.cause?.table,
    column: e.column || e.cause?.column,
    constraint: e.constraint || e.cause?.constraint,
    causeMessage: e.cause?.message,
    causeCode: e.cause?.code,
    causeConstraint: e.cause?.constraint,
    stack: (e.stack || "").split("\n").slice(0, 18).join("\n"),
  };
}

export const GET = async (req: Request) => {
  try {
    return await handler.GET(req);
  } catch (err) {
    const ser = serializeError(err);
    console.error("[/api/auth GET] Better Auth error (FULL):", JSON.stringify(ser, null, 2));
    console.error("[/api/auth GET] raw keys:", err && typeof err === "object" ? Object.keys(err as any) : typeof err);
    throw err;
  }
};

export const POST = async (req: Request) => {
  try {
    return await handler.POST(req);
  } catch (err) {
    const ser = serializeError(err);
    console.error("[/api/auth POST] Better Auth error (FULL):", JSON.stringify(ser, null, 2));
    console.error("[/api/auth POST] raw keys:", err && typeof err === "object" ? Object.keys(err as any) : typeof err);

    const msg = (err as any)?.message || "";
    if (/account|linkAccount|credential|createUser|FAILED_TO_CREATE/i.test(msg)) {
      console.error("[/api/auth POST] *** ACCOUNT CREATION PATH FAILURE (after users row) ***");
    }
    throw err;
  }
};
