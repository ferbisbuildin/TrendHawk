/**
 * Creator profiles: fetch a creator's public profile + recent posts with
 * Scrapingdog's profile APIs, then work out their niche and content style so
 * trend suggestions can be personalised.
 *
 * Live shapes (verified Dec 2026):
 *  - instagram/profile?username=  → bio, followers_count, category_name,
 *        owner_to_timeline_media.media[{type, url, caption, hashtags[], timestamp}]
 *  - youtube/channel?channel_id=@handle|UC…  → about{description, subscribers_extracted},
 *        channel{title, keywords, tags}, highlighted_video, shorts_sections[].videos[{title, views}]
 *  - tiktok/profile?username=  → bio, followers, likes, video_count (no post list →
 *        recent videos found via Google site: search + TikTok Post API)
 *  - x/profile?profileId=  → profile{name, description, stats{followers, tweets}} (no tweets →
 *        recent posts via Google site: search)
 */
import { chatJSON, llmEnabled, shortLlmError } from "./llm";
import { ageDays, parseCount } from "./parse";
import { sd } from "./scrapingdog";
import type { Ctx } from "./sources";
import { sanitizeUntrusted, untrustedBlock, UNTRUSTED_NOTICE } from "./untrusted";

export type CreatorPlatform = "instagram" | "tiktok" | "youtube" | "x";

export interface CreatorPost {
  title: string;
  url: string;
  ageDays?: number;
  views?: number;
  likes?: number;
  format?: string;
  hashtags: string[];
}

export interface CreatorProfile {
  platform: CreatorPlatform;
  handle: string;
  name: string;
  bio: string;
  url: string;
  avatar?: string;
  followers: number;
  category?: string;
  keywords: string[];
  posts: CreatorPost[];
  postsPerWeek?: number;
  /** derived by the LLM (or heuristics) */
  niche: string;
  subNiches: string[];
  style: string;
  audience: string;
}

/** Accepts a profile URL or "@handle" (+ explicit platform) and figures out platform + handle. */
export function parseProfileInput(input: string, platformHint?: string): { platform: CreatorPlatform; handle: string } | null {
  const s = input.trim();
  const url = /^https?:\/\//i.test(s) ? s : /^(www\.)?(instagram|tiktok|youtube|x|twitter)\.com\//i.test(s) ? `https://${s}` : "";
  if (url) {
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/^(www|m)\./, "");
      const parts = u.pathname.split("/").filter(Boolean);
      if (host === "instagram.com" && parts[0]) return { platform: "instagram", handle: parts[0].replace(/^@/, "") };
      if (host === "tiktok.com" && parts[0]?.startsWith("@")) return { platform: "tiktok", handle: parts[0].slice(1) };
      if ((host === "x.com" || host === "twitter.com") && parts[0]) return { platform: "x", handle: parts[0].replace(/^@/, "") };
      if (host === "youtube.com" && parts[0]) {
        if (parts[0].startsWith("@")) return { platform: "youtube", handle: parts[0] };
        if (parts[0] === "channel" && parts[1]) return { platform: "youtube", handle: parts[1] };
        if ((parts[0] === "c" || parts[0] === "user") && parts[1]) return { platform: "youtube", handle: `@${parts[1]}` };
      }
    } catch {
      return null;
    }
    return null;
  }
  const handle = s.replace(/^@/, "").trim();
  if (!/^[A-Za-z0-9._-]{2,60}$/.test(handle) && !/^UC[\w-]{20,}$/.test(handle)) return null;
  const p = (platformHint ?? "").toLowerCase();
  const platform: CreatorPlatform | null =
    p === "instagram" || p === "tiktok" || p === "youtube" || p === "x" ? p : p === "twitter" ? "x" : null;
  if (!platform) return null;
  return { platform, handle: platform === "youtube" && !handle.startsWith("UC") ? `@${handle}` : handle };
}

