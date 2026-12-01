import { beforeEach, describe, expect, it } from "vitest";
import { _resetRateLimits, clientKey, rateLimit } from "../ratelimit";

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
});

describe("clientKey", () => {
  it("uses the first x-forwarded-for address, then x-real-ip, then 'local'", () => {
    expect(clientKey(new Request("http://x", { headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" } }))).toBe("1.2.3.4");
    expect(clientKey(new Request("http://x", { headers: { "x-real-ip": "5.6.7.8" } }))).toBe("5.6.7.8");
    expect(clientKey(new Request("http://x"))).toBe("local");
  });
});
