import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";

// Better Auth handles its own error logging (see `logger` in lib/auth.ts), so
// this stays the canonical handler. The verbose error-serialization wrapper that
// used to live here was diagnostic scaffolding for the registration bug, which
// is now fixed and covered by `npm run verify:auth`.
export const { GET, POST } = toNextJsHandler(auth);
