/**
 * SerpApi client — used for Google Trends (interest over time + rising/breakout
 * related queries), since Scrapingdog's Trends endpoint isn't available on
 * every plan. Responses are cached on disk like Scrapingdog's.
 */
import { config } from "./config";
import { cacheFile, readCache, writeCache, type CallMeter, type Params } from "./scrapingdog";

export class SerpApiError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

export function serpApiEnabled() {
  return Boolean(config.serpApiKey);
}

export async function serp<T = unknown>(params: Params, meter?: CallMeter): Promise<T> {
  if (!config.serpApiKey) throw new SerpApiError("SERPAPI_API_KEY is not set");
  const file = cacheFile(`serpapi_${params.engine ?? "search"}`, params);
  const cached = await readCache(file);
  if (cached !== undefined) {
    if (meter) meter.cacheHits++;
    return cached as T;
  }

  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("api_key", config.serpApiKey);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.status === 429 || res.status >= 500) {
        lastErr = new SerpApiError(`SerpApi HTTP ${res.status}: ${body.error ?? ""}`, res.status);
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      if (meter) meter.calls++;
      // SerpApi reports "no results" as an error string with HTTP 200 → treat as empty, don't cache.
      if (!res.ok || body.error) {
        if (body.error && /hasn't returned any results/i.test(body.error)) return {} as T;
        throw new SerpApiError(`SerpApi: ${body.error ?? `HTTP ${res.status}`}`, res.status);
      }
      await writeCache(file, body);
      return body as T;
    } catch (e) {
      if (e instanceof SerpApiError && e.status && e.status < 500 && e.status !== 429) throw e;
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new SerpApiError(String(lastErr));
}
