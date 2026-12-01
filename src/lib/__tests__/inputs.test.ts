import { describe, expect, it } from "vitest";
import { heuristicCandidates } from "../discover";
import { extractJSON } from "../llm";
import { parseTrackTerms } from "../pipeline";
import { parseProfileInput } from "../profile";
import { isRelevant, videoId } from "../script";

describe("parseProfileInput", () => {
  it("reads profile URLs for every platform", () => {
    expect(parseProfileInput("https://www.instagram.com/mkbhd/")).toEqual({ platform: "instagram", handle: "mkbhd" });
    expect(parseProfileInput("instagram.com/mkbhd")).toEqual({ platform: "instagram", handle: "mkbhd" });
    expect(parseProfileInput("https://www.tiktok.com/@khaby.lame?lang=en")).toEqual({ platform: "tiktok", handle: "khaby.lame" });
    expect(parseProfileInput("https://www.youtube.com/@mkbhd/videos")).toEqual({ platform: "youtube", handle: "@mkbhd" });
    expect(parseProfileInput("https://youtube.com/channel/UCBJycsmduvYEL83R_U4JriQ")).toEqual({ platform: "youtube", handle: "UCBJycsmduvYEL83R_U4JriQ" });
    expect(parseProfileInput("https://twitter.com/MKBHD")).toEqual({ platform: "x", handle: "MKBHD" });
    expect(parseProfileInput("https://x.com/MKBHD")).toEqual({ platform: "x", handle: "MKBHD" });
  });
  it("reads bare handles with a platform hint", () => {
    expect(parseProfileInput("@mkbhd", "instagram")).toEqual({ platform: "instagram", handle: "mkbhd" });
    expect(parseProfileInput("mkbhd", "youtube")).toEqual({ platform: "youtube", handle: "@mkbhd" });
    expect(parseProfileInput("mkbhd", "twitter")).toEqual({ platform: "x", handle: "mkbhd" });
  });
  it("rejects junk", () => {
    expect(parseProfileInput("mkbhd")).toBeNull(); // no platform
    expect(parseProfileInput("https://example.com/foo")).toBeNull();
    expect(parseProfileInput("not a handle!", "instagram")).toBeNull();
  });
});

describe("parseTrackTerms", () => {
  it("splits, trims, lowercases, de-duplicates and caps at 12", () => {
    expect(parseTrackTerms(" GTA 6  Clipping, smart rings;gta 6 clipping\nx")).toEqual(["gta 6 clipping", "smart rings"]);
    expect(parseTrackTerms(Array.from({ length: 20 }, (_, i) => `topic ${i}`).join(","))).toHaveLength(12);
  });
});

describe("extractJSON", () => {
  it("parses plain, fenced, wrapped-in-prose and <think>-prefixed JSON", () => {
    expect(extractJSON<{ a: number }>('{"a":1}')).toEqual({ a: 1 });
    expect(extractJSON<{ a: number }>('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJSON<{ a: number }>('Sure! Here it is: {"a":3} hope that helps')).toEqual({ a: 3 });
    expect(extractJSON<{ a: number }>('<think>reasoning {not json}</think>{"a":4}')).toEqual({ a: 4 });
  });
  it("throws when there is no JSON", () => {
    expect(() => extractJSON("no json here")).toThrow();
  });
});

describe("isRelevant (script reference filter)", () => {
  it("keeps on-topic titles", () => {
    expect(isRelevant("gta 6 clipping", "How to Make Money Clipping GTA 6 Videos")).toBe(true);
    expect(isRelevant("fortnite out of time finale", "Fortnite Out of Time Teaser — Chapter Finale")).toBe(true);
  });
  it("drops off-topic titles that share only generic words", () => {
    expect(isRelevant("the shortcut tech review aggregator", "Digital Real Estate Secret Shortcuts Review")).toBe(false);
    expect(isRelevant("the shortcut tech review aggregator", "iPhone Air 2 leaked specs")).toBe(false);
  });
});

describe("videoId", () => {
  it("extracts ids from watch, short and youtu.be links", () => {
    expect(videoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1")).toBe("dQw4w9WgXcQ");
    expect(videoId("https://www.youtube.com/shorts/ai1gIWacf0I")).toBe("ai1gIWacf0I");
    expect(videoId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(videoId("https://example.com")).toBeNull();
  });
});

describe("heuristicCandidates (no-LLM topic extraction)", () => {
  it("prefers phrases that recur across different sources", () => {
    const out = heuristicCandidates(
      "gaming",
      [],
      {
        youtube: ["GTA 6 clipping guide", "Why GTA 6 clipping is everywhere"],
        tiktok: ["gta 6 clipping money #gta6"],
        reddit: ["Is gta 6 clipping worth it?", "random post about cats"],
      },
      3,
    );
    expect(out[0].term).toContain("clipping");
    expect(out.length).toBeLessThanOrEqual(3);
  });
  it("never returns the niche itself", () => {
    const out = heuristicCandidates("gaming", ["gaming"], { web: ["gaming gaming gaming news"] }, 5);
    expect(out.map((c) => c.term)).not.toContain("gaming");
  });
});
