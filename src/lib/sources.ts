/**
 * One function per data source. Each returns a normalised signal, or null when
 * the source fails, so one broken API never kills a scan.
 *
 * Shapes verified against live Scrapingdog responses (Dec 2026):
 *  - google: organic_results[{title, link, displayed_link, snippet, date}],
 *            relatedSearches; search_information.total_results is unreliable.
 *            `site:` filtering is occasionally ignored → we verify hosts.
 *  - youtube/search: unfiltered returns mostly shorts_results (no dates);
 *            sp=EgIIBA== ("this month") / EgIIAw== ("this week") return dated
 *            video_results with published_date like "2w ago", views "71,620 views".
 *  - google_news/v2: news_results[{title, link, source, date(ISO)}]
 *  - tiktok/post: needs username + post_id; returns stats{plays,likes}, created_at_unix, hashtags[{title}]
 *  - google_trends: returns HTTP 400 on some plans → optional, auto-disabled per scan.
 */
import { ageDays, hostOf, median, parseCount, snippetEngagement } from "./parse";
import { ScrapingdogError, sd, type CallMeter } from "./scrapingdog";
import { SerpApiError, serp, serpApiEnabled } from "./serpapi";
import type { Evidence, GoogleSignal, NewsSignal, SocialPlatform, SocialSignal, TrendsSignal, YouTubeSignal } from "./types";

export type Logger = (msg: string, level?: "info" | "warn") => void;

export interface Ctx {
  geo: string;
  meter: CallMeter;
  log: Logger;
  /** null = untested, false = unavailable for this scan */
  trendsOk: boolean | null;
}

const YT_THIS_MONTH = "EgIIBA==";
const YT_THIS_WEEK = "EgIIAw==";

/* ---------- raw response shapes (only fields we read) ---------- */
interface RawTrends {
  interest_over_time?: {
    timeline_data?: { date?: string; values?: { query?: string; value?: number | string; extracted_value?: number | string }[] }[];
  };
}
interface RawOrganic { title?: string; link?: string; displayed_link?: string; snippet?: string; date?: string }
type RawRelated = string | { query?: string; title?: string };
interface RawGoogle {
  search_information?: { total_results?: number | string };
  organic_results?: RawOrganic[];
  relatedSearches?: RawRelated[];
  related_searches?: RawRelated[];
}
interface RawYTVideo { title?: string; link?: string; published_date?: string; views?: string | number; channel?: { name?: string } }
interface RawYouTube {
  video_results?: RawYTVideo[];
  shorts_results?: { shorts?: { title?: string; link?: string; views?: number | string; views_original?: string }[] }[];
}
interface RawNews { news_results?: { title?: string; link?: string; source?: string | { name?: string }; date?: string }[] }
/** Live shape (docs say `statistics`, the live API says `stats`). */
interface RawTikTokPost {
  description?: string;
  created_at?: number | string;
  created_at_unix?: number | string;
  stats?: { plays?: number | string; likes?: number | string };
  statistics?: { plays?: number | string; likes?: number | string };
  hashtags?: { title?: string }[];
}

interface RawXPost {
  tweet_id?: string;
  post_url?: string;
  tweet?: string;
  views?: number | string;
  likes?: number | string;
  created_at?: string;
  entities?: { hashtags?: (string | { text?: string })[] };
}

async function safe<T>(label: string, ctx: Ctx, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    ctx.log(`${label} failed: ${e instanceof Error ? e.message : String(e)}`, "warn");
    return null;
  }
}

const country = (ctx: Ctx) => ctx.geo.toLowerCase() || "us";
const relatedText = (r: RawRelated) => (typeof r === "string" ? r : r.query ?? r.title ?? "").trim();

/** Prefer a direct URL; Google sometimes returns opaque google.com/url redirects. */
function bestLink(r: RawOrganic): string {
  const link = r.link ?? "";
  if (link && !/^https?:\/\/(www\.)?google\.[^/]+\/url\?/.test(link)) return link;
  return link || (r.displayed_link ?? "").split(" ")[0];
}

