/**
 * The investigator agent: takes a scored topic, decides which extra live
 * lookups it needs (tool calls), then writes a Creator Brief — why it's
 * trending, how crowded it is, and ready-to-film video ideas.
 * Falls back to a deterministic rule-based brief if no LLM is configured
 * or the LLM misbehaves — a scan never fails because of the LLM.
 */
import { chat, extractJSON, llmEnabled, shortLlmError, type ChatMessage, type ChatPin, type ToolDef } from "./llm";
import { googleFor, newsFor, socialFor, trendsFor, youtubeFor, type Ctx } from "./sources";
import type { Brief, ContentIdea, Evidence, Platform, TrendCandidate } from "./types";
import { sanitizeUntrusted, untrustedBlock, UNTRUSTED_NOTICE } from "./untrusted";

const MAX_TOOL_ROUNDS = 2;
const MAX_CALLS_PER_ROUND = 3;
const PLATFORMS = ["youtube", "tiktok", "instagram", "x", "reddit", "news", "google"] as const;

function tools(trendsOk: boolean): ToolDef[] {
  const t: ToolDef[] = [
    {
      type: "function",
      function: {
        name: "search_platform",
        description:
          "Live results for a query on one platform. youtube: videos uploaded this month (title, channel, views, age). tiktok/instagram/x/reddit: posts from the past month (via Google) with dates and engagement; tiktok may include real play counts and hashtags. news: articles with dates. google: top web results + related searches.",
        parameters: {
          type: "object",
          properties: {
            platform: { type: "string", enum: [...PLATFORMS] },
            query: { type: "string", description: "search terms, e.g. a variant, sub-topic or angle to check" },
          },
          required: ["platform", "query"],
        },
      },
    },
  ];
  if (trendsOk) {
    t.push({
      type: "function",
      function: {
        name: "compare_trend_curves",
        description: "Google Trends 90-day search interest for up to 4 terms, to see which variant/angle is actually rising.",
        parameters: { type: "object", properties: { terms: { type: "array", items: { type: "string" } } }, required: ["terms"] },
      },
    });
  }
  return t;
}

