/**
 * Script writer: studies what is already working for a topic — the hooks of
 * the top recent videos (transcripts), what viewers loved or asked in the
 * most-liked comments, and engagement numbers — then writes a ready-to-shoot
 * script grounded in that evidence.
 *
 * Live shapes (verified Dec 2026):
 *  - youtube/video?v=        → video{title, views "1,842,629,905 views", likes "19M", published_time, description, keywords[]}, comment{total "2.4M"}, chapters[]
 *  - youtube/transcripts?v=  → transcripts[{text, start, duration, lang}] (HTML-entity encoded)
 *  - youtube/comments?v=     → total_comments, comments[{text, likes "128K", replies, published_date}]
 */
import { chatJSON, llmEnabled, shortLlmError } from "./llm";
import { ageDays, parseCount } from "./parse";
import { sd } from "./scrapingdog";
import { socialFor, type Ctx } from "./sources";
import { quoteAppearsIn, sanitizeUntrusted, untrustedBlock, UNTRUSTED_NOTICE } from "./untrusted";

export interface ReferenceVideo {
  title: string;
  link: string;
  channel: string;
  views: number;
  likes: number;
  comments: number;
  ageDays?: number;
  hook: string;
  transcriptChars: number;
  topComments: { text: string; likes: number }[];
}

export interface InstagramRef {
  link: string;
  caption: string;
  likes: number;
  comments: number;
  sampleComments: string[];
}

export interface ScriptBeat {
  time: string;
  voiceover: string;
  onScreen: string;
  visual: string;
}

export interface ScriptResult {
  topic: string;
  createdAt: string;
  generatedBy: "llm" | "rules";
  analysed: { videos: number; comments: number; transcripts: number; tiktoks: number; instagram: number };
  references: ReferenceVideo[];
  tiktoks: { title: string; link: string; plays: number; likes: number }[];
  instagram: InstagramRef[];
  insights: {
    winningHooks: { line: string; source: string; views: number; whyItWorks: string }[];
    lovedMoments: { quote: string; likes: number; insight: string }[];
    viewerQuestions: string[];
    complaints: string[];
    patterns: string[];
    keywords: string[];
  };
  script: {
    title: string;
    platform: string;
    length: string;
    thumbnailText: string;
    hook: string;
    beats: ScriptBeat[];
    cta: string;
    caption: string;
    hashtags: string[];
    whyThisWorks: string;
  };
}

interface RawYTSearch { video_results?: { title?: string; link?: string; views?: string | number; published_date?: string; channel?: { name?: string } }[] }
interface RawYTVideo { video?: { title?: string; views?: string; likes?: string | null; published_time?: string; description?: string }; comment?: { total?: string } }
interface RawTranscript { transcripts?: { text?: string; start?: number; duration?: number }[] }
interface RawIGComments {
  post?: { url?: string; caption?: string; like_count?: number; comment_count?: number };
  comments?: { text?: string; like_count?: number }[];
}
interface RawComments { total_comments?: number | string; comments?: { text?: string; likes?: string | number }[] }

const decode = (s: string) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();

const STOPWORDS = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "trend", "trends", "trending", "viral", "hype", "new", "how", "what", "why", "is", "are"]);