/* ---------- Google Trends (optional; batched up to 5 terms per call) ---------- */
export async function trendsFor(terms: string[], ctx: Ctx): Promise<Map<string, TrendsSignal>> {
  const out = new Map<string, TrendsSignal>();
  if (ctx.trendsOk === false) return out;
  for (let i = 0; i < terms.length; i += 5) {
    const batch = terms.slice(i, i + 5);
    let raw: RawTrends;
    try {
      raw = serpApiEnabled()
        ? await serp<RawTrends>(
            { engine: "google_trends", q: batch.join(","), data_type: "TIMESERIES", date: "today 3-m", geo: ctx.geo || undefined },
            ctx.meter,
          )
        : await sd<RawTrends>(
            "google_trends",
            { query: batch.join(","), data_type: "TIMESERIES", date: "today 3-m", geo: ctx.geo || undefined },
            ctx.meter,
          );
    } catch (e) {
      const unavailable =
        (e instanceof ScrapingdogError && e.status === 400) ||
        (e instanceof SerpApiError && (e.status === 401 || /api key|account|plan|searches/i.test(e.message)));
      if (unavailable) {
        ctx.trendsOk = false;
        ctx.log(
          serpApiEnabled()
            ? `Google Trends via SerpApi unavailable (${e instanceof Error ? e.message : e}) — measuring velocity from content timestamps instead`
            : "Google Trends unavailable (set SERPAPI_API_KEY) — measuring velocity from content timestamps instead",
          "warn",
        );
        return out;
      }
      ctx.log(`Google Trends failed: ${e instanceof Error ? e.message : e}`, "warn");
      continue;
    }
    const timeline = raw?.interest_over_time?.timeline_data ?? [];
    if (!timeline.length) continue;
    ctx.trendsOk = true;
    batch.forEach((term, idx) => {
      const dates: string[] = [];
      const values: number[] = [];
      for (const point of timeline) {
        const v = point.values?.find((x) => x.query?.toLowerCase() === term.toLowerCase()) ?? point.values?.[idx];
        dates.push(point.date ?? "");
        values.push(Number(v?.extracted_value ?? v?.value ?? 0) || 0);
      }
      out.set(term, summariseSeries(dates, values));
    });
  }
  return out;
}

export function summariseSeries(dates: string[], values: number[]): TrendsSignal {
  const recentN = Math.max(2, Math.round(values.length * 0.16));
  const recent = values.slice(-recentN);
  const prior = values.slice(0, -recentN);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const recentAvg = avg(recent);
  const priorAvg = avg(prior);
  return { dates, values, growth: (recentAvg + 1) / (priorAvg + 1), recentAvg, priorAvg };
}

/* ---------- Google Trends rising / breakout related searches (SerpApi) ---------- */
export interface RisingQuery {
  query: string;
  /** growth in %, "Breakout" (>5000%) is reported as 5000 */
  growth: number;
  breakout: boolean;
}

interface RawRisingResp {
  related_queries?: { rising?: { query?: string; value?: string; extracted_value?: number }[] };
}

/** Searches around a topic that grew the most in the last 7 days — the earliest "breakout" signal. */
export async function risingQueries(topic: string, ctx: Ctx): Promise<RisingQuery[]> {
  if (!serpApiEnabled() || ctx.trendsOk === false) return [];
  try {
    const raw = await serp<RawRisingResp>(
      { engine: "google_trends", q: topic, data_type: "RELATED_QUERIES", date: "now 7-d", geo: ctx.geo || undefined },
      ctx.meter,
    );
    return (raw.related_queries?.rising ?? [])
      .filter((r) => r.query)
      .map((r) => {
        const breakout = /breakout/i.test(r.value ?? "");
        return { query: r.query!.trim(), growth: breakout ? 5000 : Number(r.extracted_value) || parseCount(r.value), breakout };
      })
      .slice(0, 15);
  } catch (e) {
    ctx.log(`Google Trends rising searches failed: ${e instanceof Error ? e.message : e}`, "warn");
    return [];
  }
}

/* ---------- Google "Trending Now" (public RSS, no key) ---------- */
export interface TrendingNowItem {
  title: string;
  traffic: number;
  news: string[];
}

