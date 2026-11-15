import { logger } from "@/lib/log";

/**
 * Stop the Blob SDK's own API-host override from reaching production.
 *
 * `@vercel/blob` resolves its control-plane host from `VERCEL_BLOB_API_URL` (or
 * the `NEXT_PUBLIC_` twin) on every call. That variable exists for exactly two
 * reasons: pointing a protocol test at a local emulator, and pointing a private
 * deployment at a self-hosted gateway. Both are legitimate — and both are stated
 * here rather than trusted, because the flag is read *inside the SDK*, below every
 * call site that could inspect it:
 *
 *   • client tokens (`generateClientTokenFromReadWriteToken`) and presigned
 *     multipart URLs are POSTed to whatever host the variable names, so a single
 *     stray line in a hosting dashboard sends upload credentials to a third party;
 *   • nothing in the request path would look wrong afterwards — uploads would
 *     simply fail, or worse, succeed against someone else's bucket.
 *
 * So in a production runtime the override is deleted from the process environment
 * before any SDK call can read it, and the operator is told once. MatChat's own
 * `BLOB_API_URL` (lib/storage.ts) is unaffected: that one is the app's host
 * choice, honoured everywhere, and never carries a credential.
 *
 * Returns whether an override was refused, so `scripts/verify.ts` can assert the
 * behaviour without mutating the real environment.
 */
export function refuseBlobSdkHostOverride(
  env: NodeJS.ProcessEnv = process.env,
  options: { production?: boolean } = {}
): boolean {
  const production = options.production ?? env.NODE_ENV === "production";
  const override = env.VERCEL_BLOB_API_URL ?? env.NEXT_PUBLIC_VERCEL_BLOB_API_URL;
  if (!production || !override) return false;
  delete env.VERCEL_BLOB_API_URL;
  delete env.NEXT_PUBLIC_VERCEL_BLOB_API_URL;
  logger.warn("ignored a Blob SDK API-host override in production", {
    code: "sdk_host_override_refused",
    // The value is a host, never a secret; still logged without a path or query.
    error: override.replace(/[?#].*$/, "").slice(0, 120),
  });
  return true;
}