const hashtagsIn = (t: string) => [...t.matchAll(/#([\p{L}\p{N}_]{2,40})/gu)].map((m) => m[1].toLowerCase());

/* ---------- raw shapes ---------- */
interface RawIG {
  username?: string;
  full_name?: string;
  bio?: string;
  followers_count?: number;
  profile_pic_url_hd?: string;
  profile_pic_url?: string;
  category_name?: string | null;
  is_private?: boolean;
  owner_to_timeline_media?: { media?: { type?: string; url?: string; caption?: string | null; hashtags?: string[]; timestamp?: number; likes?: number | null; video_view_count?: number | null }[] };
}
interface RawYTChannel {
  about?: { description?: string; subscribers_extracted?: number; subscribers?: string };
  channel?: { title?: string; id?: string; handle?: string; keywords?: string; tags?: string[]; avatar?: string };
  highlighted_video?: { title?: string; link?: string; views?: string | number; published_time?: string };
  shorts_sections?: { videos?: { title?: string; link?: string; views?: number | string }[] }[];
}
interface RawTT { username?: string; nickname?: string; bio?: string; followers?: number; likes?: number; video_count?: number; avatar_medium?: string; private_account?: boolean }
interface RawX { profile?: { name?: string; username?: string; description?: string; profile_image?: string; stats?: { followers?: number; tweets?: number } } }
interface RawOrganic { title?: string; link?: string; snippet?: string; date?: string }
interface RawTikTokPost { description?: string; created_at_unix?: number | string; created_at?: string; stats?: { plays?: number; likes?: number }; hashtags?: { title?: string }[] }

async function recentViaGoogle(site: string, handle: string, ctx: Ctx) {
  try {
    const raw = await sd<{ organic_results?: RawOrganic[] }>("google", { query: `site:${site}/${handle}`, country: ctx.geo.toLowerCase() || "us" }, ctx.meter);
    return (raw.organic_results ?? []).filter((r) => (r.link ?? "").toLowerCase().includes(`/${handle.toLowerCase()}`));
  } catch (e) {
    ctx.log(`Recent ${site} posts lookup failed: ${e instanceof Error ? e.message : e}`, "warn");
    return [];
  }
}

export async function fetchProfile(platform: CreatorPlatform, handle: string, ctx: Ctx): Promise<Omit<CreatorProfile, "niche" | "subNiches" | "style" | "audience">> {
  if (platform === "instagram") {
    const r = await sd<RawIG>("instagram_profile", { username: handle }, ctx.meter);
    if (!r.username) throw new Error(`Instagram profile @${handle} not found`);
    const posts: CreatorPost[] = (r.owner_to_timeline_media?.media ?? []).map((m) => ({
      title: (m.caption ?? "").slice(0, 300),
      url: m.url ?? "",
      ageDays: m.timestamp ? (Date.now() / 1000 - m.timestamp) / 86400 : undefined,
      likes: m.likes ?? undefined,
      views: m.video_view_count ?? undefined,
      format: m.type === "Video" ? "Reel" : m.type,
      hashtags: [...new Set([...(m.hashtags ?? []).map((h) => h.toLowerCase()), ...hashtagsIn(m.caption ?? "")])],
    }));
    return {
      platform, handle: r.username, name: r.full_name || r.username, bio: r.bio ?? "", url: `https://www.instagram.com/${r.username}/`,
      avatar: r.profile_pic_url_hd || r.profile_pic_url, followers: r.followers_count ?? 0, category: r.category_name ?? undefined,
      keywords: [], posts, postsPerWeek: cadence(posts),
    };
  }

  if (platform === "youtube") {
    const r = await sd<RawYTChannel>("youtube_channel", { channel_id: handle }, ctx.meter);
    if (!r.channel?.title) throw new Error(`YouTube channel ${handle} not found`);
    const shorts = (r.shorts_sections ?? []).flatMap((s) => s.videos ?? []);
    const posts: CreatorPost[] = [
      ...(r.highlighted_video?.title
        ? [{ title: r.highlighted_video.title, url: r.highlighted_video.link ?? "", views: parseCount(r.highlighted_video.views), ageDays: ageDays(r.highlighted_video.published_time), format: "Video", hashtags: [] }]
        : []),
      ...shorts.slice(0, 12).map((v) => ({
        title: (v.title ?? "").replace(/,\s*[\d.,]+\s*[KMB]?\s*(million|thousand)?\s*views.*$/i, ""),
        url: (v.link ?? "").replace("shorts-shelf-item-", ""),
        views: parseCount(v.views),
        format: "Short",
        hashtags: hashtagsIn(v.title ?? ""),
      })),
    ];
    const keywords = [...(r.channel.tags ?? []), ...(r.channel.keywords ?? "").split(/\s+(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((k) => k.replace(/"/g, ""))].filter(Boolean).slice(0, 15);
    return {
      platform, handle: r.channel.handle?.split("/").pop() ?? handle, name: r.channel.title, bio: r.about?.description ?? "",
      url: r.channel.handle ?? `https://www.youtube.com/${handle}`, avatar: r.channel.avatar,
      followers: r.about?.subscribers_extracted ?? parseCount(r.about?.subscribers), keywords, posts,
    };
  }

  if (platform === "tiktok") {
    const r = await sd<RawTT>("tiktok_profile", { username: handle }, ctx.meter);
    if (!r.username) throw new Error(`TikTok profile @${handle} not found`);
    const found = await recentViaGoogle("tiktok.com", `@${r.username}`, ctx);
    const videoLinks = found.map((x) => x.link ?? "").filter((l) => /\/video\/\d+/.test(l)).slice(0, 6);
    const posts: CreatorPost[] = [];
    await Promise.all(
      videoLinks.map(async (link) => {
        const id = /\/video\/(\d+)/.exec(link)?.[1];
        if (!id) return;
        try {
          const p = await sd<RawTikTokPost>("tiktok_post", { username: r.username!, post_id: id }, ctx.meter);
          const secs = Number(p.created_at_unix) || Date.parse(p.created_at ?? "") / 1000;
          posts.push({
            title: (p.description ?? "").slice(0, 300), url: link, views: p.stats?.plays, likes: p.stats?.likes,
            ageDays: secs ? (Date.now() / 1000 - secs) / 86400 : undefined, format: "TikTok",
            hashtags: (p.hashtags ?? []).map((h) => (h.title ?? "").toLowerCase()).filter(Boolean),
          });
        } catch {
          /* one missing post is fine */
        }
      }),
    );
    if (!posts.length) {
      for (const x of found.slice(0, 8)) posts.push({ title: `${x.title ?? ""} ${x.snippet ?? ""}`.slice(0, 300), url: x.link ?? "", ageDays: ageDays(x.date, x.snippet), format: "TikTok", hashtags: hashtagsIn(x.snippet ?? "") });
    }
    return {
      platform, handle: r.username, name: r.nickname || r.username, bio: r.bio ?? "", url: `https://www.tiktok.com/@${r.username}`,
      avatar: r.avatar_medium, followers: r.followers ?? 0, keywords: [], posts, postsPerWeek: cadence(posts),
    };
  }

  // x
  const r = await sd<RawX>("x_profile", { profileId: handle }, ctx.meter);
  const p = r.profile;
  if (!p?.username) throw new Error(`X profile @${handle} not found`);
  const h = p.username.replace(/^@/, "");
  const found = await recentViaGoogle("x.com", h, ctx);
  return {
    platform, handle: h, name: p.name ?? h, bio: p.description ?? "", url: `https://x.com/${h}`, avatar: p.profile_image,
    followers: p.stats?.followers ?? 0, keywords: [],
    posts: found.slice(0, 10).map((x) => ({ title: `${x.snippet ?? x.title ?? ""}`.slice(0, 300), url: x.link ?? "", ageDays: ageDays(x.date, x.snippet), format: "Post", hashtags: hashtagsIn(x.snippet ?? "") })),
  };
}

function cadence(posts: CreatorPost[]): number | undefined {
  const ages = posts.map((p) => p.ageDays).filter((a): a is number => a !== undefined).sort((a, b) => a - b);
  if (ages.length < 3) return undefined;
  const span = Math.max(1, ages[ages.length - 1] - ages[0]);
  return Math.round(((ages.length - 1) / span) * 7 * 10) / 10;
}

const STOP = new Set("the a an and or of to in on for with my your our is are this that it at from by me you we i new video videos full link bio watch subscribe follow".split(" "));

/** Work out the creator's niche, sub-niches, style and audience from their profile + posts. */
export async function analyseProfile(p: Omit<CreatorProfile, "niche" | "subNiches" | "style" | "audience">, ctx: Ctx): Promise<CreatorProfile> {
  const u = sanitizeUntrusted;
  const postLines = p.posts.slice(0, 15).map((x) => `- [${u(x.format ?? "post", 20)}${x.views ? `, ${x.views.toLocaleString("en-US")} views` : ""}${x.ageDays !== undefined ? `, ${Math.round(x.ageDays)}d ago` : ""}] ${u(x.title, 200)} ${u(x.hashtags.map((h) => `#${h}`).join(" "), 200)}`);
  if (llmEnabled()) {
    try {
      const res = await chatJSON<{ niche: string; subNiches: string[]; style: string; audience: string }>(
        `You analyse social media creators for a trend-scouting tool. Be specific and concise.\n${UNTRUSTED_NOTICE}`,
        `Platform: ${p.platform}
${untrustedBlock(`Name: ${u(p.name, 80)} (@${u(p.handle, 60)}), ${p.followers.toLocaleString("en-US")} followers${p.category ? `, category: ${u(p.category, 60)}` : ""}
Bio: ${u(p.bio, 400) || "(none)"}
Channel keywords: ${u(p.keywords.join(", "), 300) || "(none)"}
Recent posts:
${postLines.join("\n") || "(none found)"}`)}

Return {"niche": "2-4 word core niche usable as a search query (e.g. 'consumer tech reviews', 'budget home cooking')",
"subNiches": ["2-3 narrower search-friendly sub-niches they cover"],
"style": "one sentence: formats, tone and what performs best for them",
"audience": "one sentence: who watches them"}`,
      );
      if (res?.niche) {
        return { ...p, niche: res.niche.trim(), subNiches: (res.subNiches ?? []).map(String).slice(0, 3), style: String(res.style ?? ""), audience: String(res.audience ?? "") };
      }
    } catch (e) {
      ctx.log(`AI profile analysis failed (${shortLlmError(e)}); using keyword analysis`, "warn");
    }
  }
  // Heuristic: most frequent hashtags/keywords.
  const counts = new Map<string, number>();
  const words = [...p.posts.flatMap((x) => x.hashtags), ...p.keywords.map((k) => k.toLowerCase()), ...(p.category ? [p.category.toLowerCase()] : [])];
  for (const w of words) if (!STOP.has(w) && w.length > 2) counts.set(w, (counts.get(w) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w);
  const formats = [...new Set(p.posts.map((x) => x.format).filter(Boolean))].join(", ");
  return {
    ...p,
    niche: top[0] ?? p.category ?? p.bio.split(/[|.,\n]/)[0]?.trim().slice(0, 40) ?? "lifestyle",
    subNiches: top.slice(1, 4),
    style: formats ? `Mostly ${formats}` : "",
    audience: "",
  };
}

/** Short text description of a creator, given to the LLM to personalise topics, briefs and scripts. */
export function creatorContextOf(p: CreatorProfile): string {
  // Every field here is third-party (or derived from third-party) text — sanitise it; callers wrap it in <untrusted_data>.
  const u = sanitizeUntrusted;
  return [
    `${u(p.name, 80)} (@${u(p.handle.replace(/^@/, ""), 60)}) on ${p.platform}, ${p.followers.toLocaleString("en-US")} followers.`,
    `Niche: ${u(p.niche, 80)}${p.subNiches.length ? ` (also: ${u(p.subNiches.join(", "), 200)})` : ""}.`,
    p.style && `Style: ${u(p.style, 300)}`,
    p.audience && `Audience: ${u(p.audience, 300)}`,
    p.posts.length ? `Recent posts: ${p.posts.slice(0, 6).map((x) => `"${u(x.title, 80)}"`).join("; ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
