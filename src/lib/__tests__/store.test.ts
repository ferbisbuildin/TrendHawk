import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../config";
import { getScan, listScans, saveScan } from "../store";
import type { ScanResult } from "../types";

const URL_ = "https://example-ref.supabase.co";
const KEY = "sb_secret_test_key";

function fakeScan(id = "abc-123"): ScanResult {
  return {
    id,
    createdAt: "2026-12-01T10:00:00.000Z",
    mode: "discover",
    input: "fitness",
    geo: "US",
    llm: null,
    trendsAvailable: false,
    credits: 1,
    apiCalls: 1,
    cacheHits: 0,
    durationMs: 10,
    candidates: ["a", "b", "c", "d"].map((term, i) => ({
      term,
      signals: { trends: null, google: null, youtube: null, social: [], news: null },
      score: { total: 90 - i, stage: "Emerging" },
    })) as unknown as ScanResult["candidates"],
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let tmp: string;
const orig = { dataDir: config.dataDir, supabaseUrl: config.supabaseUrl, supabaseKey: config.supabaseKey };

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "th-store-"));
  config.dataDir = tmp;
  config.supabaseUrl = URL_;
  config.supabaseKey = KEY;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  Object.assign(config, orig);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("store (supabase)", () => {
  it("upserts with the right URL, headers and body", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    await saveScan(fakeScan());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${URL_}/rest/v1/scans?on_conflict=id`);
    expect(init.method).toBe("POST");
    const h = init.headers as Record<string, string>;
    expect(h.apikey).toBe(KEY);
    expect(h.Authorization).toBe(`Bearer ${KEY}`);
    expect(h["Content-Type"]).toBe("application/json");
    expect(h.Prefer).toBe("resolution=merge-duplicates,return=minimal");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ id: "abc-123", created_at: "2026-12-01T10:00:00.000Z", mode: "discover", input: "fitness", geo: "US" });
    expect(body.data.candidates).toHaveLength(4);
    expect(body.data._top).toEqual([
      { term: "a", score: 90, stage: "Emerging" },
      { term: "b", score: 89, stage: "Emerging" },
      { term: "c", score: 88, stage: "Emerging" },
    ]);
    // nothing written to disk on success
    await expect(fs.readdir(path.join(tmp, "scans"))).rejects.toThrow();
  });

  it("lists summaries without downloading full blobs", async () => {
    const fetchMock = vi.fn(async () =>
      json([{ id: "x1", created_at: "2026-12-01T10:00:00+00:00", mode: "track", input: null, geo: "GB", top: [{ term: "t", score: 50, stage: "Rising" }] }]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const list = await listScans(5);
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe(`${URL_}/rest/v1/scans?select=id,created_at,mode,input,geo,top:data->_top&order=created_at.desc&limit=5`);
    expect(list).toEqual([{ id: "x1", createdAt: "2026-12-01T10:00:00.000Z", mode: "track", input: "", geo: "GB", top: [{ term: "t", score: 50, stage: "Rising" }] }]);
  });

  it("gets a scan and strips the internal summary", async () => {
    const scan = fakeScan("good-id");
    const fetchMock = vi.fn(async () => json([{ data: { ...scan, _top: [] } }]));
    vi.stubGlobal("fetch", fetchMock);
    expect(await getScan("good-id")).toEqual(scan);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(`${URL_}/rest/v1/scans?select=data&id=eq.good-id&limit=1`);
  });

  it("rejects bad ids without calling fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const id of ["../etc/passwd", "a b", "", "x".repeat(41), "id,or=1"]) expect(await getScan(id)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("store fallback to disk", () => {
  it("writes to disk and reads back when Supabase returns 404", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ message: "relation does not exist" }, 404)));
    await saveScan(fakeScan("fb-1"));
    expect(JSON.parse(await fs.readFile(path.join(tmp, "scans", "fb-1.json"), "utf8")).id).toBe("fb-1");
    expect((await listScans()).map((s) => s.id)).toEqual(["fb-1"]);
    expect((await getScan("fb-1"))?.id).toBe("fb-1");
    expect(console.warn).toHaveBeenCalled();
    const warnText = (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join(" ");
    expect(warnText).not.toContain(KEY);
  });

  it("falls back when fetch throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    await saveScan(fakeScan("fb-2"));
    expect((await listScans()).map((s) => s.id)).toEqual(["fb-2"]);
    expect((await getScan("fb-2"))?.candidates).toHaveLength(4);
  });

  it("uses disk only when Supabase is not configured", async () => {
    config.supabaseUrl = "";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await saveScan(fakeScan("local-1"));
    expect((await listScans())[0]).toMatchObject({ id: "local-1", top: [{ term: "a" }, { term: "b" }, { term: "c" }] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
