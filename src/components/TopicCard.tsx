"use client";

import type { Platform, TrendCandidate } from "@/lib/types";
import { METRICS, MetricBar, PlatformDot, ScoreRing, StageBadge, VerdictBadge } from "./ui";

const ALL: Platform[] = ["youtube", "tiktok", "instagram", "x", "reddit", "google", "news"];

export function TopicCard({
  c,
  rank,
  active,
  investigating,
  onSelect,
}: {
  c: TrendCandidate;
  rank: number;
  active: boolean;
  investigating: boolean;
  onSelect: () => void;
}) {
  const on = new Set(c.score.platformsActive);
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`rise group w-full rounded-3xl border p-4 text-left backdrop-blur-md transition ${
        active ? "border-hawk/60 bg-panel-2" : "border-line bg-panel hover:border-hawk/30 hover:bg-panel-2"
      } ${c.brief?.verdict === "skip" ? "opacity-70" : ""}`}
    >
      <div className="flex items-start gap-4">
        <ScoreRing value={c.score.total} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-mute">#{rank}</span>
            <StageBadge stage={c.score.stage} />
            {c.brief && <VerdictBadge verdict={c.brief.verdict} />}
            {investigating && !c.brief && <span className="animate-pulse text-xs text-hawk">agent investigating…</span>}
          </div>
          <h3 className="mt-1.5 text-lg leading-snug font-semibold capitalize">{c.term}</h3>
          <p className="mt-1 line-clamp-2 text-sm text-mute">{c.brief?.headline ?? c.reason ?? ""}</p>
        </div>
      </div>

      <div className="mt-4 grid gap-1.5">
        {METRICS.map((m) => (
          <MetricBar key={m.key} label={m.label} value={c.score[m.key]} hint={m.hint} />
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          {ALL.map((p) => (
            <PlatformDot key={p} p={p} dim={!on.has(p)} />
          ))}
        </div>
        {c.brief?.postWindow && <span className="text-xs text-text/70">⏱ {c.brief.postWindow}</span>}
      </div>
    </button>
  );
}
