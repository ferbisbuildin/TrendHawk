/**
 * Small in-memory sliding-window rate limiter, per client key (IP).
 * Protects the paid Scrapingdog / LLM budget when the app is reachable publicly.
 * Limits are configurable: SCAN_LIMIT_PER_HOUR (default 12), SCRIPT_LIMIT_PER_HOUR (default 30).
 */
const windows = new Map<string, number[]>();

export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): { ok: boolean; retryAfterSec: number } {
  const hits = (windows.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    windows.set(key, hits);
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((hits[0] + windowMs - now) / 1000)) };
  }
  hits.push(now);
  windows.set(key, hits);
  return { ok: true, retryAfterSec: 0 };
}

/** Best-effort client identifier from proxy headers. */
export function clientKey(request: Request): string {
  const h = request.headers;
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "local").trim() || "local";
}

export function limitFromEnv(name: string, fallback: number): number {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Test helper. */
export function _resetRateLimits() {
  windows.clear();
}
