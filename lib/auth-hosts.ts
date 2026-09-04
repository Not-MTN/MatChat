const LOCAL_AUTH_ORIGINS = ["http://localhost:3000", "http://localhost:3001"] as const;
const LOCAL_AUTH_HOSTS = ["localhost:3000", "localhost:3001"] as const;
const WILDCARD_AUTH_ORIGINS = ["https://*.vercel.app", "https://*.e2b.app"] as const;
const WILDCARD_AUTH_HOSTS = ["*.vercel.app", "*.e2b.app"] as const;

function unique<T>(values: Iterable<T>): T[] {
  return Array.from(new Set(values));
}

function normalizeUrl(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;

  try {
    return new URL(raw).toString();
  } catch {
    try {
      return new URL(`https://${raw}`).toString();
    } catch {
      return null;
    }
  }
}

function toOrigin(value: string | null | undefined): string | null {
  const normalized = normalizeUrl(value);
  if (!normalized) return null;

  try {
    return new URL(normalized).origin;
  } catch {
    return null;
  }
}

function toHost(value: string | null | undefined): string | null {
  const normalized = normalizeUrl(value);
  if (!normalized) return null;

  try {
    return new URL(normalized).host;
  } catch {
    return null;
  }
}

export function getConfiguredAuthUrls(): string[] {
  return unique(
    [
      process.env.BETTER_AUTH_URL,
      process.env.NEXT_PUBLIC_BETTER_AUTH_URL,
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
      process.env.VERCEL_URL,
    ]
      .map(normalizeUrl)
      .filter((value): value is string => Boolean(value))
  );
}

/**
 * Hosts Better Auth is allowed to derive its base URL from.
 *
 * Includes localhost for local development, Vercel previews, and Arena/E2B live
 * previews (`https://{port}-{sandboxId}.e2b.app`).
 */
export function getAllowedAuthHosts(): string[] {
  return unique([
    ...getConfiguredAuthUrls().map(toHost).filter((value): value is string => Boolean(value)),
    ...LOCAL_AUTH_HOSTS,
    ...WILDCARD_AUTH_HOSTS,
  ]);
}

/** Origins accepted by Better Auth's origin-check middleware. */
export function getTrustedAuthOrigins(): string[] {
  return unique([
    ...getConfiguredAuthUrls().map(toOrigin).filter((value): value is string => Boolean(value)),
    ...LOCAL_AUTH_ORIGINS,
    ...WILDCARD_AUTH_ORIGINS,
  ]);
}

/** Safe fallback used when Better Auth cannot derive a host from the request. */
export function getAuthFallbackUrl(): string {
  return getConfiguredAuthUrls().map(toOrigin).find((value): value is string => Boolean(value)) ?? LOCAL_AUTH_ORIGINS[0];
}
