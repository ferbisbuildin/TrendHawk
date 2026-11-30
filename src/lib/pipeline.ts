import fs from "node:fs/promises";
import path from "node:path";
import { investigate } from "./agent";
import { config } from "./config";
import { discoverCandidates } from "./discover";
import { llmEnabled, llmModel } from "./llm";
import { notifyTelegram } from "./notify";
import { analyseProfile, creatorContextOf, fetchProfile, parseProfileInput, type CreatorProfile } from "./profile";
import { scoreSignals } from "./score";
import { googleFor, newsFor, socialFor, trendsFor, youtubeFor, type Ctx } from "./sources";
import type { ScanEvent, ScanResult, Signals, SocialSignal, TrendCandidate } from "./types";

export interface ScanRequest {
  mode: "discover" | "track" | "profile";
  input: string;
  /** for profile mode when input is a bare handle */
  platform?: string;
  geo?: string;
  investigateTop?: number;
}

export function parseTrackTerms(input: string): string[] {
  const seen = new Set<string>();
  return input
    .split(/[,\n;]/)
    .map((t) => t.trim().toLowerCase().replace(/\s+/g, " "))
    .filter((t) => t.length > 1 && t.length <= 80 && !seen.has(t) && (seen.add(t), true))
    .slice(0, 12);
}

export async function runScan(req: ScanRequest, emit: (e: ScanEvent) => void): Promise<ScanResult> {
  const started = Date.now();
  const geo = (req.geo || "US").toUpperCase();
  let phase: "discover" | "score" | "investigate" = req.mode === "track" ? "score" : "discover";
  const ctx: Ctx = {
    geo,
    meter: { credits: 0, calls: 0, cacheHits: 0 },
    trendsOk: null,
    log: (message, level = "info") => emit({ type: "status", message, phase, level }),
  };
  const investigateTop = Math.max(0, Math.min(req.investigateTop ?? 4, 6));

  if (!config.scrapingdogKey) throw new Error("SCRAPINGDOG_API_KEY is not set — add it to .env and restart the server.");

  // 0 ─ creator profile (personalised scans)
  let profile: CreatorProfile | undefined;
  let creatorContext: string | undefined;
  if (req.mode === "profile") {
    phase = "discover";
    const parsed = parseProfileInput(req.input, req.platform);
    if (!parsed) throw new Error("Couldn't read that profile — paste a profile link (instagram.com/…, tiktok.com/@…, youtube.com/@…, x.com/…) or pick a platform and enter the handle.");
    ctx.log(`Reading ${parsed.platform} profile ${parsed.handle.startsWith("@") ? parsed.handle : `@${parsed.handle}`}…`);
    const raw = await fetchProfile(parsed.platform, parsed.handle, ctx);
    ctx.log(`Analysing ${raw.posts.length} recent posts to understand ${raw.name}'s niche and style…`);
    profile = await analyseProfile(raw, ctx);
    emit({ type: "profile", profile });
    creatorContext = creatorContextOf(profile);
  }

  // 1 ─ candidates
  let terms: { term: string; reason?: string }[];
  if (req.mode === "track") {
    terms = parseTrackTerms(req.input).map((term) => ({ term }));
  } else if (profile) {
    ctx.log(`Finding breakout topics in “${profile.niche}” that fit ${profile.name}…`);
    terms = await discoverCandidates(profile.niche, config.maxCandidates, ctx, creatorContext);
  } else {
    ctx.log(req.input ? `Finding breakout topics in “${req.input}”…` : "Finding what is breaking out right now…");
    terms = await discoverCandidates(req.input, config.maxCandidates, ctx);
  }
  if (!terms.length) throw new Error(req.mode === "track" ? "Enter at least one topic to track." : "No breakout topics found — try a broader niche, or leave it blank to scan everything.");
  emit({ type: "candidates", terms });

  // 2 ─ score every candidate across all sources
  phase = "score";
  ctx.log(`Measuring ${terms.length} topics across YouTube, TikTok, Instagram, X, Reddit, Google & News…`);
  const trends = await trendsFor(terms.map((t) => t.term), ctx);

  const candidates: TrendCandidate[] = await Promise.all(
    terms.map(async ({ term, reason }) => {
      const [google, youtube, tiktok, instagram, x, reddit, news] = await Promise.all([
        googleFor(term, ctx),
        youtubeFor(term, ctx),
        socialFor("tiktok", term, ctx, 2),
        socialFor("instagram", term, ctx),
        socialFor("x", term, ctx),
        socialFor("reddit", term, ctx),
        newsFor(term, ctx),
      ]);
      const signals: Signals = {
        trends: trends.get(term) ?? null,
        google,
        youtube,
        social: [tiktok, instagram, x, reddit].filter((s): s is SocialSignal => s !== null),
        news,
      };
      const candidate: TrendCandidate = { term, reason, signals, score: scoreSignals(signals, ctx.trendsOk === true) };
      emit({ type: "scored", candidate });
      return candidate;
    }),
  );
  candidates.sort((a, b) => b.score.total - a.score.total);

  // 3 ─ agent investigates the most promising (still-open windows first)
  phase = "investigate";
  const late = (c: TrendCandidate) => c.score.stage === "Saturated" || c.score.stage === "Cooling";
  const toInvestigate = [...candidates.filter((c) => !late(c)), ...candidates.filter(late)].slice(0, investigateTop);
  if (toInvestigate.length) {
    ctx.log(
      llmEnabled()
        ? `AI agent investigating top ${toInvestigate.length}: ${toInvestigate.map((c) => c.term).join(", ")}`
        : "Writing rule-based creator briefs (set LLM_API_KEY to enable the AI agent)",
    );
  }
  await Promise.all(
    toInvestigate.map(async (c) => {
      emit({ type: "agent", term: c.term, step: "🧠 reviewing cross-platform signals" });
      c.brief = await investigate(c, ctx, (step) => emit({ type: "agent", term: c.term, step }), creatorContext);
      emit({ type: "brief", term: c.term, brief: c.brief });
    }),
  );
  // Rank: agent verdict first (hot > promising > unchecked > skip), then score.
  const rankOf = (c: TrendCandidate) => (c.brief ? { hot: 0, promising: 1, skip: 3 }[c.brief.verdict] : 2);
  candidates.sort((a, b) => rankOf(a) - rankOf(b) || b.score.total - a.score.total);

  const scan: ScanResult = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    mode: req.mode,
    input: req.input,
    profile,
    geo,
    llm: llmEnabled() ? await llmModel() : null,
    trendsAvailable: ctx.trendsOk === true,
    credits: ctx.meter.credits,
    apiCalls: ctx.meter.calls,
    cacheHits: ctx.meter.cacheHits,
    durationMs: Date.now() - started,
    candidates,
  };
  await saveScan(scan);
  notifyTelegram(scan).catch(() => {});
  emit({
    type: "status",
    phase: "done",
    message: `Done in ${Math.round(scan.durationMs / 1000)}s — ${scan.apiCalls} API calls (~${scan.credits} credits), ${scan.cacheHits} served from cache`,
  });
  return scan;
}

