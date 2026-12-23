import { getIP } from "better-auth/api";
import { getIPFromHeader } from "@better-auth/core/utils/ip";
import type { NodeEnvironment } from "@/lib/env";

export interface ClientIpTrustConfig {
  nodeEnv: NodeEnvironment;
  authTrustedProxies: readonly string[];
}

/**
 * Resolve the client address from Better Auth's validated forwarded-IP parser.
 * In production, require the forwarded chain to end in a configured proxy hop;
 * otherwise a direct caller could choose a single X-Forwarded-For value.
 */
export function resolveAuthClientIp(headers: Headers, config: ClientIpTrustConfig): string | null {
  if (config.nodeEnv === "production" && config.authTrustedProxies.length === 0) return null;

  const forwarded = headers.get("x-forwarded-for");
  if (config.nodeEnv === "production") {
    if (!forwarded) return null;
    const hops = forwarded.split(",").map((hop) => hop.trim());
    if (hops.length < 2 || hops.some((hop) => hop.length === 0)) return null;
  }

  const options = {
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["x-forwarded-for"],
        trustedProxies: [...config.authTrustedProxies],
      },
    },
  } as Parameters<typeof getIP>[1];
  const address = getIP(headers, options);
  if (!address || config.nodeEnv !== "production" || !forwarded) return address;

  // Better Auth returns the first untrusted hop from the right. If it equals
  // the final header hop, no trusted proxy appended the chain, so reject it.
  const lastHop = forwarded.split(",").at(-1)?.trim();
  const normalizedLastHop = lastHop ? getIPFromHeader(lastHop) : null;
  return normalizedLastHop && address === normalizedLastHop ? null : address;
}
