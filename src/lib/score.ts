import { clamp } from "./parse";
import type { MomentumPart, Platform, Score, Signals, Stage } from "./types";

const log10 = (x: number) => Math.log10(Math.max(0, x) + 1);
/** Share of a 30-day window covered by 7 days: the "steady state" baseline. */
const WEEK_SHARE = 7 / 30;

/**
 * Week-share acceleration with Bayesian shrinkage toward "steady" so tiny
 * samples (e.g. 1 of 1 posts this week) don't look like explosive growth.
 */
function weekShareRatio(week: number, month: number, k = 3) {
  const share = (week + WEEK_SHARE * k) / (month + k);
  return share / WEEK_SHARE;
}

const label = (p: string) => ({ x: "X", youtube: "YouTube", tiktok: "TikTok" })[p] ?? p[0].toUpperCase() + p.slice(1);

/** Combine per-source growth ratios into one multiple (weighted geometric mean). */
export function momentum(s: Signals): { growth: number; parts: MomentumPart[] } {
  const parts: MomentumPart[] = [];

  if (s.trends && s.trends.values.some((v) => v > 0)) {
    parts.push({ source: "Google Trends", ratio: s.trends.growth, weight: 3, note: `search interest ${s.trends.growth.toFixed(2)}× (last 2 weeks vs prior)` });
  }
  if (s.youtube && s.youtube.monthCount >= 2) {
    parts.push({
      source: "YouTube",
      ratio: weekShareRatio(s.youtube.weekCount, s.youtube.monthCount),
      weight: 2,
      note: `${s.youtube.weekCount} of ${s.youtube.monthCount} uploads this month landed in the last 7 days`,
    });
  }
  for (const soc of s.social) {
    if (soc.dated >= 2) {
      parts.push({
        source: label(soc.platform),
        ratio: weekShareRatio(soc.weekCount, soc.dated),
        weight: 1,
        note: `${soc.weekCount} of ${soc.dated} posts this month are from the last 7 days`,
      });
    }
  }
  if (s.news) {
    if (s.news.last365 >= 4) {
      // Google News inherently favours recent articles, so damp this ratio (square root).
      const ratio = Math.sqrt(((s.news.last30 + 0.5) / 30) / ((s.news.last365 + 1) / 365));
      parts.push({ source: "News (vs year)", ratio, weight: 1, note: `${s.news.last30} articles in 30 days vs ${s.news.last365} in 12 months` });
    }
    if (s.news.last30 >= 3) {
      parts.push({ source: "News (vs month)", ratio: weekShareRatio(s.news.last7, s.news.last30), weight: 0.75, note: `${s.news.last7} of ${s.news.last30} recent articles from the last 7 days` });
    }
  }

  if (!parts.length) return { growth: 1, parts };
  let num = 0;
  let den = 0;
  for (const p of parts) {
    num += p.weight * Math.log(Math.min(6, Math.max(0.15, p.ratio)));
    den += p.weight;
  }
  return { growth: Math.exp(num / den), parts };
}

/**
 * Creator-opportunity score: "people are suddenly into this, and there's still room for you".
 *  velocity    – is it accelerating right now? (Trends when available, else content timestamps)
 *  buzz        – volume of fresh posts/videos/articles this month
 *  spread      – how many platforms it's showing up on
 *  demand      – are audiences actually watching? (views/plays/likes on recent content)
 *  opportunity – room left: few creators have covered it and nothing is huge yet
 */
export function scoreSignals(s: Signals, trendsMeasured: boolean): Score {
  const { growth, parts } = momentum(s);
  const velocity = parts.length ? clamp(50 + 45 * Math.log2(growth)) : 35;

  // buzz — fresh volume
  const ytBuzz = s.youtube ? clamp((s.youtube.monthCount / 18) * 100) : 0;
  const socialMonth = s.social.reduce((a, x) => a + x.monthCount, 0);
  const socBuzz = clamp((socialMonth / (Math.max(1, s.social.length) * 8)) * 100);
  const newsBuzz = s.news ? clamp((s.news.last30 / 20) * 100) : 0;
  const buzz = clamp(0.4 * ytBuzz + 0.4 * socBuzz + 0.2 * newsBuzz);

  // spread — surfaces with recent activity (google, youtube, news + 4 socials, + Trends if measurable)
  const active: Platform[] = [];
  const surfaces = 7 + (trendsMeasured ? 1 : 0);
  if (s.trends && s.trends.recentAvg >= 5) active.push("trends");
  if (s.youtube && s.youtube.monthCount >= 1) active.push("youtube");
  for (const soc of s.social) if (soc.monthCount >= 1) active.push(soc.platform);
  if (s.news && s.news.last30 >= 1) active.push("news");
  if (s.google && (s.google.top.length >= 3 || s.google.totalResults > 0)) active.push("google");
  const spread = clamp((active.length / Math.max(surfaces, active.length)) * 100);

  // demand — real audience attention on recent content
  const demandParts: number[] = [];
  if (s.youtube?.monthCount) demandParts.push(clamp((log10(s.youtube.medianViews) - 2) * 28)); // ~10k median views → 56, 100k → 84
  const playsPerDay = Math.max(0, ...s.social.flatMap((x) => x.posts.map((p) => p.playsPerDay)));
  if (playsPerDay) demandParts.push(clamp((log10(playsPerDay) - 2) * 25)); // 10k/day → 50, 1M/day → 100
  const likes = Math.max(0, ...s.social.map((x) => x.maxLikes));
  if (likes) demandParts.push(clamp((log10(likes) - 1.5) * 22));
  const demand = demandParts.length ? demandParts.reduce((a, b) => a + b, 0) / demandParts.length : 30;

  // opportunity — inverse competition & saturation
  const sat: number[] = [];
  if (s.youtube) {
    sat.push(clamp((s.youtube.monthCount / 20) * 100)); // creators already uploading this month
    if (s.youtube.maxViews) sat.push(clamp(((log10(s.youtube.maxViews) - 4.5) / 3) * 100)); // a 30M-view video = saturated
  }
  if (s.google?.totalResults) sat.push(clamp(((log10(s.google.totalResults) - 4) / 4.5) * 100));
  if (s.news) sat.push(clamp((s.news.last365 / 70) * 100));
  const opportunity = sat.length ? clamp(100 - sat.reduce((a, b) => a + b, 0) / sat.length) : 50;

  const total = Math.round(0.32 * velocity + 0.16 * buzz + 0.14 * spread + 0.16 * demand + 0.22 * opportunity);

  let stage: Stage;
  // Low velocity means "small and not moving yet" only if there's little content; lots of content + slowing = it already had its moment.
  if (velocity < 40) stage = buzz >= 55 || opportunity < 45 ? "Cooling" : "Early";
  else if (opportunity < 25) stage = "Saturated";
  else if (velocity >= 66 && spread >= 55) stage = "Exploding";
  else if (velocity >= 54 || (buzz >= 45 && velocity >= 48)) stage = "Rising";
  else stage = "Early";

  return {
    total,
    velocity: Math.round(velocity),
    buzz: Math.round(buzz),
    spread: Math.round(spread),
    demand: Math.round(demand),
    opportunity: Math.round(opportunity),
    stage,
    growth: Math.round(growth * 100) / 100,
    momentum: parts.map((p) => ({ ...p, ratio: Math.round(p.ratio * 100) / 100 })),
    platformsActive: active,
  };
}