const scansDir = () => path.join(config.dataDir, "scans");

export async function saveScan(scan: ScanResult) {
  try {
    await fs.mkdir(scansDir(), { recursive: true });
    await fs.writeFile(path.join(scansDir(), `${scan.id}.json`), JSON.stringify(scan));
  } catch {
    /* history is best-effort */
  }
}

export interface ScanSummary {
  id: string;
  createdAt: string;
  mode: ScanResult["mode"];
  input: string;
  geo: string;
  top: { term: string; score: number; stage: string }[];
}

export async function listScans(limit = 20): Promise<ScanSummary[]> {
  let files: string[];
  try {
    files = (await fs.readdir(scansDir())).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const scans = await Promise.all(
    files.map(async (f) => {
      try {
        return JSON.parse(await fs.readFile(path.join(scansDir(), f), "utf8")) as ScanResult;
      } catch {
        return null;
      }
    }),
  );
  return scans
    .filter((s): s is ScanResult => !!s?.createdAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit)
    .map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      mode: s.mode,
      input: s.input,
      geo: s.geo,
      top: s.candidates.slice(0, 3).map((c) => ({ term: c.term, score: c.score.total, stage: c.score.stage })),
    }));
}

export async function getScan(id: string): Promise<ScanResult | null> {
  if (!/^[a-z0-9-]{1,40}$/i.test(id)) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(scansDir(), `${id}.json`), "utf8")) as ScanResult;
  } catch {
    return null;
  }
}