/** What people are searching for right now (last ~24h), from Google Trends' public RSS feed. */
export async function trendingNow(ctx: Ctx): Promise<TrendingNowItem[]> {
  try {
    const res = await fetch(`https://trends.google.com/trending/rss?geo=${encodeURIComponent(ctx.geo || "US")}`, {
      signal: AbortSignal.timeout(15_000),
      headers: { "user-agent": "Mozilla/5.0 (TrendHawk)" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const decode = (s: string) =>
      s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => ({
      title: decode(/<title>([\s\S]*?)<\/title>/.exec(item)?.[1] ?? ""),
      traffic: parseCount(/<ht:approx_traffic>([\s\S]*?)<\/ht:approx_traffic>/.exec(item)?.[1] ?? ""),
      news: [...item.matchAll(/<ht:news_item_title>([\s\S]*?)<\/ht:news_item_title>/g)].map((m) => decode(m[1])).slice(0, 2),
    })).filter((x) => x.title);
  } catch (e) {
    ctx.log(`Google Trending Now feed failed: ${e instanceof Error ? e.message : e}`, "warn");
    return [];
  }
}

/* ---------- Google Search ---------- */
export async function googleFor(term: string, ctx: Ctx): Promise<GoogleSignal | null> {
  const raw = await safe(`Google "${term}"`, ctx, () =>
    sd<RawGoogle>("google", { query: `"${term}"`, country: country(ctx), advance_search: "true" }, ctx.meter),
  );
  if (!raw) return null;
  const total = parseCount(raw.search_information?.total_results);
  return {
    // total_results is sometimes just the page count (e.g. 96) → only trust real-looking estimates.
    totalResults: total >= 10_000 ? total : 0,
    related: [...(raw.relatedSearches ?? []), ...(raw.related_searches ?? [])].map(relatedText).filter(Boolean).slice(0, 8),
    top: (raw.organic_results ?? []).slice(0, 5).map((r) => ({
      title: r.title ?? "",
      link: bestLink(r),
      source: "google" as const,
      meta: r.snippet?.slice(0, 180),
      ageDays: ageDays(r.date, r.snippet),
    })),
  };
}

/** Recent web results for discovery (titles + snippets + related searches). */
export async function googleCorpus(query: string, ctx: Ctx, recent = "qdr:w") {
  const raw = await safe(`Google "${query}"`, ctx, () =>
    sd<RawGoogle>("google", { query, country: country(ctx), tbs: recent || undefined }, ctx.meter),
  );
  const related = [...(raw?.relatedSearches ?? []), ...(raw?.related_searches ?? [])].map(relatedText).filter(Boolean);
  const texts = (raw?.organic_results ?? []).map((r) => `${r.title ?? ""} — ${r.snippet ?? ""}`);
  return { related, texts };
}

/* ---------- Social platforms via Google site: search ---------- */
const SITE: Record<SocialPlatform, { site: string; hosts: RegExp }> = {
  tiktok: { site: "tiktok.com", hosts: /(^|\.)tiktok\.com$/ },
  instagram: { site: "instagram.com", hosts: /(^|\.)instagram\.com$/ },
  x: { site: "x.com", hosts: /(^|\.)(x|twitter)\.com$/ },
  reddit: { site: "reddit.com", hosts: /(^|\.)reddit\.com$/ },
};

async function siteSearch(platform: SocialPlatform, term: string, ctx: Ctx, tbs?: string): Promise<RawOrganic[] | null> {
  const { site, hosts } = SITE[platform];
  const onSite = (r: RawOrganic) => hosts.test(hostOf(r.displayed_link) || hostOf(r.link));
  // Google occasionally ignores `site:` for some phrasings → verify hosts, try an alternate.
  const variants = [`site:${site} ${term}`, `"${term}" site:${site}`];
  let lastOk: RawOrganic[] | null = null;
  for (const query of variants) {
    const raw = await safe(`${platform} search "${term}"`, ctx, () => sd<RawGoogle>("google", { query, country: country(ctx), tbs }, ctx.meter));
    if (!raw) continue;
    const matched = (raw.organic_results ?? []).filter(onSite);
    lastOk = matched;
    if (matched.length || !(raw.organic_results ?? []).length) return matched;
  }
  return lastOk;
}

const TIKTOK_VIDEO = /^https:\/\/(?:www\.)?tiktok\.com\/@([^/?#]+)\/video\/(\d+)/;

/** Real post data via the TikTok Post API for direct video links (needs username + post_id). */
async function tiktokPosts(links: string[], max: number, ctx: Ctx) {
  const targets = links
    .map((url) => ({ url, m: TIKTOK_VIDEO.exec(url) }))
    .filter((x): x is { url: string; m: RegExpExecArray } => x.m !== null)
    .slice(0, max);
  const out = await Promise.all(
    targets.map(async ({ url, m }) => ({
      url,
      p: await safe("TikTok post", ctx, () => sd<RawTikTokPost>("tiktok_post", { username: decodeURIComponent(m[1]), post_id: m[2] }, ctx.meter)),
    })),
  );
  return out.filter((x): x is { url: string; p: RawTikTokPost } => x.p !== null);
}

function postCreatedSecs(p: RawTikTokPost): number {
  const unix = Number(p.created_at_unix ?? p.created_at);
  if (Number.isFinite(unix) && unix > 1e9) return unix > 1e12 ? unix / 1000 : unix;
  const t = Date.parse(String(p.created_at ?? ""));
  return Number.isNaN(t) ? 0 : t / 1000;
}

export async function socialFor(platform: SocialPlatform, term: string, ctx: Ctx, samplePosts = 2): Promise<SocialSignal | null> {
  const results = await siteSearch(platform, term, ctx, "qdr:m");
  if (results === null) return null;

  const items = results.map((r) => ({ r, age: ageDays(r.date, r.snippet), eng: snippetEngagement(`${r.title ?? ""} ${r.snippet ?? ""}`) }));
  const samples: Evidence[] = items.slice(0, 6).map(({ r, age, eng }) => ({
    title: (r.title ?? "").replace(/\s*[|·-]\s*(TikTok|Instagram|Reddit|X)\s*$/i, ""),
    link: bestLink(r),
    source: platform,
    meta: [eng.likes ? `${eng.likes.toLocaleString("en-US")} likes` : "", eng.posts ? `${eng.posts.toLocaleString("en-US")} posts` : "", r.snippet?.slice(0, 140) ?? ""]
      .filter(Boolean)
      .join(" · "),
    ageDays: age,
  }));

  const posts: SocialSignal["posts"] = [];
  if (platform === "tiktok" && samplePosts > 0) {
    for (const { url, p } of await tiktokPosts(results.map((r) => r.link ?? ""), samplePosts, ctx)) {
      const secs = postCreatedSecs(p);
      if (!secs) continue;
      const age = Math.max(0.5, (Date.now() / 1000 - secs) / 86400);
      const stats = p.stats ?? p.statistics;
      const plays = parseCount(stats?.plays);
      posts.push({
        url,
        plays,
        likes: parseCount(stats?.likes),
        ageDays: Math.round(age * 10) / 10,
        playsPerDay: Math.round(plays / age),
        hashtags: (p.hashtags ?? []).map((h) => h.title ?? "").filter(Boolean).slice(0, 8),
      });
    }
  }
  if (platform === "x" && samplePosts > 0) {
    // Real view/like counts via the X Post API (live shape: views, likes, created_at "Sun Nov 29 23:39:23 +0000 2026").
    const ids = [...new Set(results.map((r) => /(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/.exec(r.link ?? "")?.[1]).filter((x): x is string => !!x))].slice(0, samplePosts);
    const fetched = await Promise.all(ids.map((id) => safe("X post", ctx, () => sd<RawXPost>("x_post", { tweetId: id }, ctx.meter))));
    for (const p of fetched) {
      if (!p?.tweet_id) continue;
      const t = Date.parse(p.created_at ?? "");
      const age = Number.isNaN(t) ? 7 : Math.max(0.5, (Date.now() - t) / 86400_000);
      const views = parseCount(p.views);
      posts.push({
        url: p.post_url ?? "",
        plays: views,
        likes: parseCount(p.likes),
        ageDays: Math.round(age * 10) / 10,
        playsPerDay: Math.round(views / age),
        hashtags: (p.entities?.hashtags ?? []).map((h) => (typeof h === "string" ? h : h.text ?? "")).filter(Boolean),
      });
    }
  }

  const dated = items.filter((i) => i.age !== undefined);
  return {
    platform,
    monthCount: items.length,
    weekCount: dated.filter((i) => (i.age as number) <= 7).length,
    dated: dated.length,
    maxLikes: Math.max(0, ...items.map((i) => i.eng.likes)),
    tagPosts: Math.max(0, ...items.map((i) => i.eng.posts)),
    samples,
    posts,
  };
}

/** This week's posts on a platform for discovery (titles/snippets, + real TikTok captions & hashtags). */
export async function socialCorpus(platform: SocialPlatform, query: string, ctx: Ctx, samplePosts = 0) {
  const results = (await siteSearch(platform, query, ctx, "qdr:w")) ?? [];
  const texts = results.map((r) => `${r.title ?? ""} — ${r.snippet ?? ""}`);
  if (platform === "tiktok" && samplePosts > 0) {
    for (const { p } of await tiktokPosts(results.map((r) => r.link ?? ""), samplePosts, ctx)) {
      const tags = (p.hashtags ?? []).map((h) => `#${h.title ?? ""}`).join(" ");
      texts.push(`${(p.description ?? "").slice(0, 300)} ${tags}`);
    }
  }
  return texts;
}

/* ---------- YouTube ---------- */
export async function youtubeFor(term: string, ctx: Ctx): Promise<YouTubeSignal | null> {
  const [month, any] = await Promise.all([
    safe(`YouTube "${term}" (this month)`, ctx, () => sd<RawYouTube>("youtube_search", { search_query: term, country: country(ctx), sp: YT_THIS_MONTH }, ctx.meter)),
    safe(`YouTube "${term}"`, ctx, () => sd<RawYouTube>("youtube_search", { search_query: term, country: country(ctx) }, ctx.meter)),
  ]);
  if (!month && !any) return null;

  const vids = (month?.video_results ?? []).map((v) => ({
    title: v.title ?? "",
    link: v.link ?? "",
    views: parseCount(v.views),
    age: ageDays(v.published_date),
    channel: v.channel?.name ?? "",
  }));
  const allViews = [
    ...(any?.video_results ?? []).map((v) => parseCount(v.views)),
    ...(any?.shorts_results ?? []).flatMap((g) => g.shorts ?? []).map((s) => parseCount(s.views ?? s.views_original)),
    ...vids.map((v) => v.views),
  ];
  return {
    monthCount: vids.length,
    weekCount: vids.filter((v) => v.age !== undefined && v.age <= 7).length,
    monthViews: vids.reduce((a, v) => a + v.views, 0),
    medianViews: median(vids.map((v) => v.views)),
    maxMonthViews: Math.max(0, ...vids.map((v) => v.views)),
    maxViews: Math.max(0, ...allViews),
    top: [...vids]
      .sort((a, b) => b.views - a.views)
      .slice(0, 5)
      .map((v) => ({ title: v.title, link: v.link, source: "youtube" as const, meta: `${v.channel} · ${v.views.toLocaleString("en-US")} views`, ageDays: v.age })),
  };
}

/** This week's YouTube uploads for a discovery query (title + views). */
export async function youtubeCorpus(query: string, ctx: Ctx) {
  const raw = await safe(`YouTube "${query}"`, ctx, () => sd<RawYouTube>("youtube_search", { search_query: query, country: country(ctx), sp: YT_THIS_WEEK }, ctx.meter));
  return (raw?.video_results ?? []).filter((v) => v.title).map((v) => `${v.title} (${parseCount(v.views).toLocaleString("en-US")} views, ${v.published_date ?? "this week"})`);
}

/* ---------- Google News ---------- */
export async function newsFor(term: string, ctx: Ctx): Promise<NewsSignal | null> {
  const raw = await safe(`News "${term}"`, ctx, () => sd<RawNews>("google_news", { query: `"${term}"`, country: country(ctx) }, ctx.meter));
  if (!raw) return null;
  const items = (raw.news_results ?? []).map((n) => ({
    title: n.title ?? "",
    link: n.link ?? "",
    source: "news" as const,
    meta: typeof n.source === "string" ? n.source : n.source?.name,
    ageDays: ageDays(n.date),
  }));
  const within = (d: number) => items.filter((n) => n.ageDays !== undefined && n.ageDays <= d).length;
  return {
    total: items.length,
    last7: within(7),
    last30: within(30),
    last365: within(365),
    top: [...items].sort((a, b) => (a.ageDays ?? 9e9) - (b.ageDays ?? 9e9)).slice(0, 4),
  };
}

/* ---------- Google AI Mode (Google's own AI answer, grounded in fresh web results) ---------- */
interface RawAIMode {
  text_blocks?: { type?: string; snippet?: string; items?: { snippet?: string }[] }[];
  references?: { title?: string; link?: string; source?: string }[];
}

/** Ask Google AI Mode a question; returns its answer lines and cited sources. */
export async function aiMode(question: string, ctx: Ctx): Promise<{ lines: string[]; sources: Evidence[] }> {
  const raw = await safe("Google AI Mode", ctx, () => sd<RawAIMode>("google_ai_mode", { query: question, country: country(ctx) }, ctx.meter));
  const clean = (s?: string) => (s ?? "").replace(/\[Highlight (start|end)\]/g, "").replace(/\s+/g, " ").trim();
  const lines = (raw?.text_blocks ?? [])
    .flatMap((b) => [clean(b.snippet), ...(b.items ?? []).map((i) => clean(i.snippet))])
    .filter((l) => l.length > 20 && !/^would you like/i.test(l));
  const sources: Evidence[] = (raw?.references ?? [])
    .filter((r) => r.link)
    .slice(0, 6)
    .map((r) => ({ title: r.title ?? r.link!, link: r.link!, source: "google" as const, meta: r.source ? `via Google AI Mode · ${r.source}` : "via Google AI Mode" }));
  return { lines, sources };
}

export async function newsCorpus(query: string, ctx: Ctx) {
  const raw = await safe(`News "${query}"`, ctx, () => sd<RawNews>("google_news", { query, country: country(ctx) }, ctx.meter));
  return (raw?.news_results ?? []).filter((n) => (ageDays(n.date) ?? 9e9) <= 14).map((n) => n.title ?? "");
}
