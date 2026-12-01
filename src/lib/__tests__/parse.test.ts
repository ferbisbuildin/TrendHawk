import { describe, expect, it } from "vitest";
import { absoluteAgeDays, ageDays, clamp, hostOf, median, parseCount, relativeAgeDays, snippetEngagement } from "../parse";

describe("relativeAgeDays", () => {
  it("parses YouTube short forms", () => {
    expect(relativeAgeDays("4mo ago")).toBe(120);
    expect(relativeAgeDays("2w ago")).toBe(14);
    expect(relativeAgeDays("1d ago")).toBe(1);
    expect(relativeAgeDays("1y ago")).toBe(365);
    expect(relativeAgeDays("5h ago")).toBeCloseTo(5 / 24);
  });
  it("parses long forms and prefixes", () => {
    expect(relativeAgeDays("3 days ago")).toBe(3);
    expect(relativeAgeDays("Streamed 1 week ago")).toBe(7);
    expect(relativeAgeDays("2 months ago")).toBe(60);
    expect(relativeAgeDays("yesterday")).toBe(1);
  });
  it("returns undefined for non-dates", () => {
    expect(relativeAgeDays("1,234 views")).toBeUndefined();
    expect(relativeAgeDays(undefined)).toBeUndefined();
  });
});

describe("absoluteAgeDays", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  it("parses 'Mon D, YYYY', ISO and 'D Mon YYYY'", () => {
    expect(Math.round(absoluteAgeDays("Nov 12, 2026", now)!)).toBe(19);
    expect(absoluteAgeDays("2026-11-30T00:00:00.000Z", now)).toBeCloseTo(1);
    expect(Math.round(absoluteAgeDays("12 Nov 2026", now)!)).toBe(19);
  });
  it("rejects dates far in the future", () => {
    expect(absoluteAgeDays("Dec 25, 2026", now)).toBeUndefined();
  });
  it("ageDays tries every text in order", () => {
    expect(ageDays(undefined, "posted 3 days ago — great")).toBe(3);
  });
});

describe("parseCount", () => {
  it("handles commas, suffixes and numbers", () => {
    expect(parseCount("4,193 views")).toBe(4193);
    expect(parseCount("1.2M views")).toBe(1_200_000);
    expect(parseCount("12K")).toBe(12_000);
    expect(parseCount("2.4B")).toBe(2_400_000_000);
    expect(parseCount(1400000)).toBe(1400000);
    expect(parseCount(null)).toBe(0);
    expect(parseCount("no number")).toBe(0);
  });
});

describe("snippetEngagement", () => {
  it("extracts likes, comments and tag post counts from Google snippets", () => {
    expect(snippetEngagement("9.8M Likes, 34.2K Comments. TikTok video from…")).toEqual({ likes: 9_800_000, comments: 34_200, posts: 0 });
    expect(snippetEngagement("dubai chocolate | 896.1K posts Watch the latest").posts).toBe(896_100);
  });
});

describe("helpers", () => {
  it("hostOf works on URLs and Google displayed_link", () => {
    expect(hostOf("https://www.tiktok.com › @user › video")).toBe("tiktok.com");
    expect(hostOf("https://x.com/user/status/1")).toBe("x.com");
    expect(hostOf("")).toBe("");
  });
  it("median and clamp", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
    expect(clamp(150)).toBe(100);
    expect(clamp(-5)).toBe(0);
    expect(clamp(Number.NaN)).toBe(0);
  });
});
