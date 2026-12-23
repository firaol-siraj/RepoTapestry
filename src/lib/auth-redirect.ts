const DISALLOWED_CALLBACK_PREFIXES = ["/sign-in", "/sign-up", "/api", "/auth/complete"];

/**
 * Validates that a callback URL is a safe, relative in-app path.
 * Rejects external URLs, protocol-relative URLs (`//`), backslash tricks (`/\`),
 * control characters, and auth/API routes to prevent open redirects and loops.
 */
export function getSafeCallbackUrl(
  callbackUrl: string | undefined,
  fallback = "/dashboard",
): string {
  if (!callbackUrl) {
    return fallback;
  }

  const trimmed = callbackUrl.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    /[\u0000-\u001F\u007F\\]/.test(trimmed) ||
    /%(?:2f|5c)/i.test(trimmed)
  ) {
    return fallback;
  }

  let decoded = trimmed;
  for (let index = 0; index < 4; index += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      return fallback;
    }
  }
  if (
    decoded.startsWith("//") ||
    decoded.startsWith("/\\") ||
    /[\u0000-\u001F\u007F\\]/.test(decoded)
  ) return fallback;

  let parsed: URL;
  try {
    parsed = new URL(trimmed, "http://localhost");
  } catch {
    return fallback;
  }

  if (parsed.origin !== "http://localhost" || !parsed.pathname.startsWith("/")) {
    return fallback;
  }

  let decodedPathname = parsed.pathname;
  try { decodedPathname = decodeURIComponent(decodedPathname); } catch { return fallback; }
  if (DISALLOWED_CALLBACK_PREFIXES.some((prefix) => decodedPathname === prefix || decodedPathname.startsWith(`${prefix}/`))) {
    return fallback;
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export const getSafeNextPath = getSafeCallbackUrl;