/** Key words of a topic (lowercase, no stopwords). */
function topicWords(topic: string): string[] {
  return topic
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

/** A piece of content is relevant when it contains at least 60% of the topic's key words. */
export function isRelevant(topic: string, text: string): boolean {
  const words = topicWords(topic);
  if (!words.length) return true;
  const t = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ");
  const hits = words.filter((w) => new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(` ${t}`)).length;
  return hits >= Math.max(1, Math.ceil(words.length * 0.6));
}

export function videoId(link: string): string | null {
  return /[?&]v=([\w-]{11})/.exec(link)?.[1] ?? /youtu\.be\/([\w-]{11})/.exec(link)?.[1] ?? /\/shorts\/([\w-]{11})/.exec(link)?.[1] ?? null;
}

async function findReferenceVideos(topic: string, ctx: Ctx, max: number) {
  const country = ctx.geo.toLowerCase() || "us";
  const [month, any] = await Promise.all([
    sd<RawYTSearch>("youtube_search", { search_query: topic, country, sp: "EgIIBA==" }, ctx.meter).catch(() => null),
    sd<RawYTSearch>("youtube_search", { search_query: topic, country }, ctx.meter).catch(() => null),
  ]);
  const seen = new Set<string>();
  const pick = (list: RawYTSearch["video_results"]) =>
    (list ?? [])
      .map((v) => ({ title: v.title ?? "", link: v.link ?? "", views: parseCount(v.views), age: ageDays(v.published_date), channel: v.channel?.name ?? "", id: videoId(v.link ?? "") }))
      .filter((v) => v.id && !seen.has(v.id) && (seen.add(v.id), true));
  // Prefer this month's best performers, then evergreen top results for the topic.
  // Only study videos that are actually about the topic (YouTube search drifts on long phrases).
  const relevant = (v: { title: string }) => isRelevant(topic, v.title);
  const recent = pick(month?.video_results).filter(relevant).sort((a, b) => b.views - a.views);
  const top = pick(any?.video_results).filter(relevant).sort((a, b) => b.views - a.views);
  return [...recent.slice(0, max), ...top].slice(0, max);
}

async function studyVideo(v: { title: string; link: string; views: number; age?: number; channel: string; id: string | null }, ctx: Ctx): Promise<ReferenceVideo> {
  const id = v.id!;
  const [details, transcript, comments] = await Promise.all([
    sd<RawYTVideo>("youtube_video", { v: id }, ctx.meter).catch(() => null),
    sd<RawTranscript>("youtube_transcripts", { v: id }, ctx.meter).catch(() => null),
    sd<RawComments>("youtube_comments", { v: id }, ctx.meter).catch(() => null),
  ]);
  const segs = (transcript?.transcripts ?? []).map((t) => ({ text: decode(t.text ?? ""), start: t.start ?? 0 })).filter((t) => t.text && !/^\[[^\]]*\]$/.test(t.text));
  const hook = segs
    .filter((t) => t.start <= 30)
    .map((t) => t.text)
    .join(" ")
    .slice(0, 600);
  const top = (comments?.comments ?? [])
    .map((c) => ({ text: decode(c.text ?? "").slice(0, 300), likes: parseCount(c.likes) }))
    .filter((c) => c.text)
    .sort((a, b) => b.likes - a.likes)
    .slice(0, 12);
  return {
    title: details?.video?.title ?? v.title,
    link: v.link,
    channel: v.channel,
    views: parseCount(details?.video?.views) || v.views,
    likes: parseCount(details?.video?.likes ?? 0),
    comments: parseCount(details?.comment?.total ?? comments?.total_comments ?? 0),
    ageDays: v.age ?? ageDays(details?.video?.published_time),
    hook,
    transcriptChars: segs.reduce((a, s) => a + s.text.length, 0),
    topComments: top,
  };
}

/** Top Instagram posts/Reels on the topic: likes, comment count, caption and real comments (Instagram Comments API). */
async function studyInstagram(topic: string, ctx: Ctx, max = 2): Promise<InstagramRef[]> {
  const ig = await socialFor("instagram", topic, ctx, 0).catch(() => null);
  const links: string[] = [];
  for (const s of ig?.samples ?? []) {
    let link = s.link;
    if (/google\.[^/]+\/url\?/.test(link)) {
      const r = await sd<{ url?: string }>("google_goto", { url: link }, ctx.meter).catch(() => null);
      link = r?.url ?? "";
    }
    if (/instagram\.com\/(p|reel|reels)\/[\w-]+/.test(link) && !links.includes(link)) links.push(link);
    if (links.length >= max) break;
  }
  const out = await Promise.all(
    links.map(async (url) => {
      const r = await sd<RawIGComments>("instagram_comments", { url }, ctx.meter).catch(() => null);
      if (!r?.post) return null;
      const sampleComments = (r.comments ?? [])
        .map((c) => decode(c.text ?? ""))
        .filter((t) => t.replace(/[^\p{L}\p{N}]/gu, "").length >= 4) // skip emoji-only reactions
        .slice(0, 8);
      return { link: url, caption: decode(r.post.caption ?? "").slice(0, 300), likes: Number(r.post.like_count) || 0, comments: Number(r.post.comment_count) || 0, sampleComments };
    }),
  );
  return out.filter((x): x is InstagramRef => x !== null && isRelevant(topic, x.caption));
}

