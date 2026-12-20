const WINDOW_MS = 60_000;
const buckets = new Map<string, { count: number; expiresAt: number }>();

function keyPart(value: string): string {
  return value.trim().toLowerCase().slice(0, 320);
}

export function consumeAuthEmailLimit(
  flow: "sign-in" | "sign-up",
  email: string,
  now = Date.now(),
): boolean {
  const key = `${flow}:${keyPart(email)}`;
  const current = buckets.get(key);
  const limit = flow === "sign-up" ? 5 : 10;
  if (!current || current.expiresAt <= now) {
    buckets.set(key, { count: 1, expiresAt: now + WINDOW_MS });
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  return true;
}

export function resetAuthEmailLimitsForTests(): void {
  buckets.clear();
}
