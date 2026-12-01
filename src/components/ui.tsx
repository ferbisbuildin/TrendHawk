"use client";

import { useState } from "react";
import type { Brief, Platform, Stage } from "@/lib/types";

export const PLATFORM_LABEL: Record<Platform, string> = {
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram: "Instagram",
  x: "X",
  reddit: "Reddit",
  google: "Google",
  news: "News",
  trends: "Google Trends",
};

const PLATFORM_COLOR: Record<Platform, string> = {
  youtube: "#ff4e45",
  tiktok: "#25f4ee",
  instagram: "#e1306c",
  x: "#e9efe9",
  reddit: "#ff5700",
  google: "#6cc6ff",
  news: "#c9b37e",
  trends: "#c6f24e",
};

export const PLATFORM_ICON: Record<Platform, string> = {
  youtube: "fa-brands fa-youtube",
  tiktok: "fa-brands fa-tiktok",
  instagram: "fa-brands fa-instagram",
  x: "fa-brands fa-x-twitter",
  reddit: "fa-brands fa-reddit-alien",
  google: "fa-brands fa-google",
  news: "fa-solid fa-newspaper",
  trends: "fa-solid fa-chart-line",
};

/** Round platform chip with the brand icon; dimmed when the platform shows no activity. */
export function PlatformDot({ p, dim = false }: { p: Platform; dim?: boolean }) {
  return (
    <span
      title={PLATFORM_LABEL[p]}
      className="inline-flex h-7 w-7 items-center justify-center rounded-full border text-[12px]"
      style={{ borderColor: dim ? "rgba(255,255,255,0.08)" : `${PLATFORM_COLOR[p]}66`, color: dim ? "var(--color-mute)" : PLATFORM_COLOR[p], opacity: dim ? 0.35 : 1, background: dim ? "transparent" : "rgba(255,255,255,0.04)" }}
    >
      <i className={PLATFORM_ICON[p]} aria-hidden />
    </span>
  );
}

/** Path data for the logo monogram (40×40 box). Keep in sync with src/app/icon.svg (the favicon). */
const LOGO_T = "M5 12h12v4h-4v12h-4V16H5z";
const LOGO_H = "M19 12h4v6h4.5v-6h4v16h-4v-6.5H23V28h-4z";
/** Baseline-anchored 12° italic slant for the "H" (top leans right, baseline stays put). */
const LOGO_H_SLANT = "translate(5.95 0) skewX(-12)";

/**
 * TrendHawk logo mark — the monogram of the "**Trend*Hawk***" wordmark (logo.md):
 * a bold upright "T" (Trend) and a bold-italic "H" (Hawk). In the header the "H"
 * slants into italic on load (`.mark-h` in globals.css), the "motion" in the motion logo.
 */
export function LogoMark({ className, ink = "#000" }: { className?: string; ink?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden>
      <path d={LOGO_T} fill={ink} />
      <path className="mark-h" d={LOGO_H} fill={ink} transform={LOGO_H_SLANT} />
    </svg>
  );
}

export const STAGE_STYLE: Record<Stage, { color: string; hint: string }> = {
  Early: { color: "var(--color-sky)", hint: "Small but starting to move — be first" },
  Rising: { color: "var(--color-hawk)", hint: "Accelerating across platforms" },
  Exploding: { color: "var(--color-ember)", hint: "Blowing up right now — post fast" },
  Saturated: { color: "var(--color-mute)", hint: "Big and crowded" },
  Cooling: { color: "var(--color-rose)", hint: "Slowing down" },
};

export function StageBadge({ stage }: { stage: Stage }) {
  const s = STAGE_STYLE[stage];
  return (
    <span title={s.hint} className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium" style={{ borderColor: `color-mix(in srgb, ${s.color} 40%, transparent)`, color: s.color }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.color }} />
      {stage}
    </span>
  );
}

const VERDICT: Record<Brief["verdict"], { label: string; cls: string }> = {
  hot: { label: "🔥 Make it now", cls: "bg-ember/15 text-ember border-ember/40" },
  promising: { label: "✦ Worth a test", cls: "bg-hawk/10 text-hawk border-hawk/40" },
  skip: { label: "Skip", cls: "bg-white/5 text-mute border-line" },
};

export function VerdictBadge({ verdict }: { verdict: Brief["verdict"] }) {
  const v = VERDICT[verdict];
  if (!v) return null;
  return <span className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold ${v.cls}`}>{v.label}</span>;
}

export function ScoreRing({ value, size = 56 }: { value: number; size?: number }) {
  const r = size / 2 - 4;
  const c = 2 * Math.PI * r;
  const color = value >= 65 ? "var(--color-ember)" : value >= 50 ? "var(--color-hawk)" : value >= 35 ? "var(--color-sky)" : "var(--color-mute)";
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} title="TrendHawk score (0-100)">
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-line)" strokeWidth="4" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(value / 100) * c} ${c}`} />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center font-display text-lg">{value}</span>
    </div>
  );
}

export const METRICS: { key: "velocity" | "buzz" | "spread" | "demand" | "opportunity"; label: string; hint: string }[] = [
  { key: "velocity", label: "Velocity", hint: "Is it accelerating right now?" },
  { key: "buzz", label: "Buzz", hint: "How much fresh content this month" },
  { key: "spread", label: "Spread", hint: "How many platforms it's on" },
  { key: "demand", label: "Demand", hint: "Are people actually watching it?" },
  { key: "opportunity", label: "Room", hint: "Room left for new creators" },
];

export function MetricBar({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div title={hint} className="grid grid-cols-[64px_1fr_28px] items-center gap-2 text-xs">
      <span className="text-mute">{label}</span>
      <span className="h-1.5 overflow-hidden rounded-full bg-line">
        <span className="block h-full rounded-full bg-hawk" style={{ width: `${Math.max(2, value)}%`, opacity: 0.35 + value / 155 }} />
      </span>
      <span className="text-right font-mono text-text/80">{value}</span>
    </div>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        } catch {
          /* clipboard blocked */
        }
      }}
      className="rounded-md border border-line px-2 py-0.5 text-[11px] text-mute transition hover:border-hawk/50 hover:text-hawk"
    >
      {done ? "Copied ✓" : label}
    </button>
  );
}

export function fmtNum(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, "")}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(n));
}

export function ago(days?: number): string {
  if (days === undefined) return "";
  if (days < 1) return "today";
  if (days < 2) return "1d ago";
  if (days < 14) return `${Math.round(days)}d ago`;
  if (days < 60) return `${Math.round(days / 7)}w ago`;
  return `${Math.round(days / 30)}mo ago`;
}
