/**
 * Small in-memory sliding-window rate limiter, per client key (IP).
 * Protects the paid Scrapingdog / LLM budget when the app is reachable publicly.
 * Limits are configurable: SCAN_LIMIT_PER_HOUR (default 12), SCRIPT_LIMIT_PER_HOUR (default 30).
 */
const windows = new Map<string, { hits: number[]; windowMs: number }>();

/** Above this many tracked keys, stale keys are evicted so the map can't grow without bound. */
export const MAX_TRACKED_KEYS = 5000;

/** Drop keys whose newest hit is outside their window; if still over the cap, drop the least-recently-hit keys. */
function evict(now: number) {
  if (windows.size <= MAX_TRACKED_KEYS) return;
  for (const [k, w] of windows) if (!w.hits.length || now - w.hits[w.hits.length - 1] >= w.windowMs) windows.delete(k);
  // Trim to 90% of the cap so a flood of fresh keys doesn't re-sort the map on every request.
  const excess = windows.size - Math.floor(MAX_TRACKED_KEYS * 0.9);
  if (excess <= 0) return;
  const oldest = [...windows.entries()].sort((a, b) => (a[1].hits[a[1].hits.length - 1] ?? 0) - (b[1].hits[b[1].hits.length - 1] ?? 0));
  for (const [k] of oldest.slice(0, excess)) windows.delete(k);
}

export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): { ok: boolean; retryAfterSec: number } {
  const hits = (windows.get(key)?.hits ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    windows.set(key, { hits, windowMs });
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((hits[0] + windowMs - now) / 1000)) };
  }
  hits.push(now);
  windows.set(key, { hits, windowMs });
  evict(now);
  return { ok: true, retryAfterSec: 0 };
}

/** Test helper: number of tracked keys. */
export function _trackedKeys() {
  return windows.size;
}

/**
 * Client identifier from headers our own infrastructure sets — never the client-controlled
 * first X-Forwarded-For entry (trivially spoofable). Order: Vercel's verified client IP,
 * x-real-ip (set by the reverse proxy), then the LAST X-Forwarded-For hop (appended by our proxy).
 */
export function clientKey(request: Request): string {
  const h = request.headers;
  const vercel = h.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  if (vercel) return vercel;
  const real = h.get("x-real-ip")?.trim();
  if (real) return real;
  const hops = (h.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return hops[hops.length - 1] ?? "local";
}

/**
 * Per-client limit plus a global (all clients) hourly cap, so rotating IPs can't drain credits either.
 * Global caps: GLOBAL_SCAN_LIMIT_PER_HOUR (default 60), GLOBAL_SCRIPT_LIMIT_PER_HOUR (default 150).
 */
export function guard(request: Request, kind: "scan" | "script"): { ok: boolean; retryAfterSec: number; scope: "you" | "everyone" } {
  const hour = 3_600_000;
  const perClient = kind === "scan" ? limitFromEnv("SCAN_LIMIT_PER_HOUR", 12) : limitFromEnv("SCRIPT_LIMIT_PER_HOUR", 30);
  const global = kind === "scan" ? limitFromEnv("GLOBAL_SCAN_LIMIT_PER_HOUR", 60) : limitFromEnv("GLOBAL_SCRIPT_LIMIT_PER_HOUR", 150);
  const g = rateLimit(`${kind}:*`, global, hour);
  if (!g.ok) return { ...g, scope: "everyone" };
  const c = rateLimit(`${kind}:${clientKey(request)}`, perClient, hour);
  return { ...c, scope: "you" };
}

export function limitFromEnv(name: string, fallback: number): number {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Test helper. */
export function _resetRateLimits() {
  windows.clear();
}
