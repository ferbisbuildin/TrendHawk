/**
 * Discovery: surface specific *breakout topics* creators could make content
 * about right now — events, games, content formats (e.g. "GTA 6 clipping"),
 * challenges, memes, products, techniques — from this week's content.
 */
import { chatJSON, llmEnabled } from "./llm";
import { aiMode, googleCorpus, newsCorpus, risingQueries, socialCorpus, trendingNow, youtubeCorpus, type Ctx } from "./sources";

const STOP = new Set(
  `a an the and or of for to in on at with from by is are was be it its this that these those you your my our we i me he she they them his her
how why what who when where which new best top vs review reviews tried trying try days day week weeks month months year years
2023 2024 2025 2026 2027 everyone everything thing things get got just really can will worth trend trends trending viral guide
complete know first look honest inside rise next big suddenly into official video videos shorts short tiktok youtube instagram reddit twitter
news fyp foryou foryoupage viralvideo explore reels reel post posts comments likes like follow subscribe views view
ago hours minutes watch latest more most all one two not no yes so very too also here there now today about out up down over under than then
part episode ep live full official new free vs`.split(/\s+/),
);

function tokens(text: string) {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\([^)]*views[^)]*\)/g, " ")
    .replace(/[^a-z0-9#\s'-]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^['-]+|['-]+$/g, ""))
    .filter(Boolean);
}

function ngrams(text: string, n: number): string[] {
  const words = tokens(text).filter((w) => !w.startsWith("#"));
  const out: string[] = [];
  for (let i = 0; i + n <= words.length; i++) {
    const g = words.slice(i, i + n);
    if (STOP.has(g[0]) || STOP.has(g[n - 1]) || g.some((w) => w.length < 2 || /^\d+$/.test(w))) continue;
    out.push(g.join(" "));
  }
  return out;
}

/** No-LLM fallback: phrases/hashtags that recur across *different* sources. */
export function heuristicCandidates(niche: string, related: string[], corpora: Record<string, string[]>, max: number) {
  const nicheWords = new Set(tokens(niche));
  const score = new Map<string, { n: number; sources: Set<string> }>();
  const bump = (g: string, src: string, w = 1) => {
    const e = score.get(g) ?? { n: 0, sources: new Set<string>() };
    e.n += w;
    e.sources.add(src);
    score.set(g, e);
  };
  for (const [src, texts] of Object.entries(corpora)) {
    for (const t of texts) {
      for (const g of new Set([...ngrams(t, 2), ...ngrams(t, 3)])) bump(g, src);
      for (const h of tokens(t).filter((w) => w.startsWith("#") && w.length > 4)) {
        const tag = h.slice(1);
        if (!STOP.has(tag) && !nicheWords.has(tag)) bump(tag, src, 0.5);
      }
    }
  }
  for (const r of related) {
    const k = r.toLowerCase().trim();
    if (k && k !== niche.toLowerCase()) bump(k, "related", 2);
  }
  const ranked = [...score.entries()]
    .filter(([g, e]) => e.n >= 2 && !tokens(g).every((w) => nicheWords.has(w) || STOP.has(w)))
    .map(([g, e]) => [g, e.n * (1 + 0.6 * (e.sources.size - 1))] as const)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  const picked: string[] = [];
  for (const [g] of ranked) {
    if (picked.some((p) => p.includes(g) || g.includes(p))) continue;
    picked.push(g);
    if (picked.length >= max) break;
  }
  return picked.map((term) => ({ term, reason: "Recurs across this week's videos, posts and news" }));
}

export async function discoverCandidates(niche: string, max: number, ctx: Ctx, creator?: string): Promise<{ term: string; reason?: string }[]> {
  const n = niche.trim();
  const year = new Date().getFullYear();
  ctx.log(n ? `Sweeping this week's YouTube, TikTok, Reddit, X, Instagram & news in “${n}”…` : "Sweeping what's breaking right now across Google, YouTube, TikTok, Reddit, X & news…");

  const [ytA, ytB, tiktok, reddit, x, instagram, web, news, hot, rising, ai] = await Promise.all([
    youtubeCorpus(n || "trending", ctx),
    youtubeCorpus(n ? `${n} trend` : "everyone is talking about", ctx),
    socialCorpus("tiktok", n ? `${n} trend` : "new trend", ctx, 3),
    socialCorpus("reddit", n ? `${n}` : "everyone talking about", ctx),
    socialCorpus("x", n ? `${n}` : "trending", ctx),
    socialCorpus("instagram", n ? `${n} trend` : "new trend", ctx),
    googleCorpus(n ? `${n} trend ${year}` : `viral trend this week`, ctx, "qdr:w"),
    newsCorpus(n ? `${n}` : "viral trend", ctx),
    n ? Promise.resolve([]) : trendingNow(ctx),
    n ? risingQueries(n, ctx) : Promise.resolve([]),
    aiMode(
      n
        ? `What ${n} topics, formats, challenges and memes are suddenly going viral on TikTok, YouTube, Instagram and X this week? Be specific.`
        : "What topics, memes, challenges and formats are suddenly going viral on TikTok, YouTube, Instagram and X this week? Be specific.",
      ctx,
    ),
  ]);

  const corpora: Record<string, string[]> = {
    youtube: [...ytA, ...ytB],
    tiktok,
    reddit,
    x,
    instagram,
    web: web.texts,
    news,
  };
  if (ai.lines.length) corpora.google_ai_mode = ai.lines;
  if (hot.length) corpora.google_trending_now = hot.map((h) => `${h.title} (${h.traffic.toLocaleString("en-US")}+ searches) ${h.news.join(" / ")}`);
  if (rising.length) {
    corpora.google_trends_rising = rising.map((r) => `${r.query} (${r.breakout ? "BREAKOUT, >5000%" : `+${r.growth}%`} searches this week)`);
  }
  // Rising/breakout searches are the strongest early signal → weigh them like related searches.
  const related = [...rising.map((r) => r.query), ...web.related];
  const total = Object.values(corpora).reduce((a, xs) => a + xs.length, 0);
  ctx.log(`Collected ${total} fresh items — ${Object.entries(corpora).map(([k, v]) => `${k.replace(/_/g, " ")} ${v.length}`).join(", ")}`);
  if (!total && !related.length) return [];

  if (llmEnabled()) {
    try {
      const lines = Object.entries(corpora).flatMap(([src, xs]) => xs.slice(0, 20).map((t) => `[${src}] ${t.slice(0, 220)}`));
      const res = await chatJSON<{ candidates: { term: string; reason: string }[] }>(
        `You are TrendHawk, a trend scout for YouTubers, TikTokers and influencers (new and established).
Your job: from this week's raw content, find BREAKOUT TOPICS a creator could make a video about right now — things that suddenly
started blowing up and that people across platforms are talking about. Examples of the kind of thing to find: a game/movie/product
launch and the content wave around it ("GTA 6 clipping", "GTA 6 map leak"), a new content format or side-hustle ("clipping videos"),
a challenge, meme or sound, a viral news story, a technique or tool everyone is trying.
Rules: each term must be a specific, searchable phrase of 1-6 words; no generic categories ("gaming news", "fitness tips");
no duplicates or near-duplicates; prefer topics that show up in more than one source and look new or accelerating;
skip evergreen topics and things that peaked long ago.`,
        `${n ? `Creator niche: ${n}` : "Creator niche: any (find what's breaking out right now)"}${creator ? `
The creator this is for: ${creator}
Only pick topics this creator could credibly make content about for their audience.` : ""}
Related searches (Google Trends rising first — BREAKOUT means search growth over 5000% this week): ${related.slice(0, 20).join(" | ") || "(none)"}
This week's content:
${lines.join("\n")}

Return {"candidates":[{"term":"...","reason":"one short sentence: what's happening and which sources show it"}]} with up to ${max} items, most promising first.`,
      );
      const list = (res.candidates ?? [])
        .filter((c) => typeof c?.term === "string" && c.term.trim().length > 1 && c.term.length <= 70)
        .map((c) => ({ term: c.term.toLowerCase().replace(/["#]/g, "").replace(/\s+/g, " ").trim(), reason: typeof c.reason === "string" ? c.reason : undefined }));
      const unique = list.filter((c, i) => list.findIndex((y) => y.term === c.term) === i);
      if (unique.length) return unique.slice(0, max);
      ctx.log("AI returned no usable topics; using statistical extraction", "warn");
    } catch (e) {
      ctx.log(`AI topic extraction failed (${e instanceof Error ? e.message : e}); using statistical extraction`, "warn");
    }
  }
  return heuristicCandidates(n, related, corpora, max);
}
