import { describe, expect, it } from "vitest";
import { momentum, scoreSignals } from "../score";
import type { SocialSignal, Signals } from "../types";

const social = (platform: SocialSignal["platform"], month: number, week: number, extra: Partial<SocialSignal> = {}): SocialSignal => ({
  platform,
  monthCount: month,
  weekCount: week,
  dated: month,
  maxLikes: 0,
  tagPosts: 0,
  samples: [],
  posts: [],
  ...extra,
});

function signals(over: Partial<Signals> = {}): Signals {
  return {
    trends: null,
    google: { totalResults: 0, related: [], top: [{ title: "a", link: "https://a", source: "google" }, { title: "b", link: "https://b", source: "google" }, { title: "c", link: "https://c", source: "google" }] },
    youtube: { monthCount: 10, weekCount: 2, monthViews: 50_000, medianViews: 5_000, maxMonthViews: 20_000, maxViews: 40_000, top: [] },
    social: [social("tiktok", 8, 2), social("instagram", 8, 2), social("x", 8, 2), social("reddit", 8, 2)],
    news: { total: 10, last7: 1, last30: 4, last365: 10, top: [] },
    ...over,
  };
}

describe("momentum", () => {
  it("is ~1× when content is spread evenly over the month", () => {
    const { growth } = momentum(signals({ news: null }));
    expect(growth).toBeGreaterThan(0.8);
    expect(growth).toBeLessThan(1.25);
  });
  it("is >1.5× when most of this month's content is from the last week", () => {
    const s = signals({
      youtube: { monthCount: 12, weekCount: 10, monthViews: 1e5, medianViews: 1e4, maxMonthViews: 5e4, maxViews: 5e4, top: [] },
      social: [social("tiktok", 9, 8), social("instagram", 9, 8), social("x", 9, 7), social("reddit", 9, 8)],
      news: null,
    });
    expect(momentum(s).growth).toBeGreaterThan(1.5);
  });
  it("shrinks tiny samples toward steady (1 of 1 post is not an explosion)", () => {
    const s = signals({ youtube: null, social: [social("tiktok", 2, 2)], news: null });
    expect(momentum(s).growth).toBeLessThan(2.5);
  });
  it("returns growth 1 and no parts when there is no data", () => {
    expect(momentum(signals({ youtube: null, social: [], news: null }))).toEqual({ growth: 1, parts: [] });
  });
});

describe("scoreSignals", () => {
  it("keeps every score in 0-100 and total is an integer", () => {
    const sc = scoreSignals(signals(), false);
    for (const k of ["total", "velocity", "buzz", "spread", "demand", "opportunity"] as const) {
      expect(sc[k]).toBeGreaterThanOrEqual(0);
      expect(sc[k]).toBeLessThanOrEqual(100);
    }
    expect(Number.isInteger(sc.total)).toBe(true);
  });
  it("labels an accelerating multi-platform topic Exploding", () => {
    const s = signals({
      youtube: { monthCount: 12, weekCount: 11, monthViews: 1e5, medianViews: 2e4, maxMonthViews: 5e4, maxViews: 6e4, top: [] },
      social: [social("tiktok", 9, 9), social("instagram", 9, 8), social("x", 9, 8), social("reddit", 9, 8)],
      news: { total: 8, last7: 6, last30: 8, last365: 8, top: [] },
    });
    expect(scoreSignals(s, false).stage).toBe("Exploding");
  });
  it("labels a big, slowing topic Cooling (not Early)", () => {
    const s = signals({
      youtube: { monthCount: 18, weekCount: 0, monthViews: 5e6, medianViews: 2e5, maxMonthViews: 1e6, maxViews: 4e7, top: [] },
      social: [social("tiktok", 9, 0), social("instagram", 9, 0), social("x", 9, 0), social("reddit", 9, 0)],
      news: { total: 60, last7: 0, last30: 5, last365: 60, top: [] },
    });
    expect(scoreSignals(s, false).stage).toBe("Cooling");
  });
  it("labels a small, quiet topic Early", () => {
    const s = signals({
      youtube: { monthCount: 1, weekCount: 0, monthViews: 300, medianViews: 300, maxMonthViews: 300, maxViews: 900, top: [] },
      social: [social("tiktok", 2, 0), social("reddit", 1, 0)],
      news: null,
    });
    expect(scoreSignals(s, false).stage).toBe("Early");
  });
  it("counts active platforms for spread", () => {
    const sc = scoreSignals(signals(), false);
    expect(sc.platformsActive).toEqual(expect.arrayContaining(["youtube", "tiktok", "instagram", "x", "reddit", "news", "google"]));
    expect(sc.spread).toBe(100);
  });
  it("uses Google Trends growth when available", () => {
    const withTrends = signals({ trends: { dates: [], values: [10, 10, 40], growth: 3, recentAvg: 40, priorAvg: 10 } });
    expect(scoreSignals(withTrends, true).velocity).toBeGreaterThan(scoreSignals(signals(), false).velocity);
  });
});
