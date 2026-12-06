/**
 * Lightweight in-process guard for the public scan endpoint.
 * Serverless instances do not share this map, so it raises the cost of abuse
 * rather than acting as a security boundary. The cron route has its own secret.
 */
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 12;
const MAX_BODY_CHARS = 200_000;
const MAX_KEYS = 512;

const hits = new Map<string, number[]>();

export function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "local";
}

export function consumeScanBudget(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
  const recent = (hits.get(key) ?? []).filter((time) => now - time < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
    hits.set(key, recent);
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((recent[0] + WINDOW_MS - now) / 1000)) };
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > MAX_KEYS) {
    for (const [candidate, times] of hits) {
      if (times.every((time) => now - time >= WINDOW_MS)) hits.delete(candidate);
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

export { MAX_BODY_CHARS, MAX_REQUESTS_PER_WINDOW, WINDOW_MS };