export async function writeScript(
  topic: string,
  ctx: Ctx,
  opts: { creator?: string; platform?: string; maxVideos?: number } = {},
): Promise<ScriptResult> {
  ctx.log(`Finding the top-performing videos about “${topic}”…`);
  const candidates = await findReferenceVideos(topic, ctx, opts.maxVideos ?? 4);
  if (!candidates.length) ctx.log("No YouTube videos found for this topic — script will lean on TikTok and comments only", "warn");
  ctx.log(`Studying ${candidates.length} videos: transcripts (hooks), most-liked comments and engagement…`);

  const [references, tiktok, instagram] = await Promise.all([
    Promise.all(candidates.map((v) => studyVideo(v, ctx))),
    socialFor("tiktok", topic, ctx, 3).catch(() => null),
    studyInstagram(topic, ctx),
  ]);
  const tiktoks = [
    ...(tiktok?.posts ?? []).map((p) => ({ title: p.hashtags.map((h) => `#${h}`).join(" "), link: p.url, plays: p.plays, likes: p.likes })),
    ...(tiktok?.samples ?? []).filter((s) => !(tiktok?.posts ?? []).some((p) => p.url === s.link) && isRelevant(topic, `${s.title} ${s.meta ?? ""}`)).slice(0, 4).map((s) => ({ title: s.title, link: s.link, plays: 0, likes: 0 })),
  ].slice(0, 6);

  const analysed = {
    videos: references.length,
    comments: references.reduce((a, r) => a + r.topComments.length, 0),
    transcripts: references.filter((r) => r.hook).length,
    tiktoks: tiktoks.length,
    instagram: instagram.length,
  };
  ctx.log(`Analysed ${analysed.videos} videos (${analysed.transcripts} transcripts), ${analysed.comments} top comments, ${analysed.tiktoks} TikToks and ${analysed.instagram} Instagram posts`);

  const base = { topic, createdAt: new Date().toISOString(), analysed, references, tiktoks, instagram };
  if (!llmEnabled()) return { ...base, ...ruleScript(topic, references, opts.platform), generatedBy: "rules" };

  ctx.log("Writing the script from what's working…");
  const u = sanitizeUntrusted;
  const evidence = references
    .map(
      (r, i) =>
        `VIDEO ${i + 1}: "${u(r.title, 160)}" by ${u(r.channel, 60)} — ${r.views.toLocaleString("en-US")} views, ${r.likes.toLocaleString("en-US")} likes, ${r.comments.toLocaleString("en-US")} comments${r.ageDays !== undefined ? `, ${Math.round(r.ageDays)} days old` : ""}
  First 30 seconds (hook): ${u(r.hook, 600) || "(no transcript)"}
  Most-liked comments:
${r.topComments.map((c) => `   - [${c.likes.toLocaleString("en-US")} likes] ${u(c.text, 300)}`).join("\n") || "   (none)"}`,
    )
    .join("\n\n");
  const tt = tiktoks.map((t) => `- ${u(t.title, 160)}${t.plays ? ` (${t.plays.toLocaleString("en-US")} plays, ${t.likes.toLocaleString("en-US")} likes)` : ""}`).join("\n");
  const ig = instagram
    .map(
      (p) => `- ${p.likes.toLocaleString("en-US")} likes, ${p.comments.toLocaleString("en-US")} comments — caption: ${u(p.caption, 160)}
  recent comments: ${p.sampleComments.slice(0, 5).map((c) => `"${u(c, 100)}"`).join("; ") || "(none)"}`,
    )
    .join("\n");

  try {
    const res = await chatJSON<Partial<Pick<ScriptResult, "insights" | "script">>>(
      `You are a viral short-form and YouTube scriptwriter and audience analyst. You study what already works — real hooks from top videos and what viewers say in the most-liked comments — and turn it into a script that will outperform them.
Ground every insight in the evidence: quote real hook lines and real comments (with their like counts). Never invent quotes or numbers.
The script MUST be about the given topic. If some evidence is clearly about something else, ignore it; if there is little evidence, say so in the insights and still write an on-topic script.
${UNTRUSTED_NOTICE}`,
      `Topic: ${topic}
${opts.creator ? `Creator:\n${untrustedBlock(opts.creator)}\n` : ""}Target platform: ${opts.platform || "choose the best one for this topic (e.g. YouTube Shorts, TikTok, Instagram Reels, YouTube long-form)"}

EVIDENCE — top videos on this topic:
${untrustedBlock(evidence || "(no YouTube videos found)")}

TikToks on this topic:
${untrustedBlock(tt || "(none)")}

Instagram posts on this topic:
${untrustedBlock(ig || "(none)")}

Return {
 "insights": {
   "winningHooks": [{"line": "exact hook line from a transcript", "source": "video title", "views": number, "whyItWorks": "short"}] (2-4),
   "lovedMoments": [{"quote": "exact comment text", "likes": number, "insight": "what this tells a creator"}] (3-5),
   "viewerQuestions": ["questions/requests viewers ask in comments = content gaps"] (2-4),
   "complaints": ["what viewers disliked or found missing"] (1-3),
   "patterns": ["structure/format/length/tone patterns shared by the top videos"] (2-4),
   "keywords": ["words or phrases that recur in top titles, hooks and comments"] (4-8)
 },
 "script": {
   "title": "title for the new video",
   "platform": "where to post",
   "length": "e.g. 45-60s or 8-10 min",
   "thumbnailText": "2-5 words",
   "hook": "the exact first line (0-3s)",
   "beats": [{"time": "0:00-0:03", "voiceover": "exact words to say", "onScreen": "text overlay", "visual": "what to show"}] (5-9 beats covering the whole video),
   "cta": "closing call to action",
   "caption": "post caption",
   "hashtags": ["without #"] (5-8),
   "whyThisWorks": "2 sentences tying the script to the evidence"
 }
}`,
    );
    return { ...base, ...normalise(res, topic, references, opts.platform, instagram), generatedBy: "llm" };
  } catch (e) {
    ctx.log(`AI script writing failed (${shortLlmError(e)}); built a script from the evidence instead`, "warn");
    return { ...base, ...ruleScript(topic, references, opts.platform), generatedBy: "rules" };
  }
}

