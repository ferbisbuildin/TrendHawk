import type { CreatorProfile } from "./profile";
import type { ScriptResult } from "./script";

export type SocialPlatform = "tiktok" | "instagram" | "x" | "reddit";
export type Platform = "google" | "trends" | "youtube" | "news" | SocialPlatform;

export interface Evidence {
  title: string;
  link: string;
  source: Platform;
  meta?: string;
  ageDays?: number;
}

export interface TrendsSignal {
  dates: string[];
  values: number[];
  /** recent ~2-week average ÷ previous average */
  growth: number;
  recentAvg: number;
  priorAvg: number;
}

export interface GoogleSignal {
  /** Google's result estimate (0 when Scrapingdog didn't return a reliable one) */
  totalResults: number;
  related: string[];
  top: Evidence[];
}

export interface YouTubeSignal {
  /** videos returned by the "uploaded this month" filter */
  monthCount: number;
  /** of those, uploaded in the last 7 days */
  weekCount: number;
  monthViews: number;
  /** median views of this month's uploads — audience demand */
  medianViews: number;
  /** biggest views among this month's uploads */
  maxMonthViews: number;
  /** biggest view count among all top results (videos + shorts) — saturation hint */
  maxViews: number;
  top: Evidence[];
}

export interface SocialSignal {
  platform: SocialPlatform;
  /** posts found from the past month (Google site: search, past-month filter) */
  monthCount: number;
  /** of those, dated within the last 7 days */
  weekCount: number;
  /** how many results carried a usable date */
  dated: number;
  /** biggest engagement mentioned in snippets (likes) and tag post counts */
  maxLikes: number;
  tagPosts: number;
  samples: Evidence[];
  /** real post stats from the TikTok Post API, when a direct video link was found */
  posts: { url: string; plays: number; likes: number; ageDays: number; playsPerDay: number; hashtags: string[] }[];
}

export interface NewsSignal {
  total: number;
  last7: number;
  last30: number;
  last365: number;
  top: Evidence[];
}

export interface Signals {
  trends: TrendsSignal | null;
  google: GoogleSignal | null;
  youtube: YouTubeSignal | null;
  social: SocialSignal[];
  news: NewsSignal | null;
}

export type Stage = "Early" | "Rising" | "Exploding" | "Saturated" | "Cooling";

export interface MomentumPart {
  source: string;
  /** >1 accelerating, ~1 steady, <1 slowing */
  ratio: number;
  weight: number;
  note: string;
}

export interface Score {
  /** overall creator-opportunity score 0-100 */
  total: number;
  /** how fast it's accelerating */
  velocity: number;
  /** volume of fresh content this month */
  buzz: number;
  /** how many platforms it's on */
  spread: number;
  /** proof of audience demand (views/plays/likes on recent content) */
  demand: number;
  /** room left for new creators (inverse competition/saturation) */
  opportunity: number;
  stage: Stage;
  growth: number;
  momentum: MomentumPart[];
  platformsActive: Platform[];
}

export interface ContentIdea {
  title: string;
  hook: string;
  format: string;
  platform: string;
}

export interface Brief {
  headline: string;
  /** personalised: why this topic fits the creator (profile scans only) */
  fit?: string;
  summary: string;
  whyTrending: string[];
  audience: string;
  /** e.g. "Post within 3-5 days" */
  postWindow: string;
  confidence: "low" | "medium" | "high";
  /** should a creator jump on it? */
  verdict: "hot" | "promising" | "skip";
  bestPlatforms: string[];
  contentIdeas: ContentIdea[];
  hashtags: string[];
  /** what creators have already made + the gap left open */
  competition: string;
  risks: string[];
  evidence: Evidence[];
  generatedBy: "llm" | "rules";
}

export interface TrendCandidate {
  term: string;
  reason?: string;
  signals: Signals;
  score: Score;
  brief?: Brief;
  /** ready-to-shoot script, generated on demand */
  script?: ScriptResult;
}

export type ScanPhase = "discover" | "score" | "investigate" | "done";

export type ScanEvent =
  | { type: "status"; message: string; phase: ScanPhase; level?: "info" | "warn" }
  | { type: "profile"; profile: CreatorProfile }
  | { type: "candidates"; terms: { term: string; reason?: string }[] }
  | { type: "scored"; candidate: TrendCandidate }
  | { type: "agent"; term: string; step: string }
  | { type: "brief"; term: string; brief: Brief }
  | { type: "error"; message: string }
  | { type: "done"; scan: ScanResult };

export interface ScanResult {
  id: string;
  createdAt: string;
  mode: "discover" | "track" | "profile";
  /** niche (discover), comma-separated topics (track), or profile URL/handle (profile); "" = everything */
  input: string;
  profile?: CreatorProfile;
  geo: string;
  llm: string | null;
  trendsAvailable: boolean;
  credits: number;
  apiCalls: number;
  cacheHits: number;
  durationMs: number;
  candidates: TrendCandidate[];
}
