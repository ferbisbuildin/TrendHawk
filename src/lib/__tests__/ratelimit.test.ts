import { beforeEach, describe, expect, it } from "vitest";
import { _resetRateLimits, _trackedKeys, clientKey, guard, MAX_TRACKED_KEYS, rateLimit } from "../ratelimit";

describe("rateLimit", () => {
  beforeEach(() => _resetRateLimits());

  it("allows up to the limit, then blocks with a retry-after", () => {
    const t = 1_000_000;
    expect(rateLimit("ip", 2, 60_000, t).ok).toBe(true);
    expect(rateLimit("ip", 2, 60_000, t + 1).ok).toBe(true);
    const blocked = rateLimit("ip", 2, 60_000, t + 2);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSec).toBe(60);
  });

  it("frees up once the window slides past old hits", () => {
    const t = 1_000_000;
    rateLimit("ip", 1, 60_000, t);
    expect(rateLimit("ip", 1, 60_000, t + 30_000).ok).toBe(false);
    expect(rateLimit("ip", 1, 60_000, t + 60_001).ok).toBe(true);
  });

  it("tracks clients independently", () => {
    rateLimit("a", 1, 60_000, 0);
    expect(rateLimit("b", 1, 60_000, 0).ok).toBe(true);
  });

  it("evicts expired keys once the map exceeds the cap", () => {
    for (let i = 0; i < MAX_TRACKED_KEYS; i++) rateLimit(`old-${i}`, 5, 60_000, 0);
    expect(_trackedKeys()).toBe(MAX_TRACKED_KEYS);
    rateLimit("fresh", 5, 60_000, 120_000); // all old keys are now outside their window
    expect(_trackedKeys()).toBe(1);
  });

  it("drops the least-recently-hit keys when every key is still live", () => {
    for (let i = 0; i < MAX_TRACKED_KEYS; i++) rateLimit(`k-${i}`, 5, 3_600_000, i);
    rateLimit("hot", 1, 3_600_000, MAX_TRACKED_KEYS + 1);
    expect(_trackedKeys()).toBeLessThanOrEqual(MAX_TRACKED_KEYS);
    // The newest key keeps its history (still limited), the oldest were dropped (fresh again).
    expect(rateLimit("hot", 1, 3_600_000, MAX_TRACKED_KEYS + 2).ok).toBe(false);
    expect(rateLimit("k-0", 1, 3_600_000, MAX_TRACKED_KEYS + 2).ok).toBe(true);
  });
});

describe("clientKey", () => {
  it("ignores the spoofable first X-Forwarded-For entry and uses the proxy-appended last hop", () => {
    expect(clientKey(new Request("http://x", { headers: { "x-forwarded-for": "6.6.6.6, 1.2.3.4" } }))).toBe("1.2.3.4");
  });
  it("prefers Vercel's verified IP, then x-real-ip, then 'local'", () => {
    expect(clientKey(new Request("http://x", { headers: { "x-vercel-forwarded-for": "9.9.9.9", "x-forwarded-for": "6.6.6.6" } }))).toBe("9.9.9.9");
    expect(clientKey(new Request("http://x", { headers: { "x-real-ip": "5.6.7.8", "x-forwarded-for": "6.6.6.6" } }))).toBe("5.6.7.8");
    expect(clientKey(new Request("http://x"))).toBe("local");
  });
});

describe("guard", () => {
  beforeEach(() => _resetRateLimits());
  it("enforces a global cap even when every request comes from a different IP", () => {
    process.env.GLOBAL_SCAN_LIMIT_PER_HOUR = "3";
    const req = (ip: string) => new Request("http://x", { headers: { "x-real-ip": ip } });
    expect(guard(req("1.1.1.1"), "scan").ok).toBe(true);
    expect(guard(req("2.2.2.2"), "scan").ok).toBe(true);
    expect(guard(req("3.3.3.3"), "scan").ok).toBe(true);
    const fourth = guard(req("4.4.4.4"), "scan");
    expect(fourth.ok).toBe(false);
    expect(fourth.scope).toBe("everyone");
    delete process.env.GLOBAL_SCAN_LIMIT_PER_HOUR;
  });
});