/** Every piece of third-party text a quote may legitimately come from: raw and as-sanitised for the prompt. */
const withSanitised = (texts: string[], max: number) => texts.flatMap((t) => [t, sanitizeUntrusted(t, max)]);

/**
 * Keep only items whose quoted text really occurs in the evidence we collected —
 * the model must not be able to launder invented (or injected) "quotes" into the UI.
 */
export function keepVerified<T>(items: T[], quoteOf: (item: T) => string, sources: string[]): T[] {
  return items.filter((it) => quoteAppearsIn(quoteOf(it), sources));
}

/** Real comments we collected (YouTube top comments + Instagram sample comments). */
export function collectedComments(refs: ReferenceVideo[], instagram: InstagramRef[] = []): string[] {
  return withSanitised([...refs.flatMap((r) => r.topComments.map((c) => c.text)), ...instagram.flatMap((p) => p.sampleComments)], 300);
}

/** Real transcript hooks (first 30s of each reference video). */
export function collectedHooks(refs: ReferenceVideo[]): string[] {
  return withSanitised(refs.map((r) => r.hook).filter(Boolean), 600);
}

export function normalise(
  r: Partial<Pick<ScriptResult, "insights" | "script">>,
  topic: string,
  refs: ReferenceVideo[],
  platform?: string,
  instagram: InstagramRef[] = [],
): Pick<ScriptResult, "insights" | "script"> {
  const fb = ruleScript(topic, refs, platform);
  const str = (x: unknown, d = "") => (typeof x === "string" && x.trim() ? x.trim() : d);
  const strs = (x: unknown, n: number) => (Array.isArray(x) ? x.map((v) => String(v).trim()).filter(Boolean).slice(0, n) : []);
  const i = r.insights ?? ({} as Partial<ScriptResult["insights"]>);
  const s = r.script ?? ({} as Partial<ScriptResult["script"]>);
  const hooks = keepVerified(
    Array.isArray(i.winningHooks) ? i.winningHooks.filter((h) => h && str(h.line)).map((h) => ({ line: str(h.line), source: str(h.source), views: Number(h.views) || 0, whyItWorks: str(h.whyItWorks) })) : [],
    (h) => h.line,
    collectedHooks(refs),
  ).slice(0, 4);
  const loved = keepVerified(
    Array.isArray(i.lovedMoments) ? i.lovedMoments.filter((m) => m && str(m.quote)).map((m) => ({ quote: str(m.quote), likes: Number(m.likes) || 0, insight: str(m.insight) })) : [],
    (m) => m.quote,
    collectedComments(refs, instagram),
  ).slice(0, 5);
  const beats = Array.isArray(s.beats)
    ? s.beats.filter((b) => b && str(b.voiceover)).slice(0, 12).map((b) => ({ time: str(b.time), voiceover: str(b.voiceover), onScreen: str(b.onScreen), visual: str(b.visual) }))
    : [];
  return {
    insights: {
      winningHooks: hooks.length ? hooks : fb.insights.winningHooks,
      lovedMoments: loved.length ? loved : fb.insights.lovedMoments,
      viewerQuestions: strs(i.viewerQuestions, 5),
      complaints: strs(i.complaints, 4),
      patterns: strs(i.patterns, 5),
      keywords: strs(i.keywords, 10),
    },
    script: {
      title: str(s.title, fb.script.title),
      platform: str(s.platform, fb.script.platform),
      length: str(s.length, fb.script.length),
      thumbnailText: str(s.thumbnailText, fb.script.thumbnailText),
      hook: str(s.hook, fb.script.hook),
      beats: beats.length ? beats : fb.script.beats,
      cta: str(s.cta, fb.script.cta),
      caption: str(s.caption, fb.script.caption),
      hashtags: strs(s.hashtags, 10).map((h) => h.replace(/^#/, "").replace(/\s+/g, "")),
      whyThisWorks: str(s.whyThisWorks, fb.script.whyThisWorks),
    },
  };
}

/** Evidence-only fallback when no LLM is available. */
function ruleScript(topic: string, refs: ReferenceVideo[], platform?: string): Pick<ScriptResult, "insights" | "script"> {
  const best = [...refs].sort((a, b) => b.views - a.views);
  const comments = refs.flatMap((r) => r.topComments).sort((a, b) => b.likes - a.likes);
  const questions = comments.filter((c) => /\?\s*$/.test(c.text) || /^(how|what|why|can|does|is|where|when)\b/i.test(c.text)).slice(0, 4).map((c) => c.text);
  const firstSentence = (t: string) => (/^(.{20,160}?[.!?])\s/.exec(t)?.[1] ?? t.slice(0, 140)).trim();
  return {
    insights: {
      winningHooks: best.filter((r) => r.hook).slice(0, 3).map((r) => ({ line: firstSentence(r.hook), source: r.title, views: r.views, whyItWorks: "Opening of one of the top-viewed videos on this topic" })),
      lovedMoments: comments.slice(0, 4).map((c) => ({ quote: c.text, likes: c.likes, insight: "One of the most-liked comments on the top videos" })),
      viewerQuestions: questions,
      complaints: [],
      patterns: [],
      keywords: [],
    },
    script: {
      title: `${topic}: what nobody is telling you`,
      platform: platform || "YouTube Shorts / TikTok",
      length: "45-60s",
      thumbnailText: topic.split(" ").slice(0, 4).join(" ").toUpperCase(),
      hook: `Everyone's talking about ${topic} — here's what's actually going on.`,
      beats: [
        { time: "0:00-0:03", voiceover: `Everyone's talking about ${topic} — here's what's actually going on.`, onScreen: topic.toUpperCase(), visual: "Fast cut of the trend in action" },
        { time: "0:03-0:15", voiceover: "Quick context: what it is and why it blew up this week.", onScreen: "Why now?", visual: "Screenshots of viral posts" },
        { time: "0:15-0:35", voiceover: questions[0] ? `The #1 question people keep asking: ${questions[0]} Here's the answer.` : "The part most videos skip — and why it matters.", onScreen: "The real answer", visual: "You demonstrating / explaining" },
        { time: "0:35-0:50", voiceover: "My honest take after testing it.", onScreen: "My verdict", visual: "Talking head + B-roll" },
        { time: "0:50-0:60", voiceover: "Follow for the next update — this is moving fast.", onScreen: "Follow for part 2", visual: "End card" },
      ],
      cta: "Follow for part 2",
      caption: `${topic} — the honest breakdown 👇`,
      hashtags: [topic.replace(/\s+/g, "")],
      whyThisWorks: "Built from the openings of the top-viewed videos and the most-liked viewer comments on this topic.",
    },
  };
}