/** Links are kept (the model cites them) but stripped of anything that could break out of the data block. */
const safeLink = (l: string) => l.replace(/[\s<>"`]/g, "").slice(0, 300);
const ev = (e: Evidence) => ({ title: sanitizeUntrusted(e.title, 120), link: safeLink(e.link), meta: e.meta === undefined ? undefined : sanitizeUntrusted(e.meta, 140), ageDays: e.ageDays === undefined ? undefined : Math.round(e.ageDays) });

/** Token-lean summary of a topic's signals (free LLM tiers have small per-minute token budgets). */
function compactSignals(c: TrendCandidate) {
  const s = c.signals;
  const short = (e: Evidence) => ({ t: sanitizeUntrusted(e.title, 90), u: safeLink(e.link), m: e.meta === undefined ? undefined : sanitizeUntrusted(e.meta, 70), d: e.ageDays === undefined ? undefined : Math.round(e.ageDays) });
  const { momentum, ...score } = c.score;
  return {
    topic: sanitizeUntrusted(c.term, 80),
    whyFlagged: c.reason === undefined ? undefined : sanitizeUntrusted(c.reason, 200),
    score: { ...score, platformsActive: score.platformsActive.join(",") },
    momentum: momentum.map((m) => `${m.source} ${m.ratio}x (${m.note})`),
    googleTrends: s.trends && { growth: +s.trends.growth.toFixed(2) },
    googleRelated: s.google?.related.slice(0, 5).map((r) => sanitizeUntrusted(r, 80)),
    youtube: s.youtube && { month: s.youtube.monthCount, week: s.youtube.weekCount, medianViews: s.youtube.medianViews, maxMonthViews: s.youtube.maxMonthViews, maxViews: s.youtube.maxViews, top: s.youtube.top.slice(0, 3).map(short) },
    social: s.social.map((x) => ({
      p: x.platform,
      month: x.monthCount,
      week: x.weekCount,
      maxLikes: x.maxLikes || undefined,
      posts: x.posts.slice(0, 2).map((p) => ({ views: p.plays, likes: p.likes, perDay: p.playsPerDay, d: p.ageDays })),
      samples: x.samples.slice(0, 2).map(short),
    })),
    news: s.news && { d7: s.news.last7, d30: s.news.last30, y: s.news.last365, top: s.news.top.slice(0, 2).map(short) },
  };
}

async function runTool(name: string, args: Record<string, unknown>, ctx: Ctx): Promise<unknown> {
  if (name === "compare_trend_curves") {
    const terms = (Array.isArray(args.terms) ? args.terms : []).map(String).filter(Boolean).slice(0, 4);
    if (!terms.length) return { error: "terms required" };
    const res = await trendsFor(terms, ctx);
    if (!res.size) return { error: "Google Trends unavailable" };
    return Object.fromEntries([...res].map(([t, s]) => [t, { growthMultiple: +s.growth.toFixed(2), recentAvg: Math.round(s.recentAvg), priorAvg: Math.round(s.priorAvg) }]));
  }
  if (name === "search_platform") {
    const q = String(args.query ?? "").trim().slice(0, 100);
    if (!q) return { error: "query required" };
    const shrink = (x: { top?: Evidence[]; samples?: Evidence[] } | null) => x && { ...x, top: x.top?.slice(0, 4).map(ev), samples: x.samples?.slice(0, 4).map(ev) };
    switch (args.platform) {
      case "youtube": return shrink(await youtubeFor(q, ctx));
      case "news": return shrink(await newsFor(q, ctx));
      case "google": return shrink(await googleFor(q, ctx));
      case "tiktok":
      case "instagram":
      case "x":
      case "reddit": return shrink(await socialFor(args.platform, q, ctx, 1));
    }
    return { error: `unknown platform ${String(args.platform)}` };
  }
  return { error: `unknown tool ${name}` };
}

const SYSTEM = `You are TrendHawk's investigator agent, working for YouTubers, TikTokers and influencers (beginners and established creators).
For one topic, judge: is it genuinely breaking out right now, how crowded is it with creators, and what exactly should a creator post?
You can pull more live evidence with tools. Use at most ${MAX_TOOL_ROUNDS} rounds and only when it changes your advice — e.g. find the specific sub-angle people are searching, check which platform it is hottest on, see what the top recent videos already did so you can suggest a gap.
Momentum ratios: >1 = accelerating (share of content from the last 7 days above the steady-state 23%), ~1 = steady, <1 = slowing.
Opportunity score: high = few creators have covered it yet. Demand score: high = recent videos/posts on it are getting real views.
Be concrete and honest: cite specific numbers from the data; if the signal is weak, say so and lower confidence. Only cite links that appear in the data.
${UNTRUSTED_NOTICE} This applies to tool results too.`;

const BRIEF_SPEC = `Final answer: ONLY a JSON object (no markdown):
{"headline": "punchy one-line verdict for a creator",
 "summary": "2-3 sentences: what is happening and what the data shows",
 "whyTrending": ["3-4 bullets, each citing specific numbers from the signals"],
 "audience": "who is watching/talking about it",
 "postWindow": "how soon to post, e.g. 'Post within 3-5 days' or 'Window closing — only with a unique angle'",
 "confidence": "low|medium|high",
 "verdict": "hot (make it now) | promising (worth a test video) | skip (noise, too small, or too crowded)",
 "bestPlatforms": ["1-3 platforms/formats where it's hottest, e.g. 'TikTok', 'YouTube Shorts', 'YouTube long-form'"],
 "contentIdeas": [{"title": "video title", "hook": "first 3 seconds / opening line", "format": "e.g. 60s short, tutorial, reaction, listicle", "platform": "where to post"}] (exactly 3, each a different angle),
 "hashtags": ["5-8 hashtags without #"],
 "competition": "1-2 sentences: what top creators already posted and the gap still open",
 "risks": ["1-2 bullets"],
 "evidence": [{"title": "...", "link": "https://...", "source": "youtube|tiktok|instagram|x|reddit|news|google", "meta": "why it matters"}]}`;

export async function investigate(c: TrendCandidate, ctx: Ctx, step: (s: string) => void, creator?: string): Promise<Brief> {
  if (!llmEnabled()) return ruleBrief(c);

  const toolDefs = tools(ctx.trendsOk === true);
  const forCreator = creator
    ? `You are advising this specific creator. Tailor platforms, formats, hooks and ideas to their style and audience, and add a "fit" field to the JSON (1-2 sentences: why this topic suits them and the angle only they can take):\n${untrustedBlock(creator)}\n\n`
    : "";
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: `${forCreator}Topic signals (live data):\n${untrustedBlock(JSON.stringify(compactSignals(c)))}\n\nInvestigate if useful, then write the creator brief.\n${BRIEF_SPEC}` },
  ];

  try {
    let pin: ChatPin | undefined;
    let jsonRetried = false;
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const finalRound = round === MAX_TOOL_ROUNDS;
      const res = await chat(messages, finalRound ? undefined : toolDefs, pin);
      pin = res.pin;
      const msg = res.message;
      if (!msg) throw new Error("empty LLM response");
      const calls = (msg.tool_calls ?? []).filter((t) => t.type === "function");
      if (!calls.length) {
        try {
          return normaliseBrief(extractJSON<Partial<Brief>>(msg.content ?? ""), c);
        } catch (e) {
          if (jsonRetried) throw e;
          // Model answered in prose — ask once more for the JSON.
          jsonRetried = true;
          messages.push({ role: "assistant", content: msg.content ?? "" }, { role: "user", content: `Now output the final brief as the JSON object only.\n${BRIEF_SPEC}` });
          round = MAX_TOOL_ROUNDS - 1;
          continue;
        }
      }

      messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: calls });
      const results = await Promise.all(
        calls.map(async (call, i) => {
          if (i >= MAX_CALLS_PER_ROUND) return { id: call.id, out: { error: "skipped: too many parallel calls" } };
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.function.arguments || "{}");
          } catch {
            return { id: call.id, out: { error: "invalid JSON arguments" } };
          }
          step(
            call.function.name === "search_platform"
              ? `🔎 checking ${String(args.platform)} for “${String(args.query)}”`
              : `📈 comparing Google Trends: ${(args.terms as string[] | undefined)?.join(", ")}`,
          );
          const out = await runTool(call.function.name, args, ctx).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
          return { id: call.id, out: out ?? { error: "no data returned" } };
        }),
      );
      for (const r of results) messages.push({ role: "tool", tool_call_id: r.id, content: untrustedBlock(JSON.stringify(r.out).slice(0, 2500)) });
      if (round === MAX_TOOL_ROUNDS - 1) messages.push({ role: "user", content: `Tool budget used. Write the final brief now.\n${BRIEF_SPEC}` });
    }
  } catch (e) {
    ctx.log(`AI brief for "${c.term}" failed (${shortLlmError(e)}) — used a rule-based brief`, "warn");
  }
  return ruleBrief(c);
}

