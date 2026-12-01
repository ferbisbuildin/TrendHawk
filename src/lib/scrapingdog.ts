import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config";

/** Scrapingdog endpoints TrendHawk uses, with approximate credit cost per call. */
export const ENDPOINTS = {
  google_trends: { path: "google_trends", credits: 5 },
  google: { path: "google", credits: 5 },
  youtube_search: { path: "youtube/search", credits: 5 },
  google_news: { path: "google_news/v2", credits: 5 },
  tiktok_post: { path: "tiktok/post", credits: 5 },
  google_ai_mode: { path: "google/ai_mode", credits: 10 },
  youtube_video: { path: "youtube/video", credits: 5 },
  youtube_comments: { path: "youtube/comments", credits: 5 },
  youtube_transcripts: { path: "youtube/transcripts", credits: 5 },
  x_post: { path: "x/post", credits: 5 },
  google_goto: { path: "google_goto", credits: 0 },
  instagram_comments: { path: "instagram/comments", credits: 15 },
  instagram_profile: { path: "instagram/profile", credits: 15 },
  youtube_channel: { path: "youtube/channel", credits: 5 },
  tiktok_profile: { path: "tiktok/profile", credits: 5 },
  x_profile: { path: "x/profile", credits: 5 },
} as const;

export type Endpoint = keyof typeof ENDPOINTS;
export type Params = Record<string, string | number | undefined>;

export interface CallMeter {
  credits: number;
  calls: number;
  cacheHits: number;
}

// ── API key pool: round-robin across keys, retire keys that are invalid / out of credits ──
const retired = new Map<string, number>(); // key → retired-at
const RETIRE_MS = 60 * 60_000;
let rr = 0;

function liveKeys(): string[] {
  const now = Date.now();
  return config.scrapingdogKeys.filter((k) => {
    const at = retired.get(k);
    return at === undefined || now - at > RETIRE_MS;
  });
}

function nextKey(): string {
  const live = liveKeys();
  const pool = live.length ? live : config.scrapingdogKeys; // all retired → keep trying the originals
  return pool[rr++ % pool.length];
}

function retireKey(key: string, reason: string) {
  if (!retired.has(key)) console.warn(`[scrapingdog] key …${key.slice(-4)} retired for 1h: ${reason}`);
  retired.set(key, Date.now());
}

/** Snapshot for /api/status. */
export function keyPoolStatus() {
  return { total: config.scrapingdogKeys.length, live: liveKeys().length };
}

// ── concurrency limiter (each Scrapingdog key allows `concurrency` parallel requests) ──
let active = 0;
const queue: (() => void)[] = [];
async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= config.concurrency * Math.max(1, liveKeys().length)) {
    await new Promise<void>((r) => queue.push(r));
  }
  active++;
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

export function cacheFile(endpoint: string, params: Params) {
  const key = JSON.stringify(
    [endpoint, Object.entries(params).filter(([, v]) => v !== undefined).sort()],
  );
  const hash = createHash("sha1").update(key).digest("hex").slice(0, 16);
  return path.join(config.dataDir, "cache", `${endpoint}-${hash}.json`);
}

export async function readCache(file: string): Promise<unknown | undefined> {
  try {
    const stat = await fs.stat(file);
    if (Date.now() - stat.mtimeMs > config.cacheTtlMs) return undefined;
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return undefined;
  }
}

export async function writeCache(file: string, data: unknown) {
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(data));
  } catch {
    /* cache is best-effort */
  }
}

export class ScrapingdogError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

/**
 * Call a Scrapingdog API. Responses are cached on disk for CACHE_TTL_HOURS.
 */
export async function sd<T = unknown>(
  endpoint: Endpoint,
  params: Params,
  meter?: CallMeter,
): Promise<T> {
  if (!config.scrapingdogKeys.length) {
    throw new ScrapingdogError("SCRAPINGDOG_API_KEY is not set — add it to .env");
  }

  const file = cacheFile(endpoint, params);
  const cached = await readCache(file);
  if (cached !== undefined) {
    if (meter) meter.cacheHits++;
    return cached as T;
  }

  const buildUrl = (key: string) => {
    const url = new URL(`https://api.scrapingdog.com/${ENDPOINTS[endpoint].path}`);
    url.searchParams.set("api_key", key);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }
    return url;
  };

  const { data, empty } = await withSlot(async () => {
    let lastErr: unknown;
    let emptyData: unknown;
    let key = nextKey();
    for (let attempt = 0; attempt < 3 + config.scrapingdogKeys.length; attempt++) {
      try {
        const res = await fetch(buildUrl(key), { signal: AbortSignal.timeout(60_000) });
        if (res.status === 401 || res.status === 402 || res.status === 403) {
          // Key invalid / out of credits → retire it and move to the next one.
          const body = await res.text().catch(() => "");
          retireKey(key, `HTTP ${res.status}: ${body.slice(0, 120)}`);
          lastErr = new ScrapingdogError(`Scrapingdog ${endpoint} HTTP ${res.status}: ${body.slice(0, 200)}`, res.status);
          const next = nextKey();
          if (next === key) throw lastErr;
          key = next;
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          lastErr = new ScrapingdogError(`Scrapingdog ${endpoint} HTTP ${res.status}`, res.status);
          await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
          key = nextKey(); // spread load across keys
          continue;
        }
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          if (/credit|quota|exhaust|expired|upgrade your plan|invalid api key/i.test(body)) {
            retireKey(key, body.slice(0, 120));
            const next = nextKey();
            if (next !== key) {
              key = next;
              continue;
            }
          }
          // Transient scraper hiccup ("Something went wrong, please try again") → retry once.
          // (Not for Trends, which returns this permanently on plans without it.)
          if (res.status === 400 && /try again/i.test(body) && endpoint !== "google_trends" && attempt === 0) {
            lastErr = new ScrapingdogError(`Scrapingdog ${endpoint} HTTP 400: ${body.slice(0, 200)}`, 400);
            continue;
          }
          throw new ScrapingdogError(`Scrapingdog ${endpoint} HTTP ${res.status}: ${body.slice(0, 200)}`, res.status);
        }
        const json = (await res.json()) as unknown;
        if (meter) {
          meter.calls++;
          meter.credits += ENDPOINTS[endpoint].credits;
        }
        // Scrapers occasionally return a well-formed but empty page → retry once.
        if (isEmptyResponse(endpoint, json) && attempt === 0) {
          emptyData = json;
          continue;
        }
        return { data: json, empty: isEmptyResponse(endpoint, json) };
      } catch (e) {
        if (e instanceof ScrapingdogError && e.status && e.status < 500 && e.status !== 429) throw e;
        lastErr = e;
      }
    }
    if (emptyData !== undefined) return { data: emptyData, empty: true };
    throw lastErr instanceof Error ? lastErr : new ScrapingdogError(String(lastErr));
  });

  if (!empty) await writeCache(file, data); // never cache empty pages
  return data as T;
}

/** True when a response parsed fine but contains no usable results. */
function isEmptyResponse(endpoint: Endpoint, data: unknown): boolean {
  const d = (data ?? {}) as Record<string, unknown>;
  const len = (k: string) => (Array.isArray(d[k]) ? (d[k] as unknown[]).length : 0);
  switch (endpoint) {
    case "youtube_search":
      return len("video_results") + len("shorts_results") + len("channel_results") === 0;
    case "google":
      return len("organic_results") === 0;
    case "google_news":
      return len("news_results") === 0;
    default:
      return false;
  }
}