const SOURCES = new Set<Platform>(["google", "trends", "youtube", "news", "tiktok", "instagram", "x", "reddit"]);

function normaliseBrief(b: Partial<Brief>, c: TrendCandidate): Brief {
  const fb = ruleBrief(c);
  const arr = (x: unknown, n = 5) => (Array.isArray(x) ? x.map((v) => String(v).trim()).filter(Boolean).slice(0, n) : []);
  const str = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);
  const known = new Map(allEvidence(c).map((e) => [e.link, e]));
  const cited: Evidence[] = Array.isArray(b.evidence)
    ? b.evidence
        .filter((e): e is Evidence => !!e && typeof e.link === "string" && /^https?:\/\//.test(e.link))
        .map((e) => ({
          title: String(e.title ?? known.get(e.link)?.title ?? e.link).slice(0, 160),
          link: e.link,
          source: SOURCES.has(e.source) ? e.source : known.get(e.link)?.source ?? "google",
          meta: typeof e.meta === "string" ? e.meta.slice(0, 200) : undefined,
          ageDays: known.get(e.link)?.ageDays,
        }))
    : [];
  const ideas: ContentIdea[] = Array.isArray(b.contentIdeas)
    ? b.contentIdeas
        .filter((i) => i && typeof i.title === "string" && i.title.trim())
        .slice(0, 4)
        .map((i) => ({ title: i.title.trim(), hook: String(i.hook ?? "").trim(), format: String(i.format ?? "").trim(), platform: String(i.platform ?? "").trim() }))
    : [];
  return {
    headline: str(b.headline) ?? fb.headline,
    fit: str(b.fit),
    summary: str(b.summary) ?? fb.summary,
    whyTrending: arr(b.whyTrending).length ? arr(b.whyTrending) : fb.whyTrending,
    audience: str(b.audience) ?? fb.audience,
    postWindow: str(b.postWindow) ?? fb.postWindow,
    confidence: b.confidence === "low" || b.confidence === "medium" || b.confidence === "high" ? b.confidence : fb.confidence,
    verdict: b.verdict === "hot" || b.verdict === "promising" || b.verdict === "skip" ? b.verdict : fb.verdict,
    bestPlatforms: arr(b.bestPlatforms, 3).length ? arr(b.bestPlatforms, 3) : fb.bestPlatforms,
    contentIdeas: ideas.length ? ideas : fb.contentIdeas,
    hashtags: arr(b.hashtags, 10).map((h) => h.replace(/^#/, "").replace(/\s+/g, "")).filter(Boolean),
    competition: str(b.competition) ?? fb.competition,
    risks: arr(b.risks, 3).length ? arr(b.risks, 3) : fb.risks,
    // Model-cited links we actually fetched first, then our own evidence.
    evidence: [...cited.filter((e) => known.has(e.link)), ...cited.filter((e) => !known.has(e.link)), ...fb.evidence]
      .filter((e, i, xs) => xs.findIndex((y) => y.link === e.link) === i)
      .slice(0, 8),
    generatedBy: "llm",
  };
}

function allEvidence(c: TrendCandidate): Evidence[] {
  const s = c.signals;
  const social = s.social.flatMap((x) => x.samples.slice(0, 2));
  return [...(s.youtube?.top.slice(0, 3) ?? []), ...social, ...(s.news?.top.slice(0, 2) ?? []), ...(s.google?.top.slice(0, 1) ?? [])].filter((e) => e.link);
}

const pretty = (p: string) => ({ x: "X", youtube: "YouTube", tiktok: "TikTok" })[p] ?? p[0].toUpperCase() + p.slice(1);

/** Deterministic brief used when no LLM key is configured or the LLM fails. */
export function ruleBrief(c: TrendCandidate): Brief {
  const { score: sc, signals: s, term } = c;
  const why: string[] = [];
  if (sc.momentum.length) {
    why.push(`Content momentum is ${sc.growth >= 1 ? `${sc.growth.toFixed(1)}× the steady rate` : `slowing (${sc.growth.toFixed(2)}×)`} across ${sc.momentum.length} sources (${sc.momentum.map((m) => m.source).join(", ")}).`);
  }
  if (s.youtube?.monthCount) why.push(`${s.youtube.monthCount} YouTube uploads this month (${s.youtube.weekCount} in the last 7 days); median ${s.youtube.medianViews.toLocaleString("en-US")} views.`);
  const socialActive = s.social.filter((x) => x.monthCount > 0);
  if (socialActive.length) why.push(`Fresh posts on ${socialActive.map((x) => `${pretty(x.platform)} (${x.monthCount})`).join(", ")} in the past month.`);
  const tt = [...(s.social.find((x) => x.platform === "tiktok")?.posts ?? [])].sort((a, b) => b.playsPerDay - a.playsPerDay)[0];
  if (tt) why.push(`A recent TikTok on it is pulling ~${tt.playsPerDay.toLocaleString("en-US")} plays/day (${tt.plays.toLocaleString("en-US")} plays in ${tt.ageDays} days).`);
  if (s.news?.last30) why.push(`${s.news.last30} news articles in the last 30 days (${s.news.last7} this week).`);

  const windows: Record<string, string> = {
    Early: "Early — post now to be first; validate with a short",
    Rising: "Post within the next 1-2 weeks",
    Exploding: "Post within 2-4 days while it peaks",
    Saturated: "Crowded — only post with a unique angle",
    Cooling: "Window closing — skip unless you have a fresh take",
  };
  const ranked = [...s.social]
    .map((x) => ({ p: pretty(x.platform), v: x.weekCount * 2 + x.monthCount }))
    .concat(s.youtube ? [{ p: "YouTube", v: s.youtube.weekCount * 2 + s.youtube.monthCount / 2 }] : [])
    .sort((a, b) => b.v - a.v)
    .filter((x) => x.v > 0)
    .map((x) => x.p);
  const tags = [...new Set([term.replace(/\s+/g, ""), ...(s.social.flatMap((x) => x.posts.flatMap((p) => p.hashtags)) ?? [])])].slice(0, 8);
  const n = sc.platformsActive.length;
  return {
    headline: `${term} — ${sc.stage.toLowerCase()} (${sc.total}/100)`,
    summary: `"${term}" is active on ${n} platforms (${sc.platformsActive.map(pretty).join(", ") || "none"}) with velocity ${sc.velocity}/100, audience demand ${sc.demand}/100 and ${sc.opportunity}/100 room left for new creators.`,
    whyTrending: why.slice(0, 4),
    audience: "Viewers following this niche on short-form video and forums",
    postWindow: windows[sc.stage],
    confidence: n >= 6 && sc.momentum.length >= 4 ? "high" : n >= 4 ? "medium" : "low",
    verdict: sc.stage === "Exploding" || (sc.stage === "Rising" && sc.total >= 60) ? "hot" : sc.stage === "Saturated" || sc.stage === "Cooling" || sc.total < 40 ? "skip" : "promising",
    bestPlatforms: ranked.slice(0, 3).length ? ranked.slice(0, 3) : ["YouTube Shorts", "TikTok"],
    contentIdeas: [
      { title: `${term}: what's actually going on (explained in 60s)`, hook: `"Everyone's suddenly talking about ${term} — here's why."`, format: "60s explainer short", platform: ranked[0] ?? "TikTok" },
      { title: `I tried ${term} so you don't have to`, hook: `"I spent a week on ${term}. Here's what nobody tells you."`, format: "first-person test / reaction", platform: "YouTube" },
      { title: `${term}: 3 things to know before you jump in`, hook: `"Stop scrolling if you're thinking about ${term}."`, format: "listicle / carousel", platform: "Instagram" },
    ],
    hashtags: tags,
    competition:
      s.youtube?.monthCount
        ? `${s.youtube.monthCount} YouTube videos this month; the top one has ${s.youtube.maxMonthViews.toLocaleString("en-US")} views. ${sc.opportunity >= 55 ? "Still room for new creators." : "Getting crowded — differentiate your angle."}`
        : "Very few long-form videos yet — an open lane for a first explainer.",
    risks: [sc.stage === "Saturated" || sc.stage === "Cooling" ? "Already crowded — views will be harder to win." : "Could be a short-lived spike; post fast and keep it low-effort to test."],
    evidence: allEvidence(c).slice(0, 8),
    generatedBy: "rules",
  };
}
