"use client";

import type { TrendCandidate } from "@/lib/types";
import { ScriptPanel, type ScriptState } from "./ScriptPanel";
import { CopyButton, PLATFORM_LABEL, PlatformDot, StageBadge, VerdictBadge, ago, fmtNum } from "./ui";

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="border-t border-line pt-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold tracking-[0.14em] text-mute uppercase">{title}</h4>
        {action}
      </div>
      {children}
    </section>
  );
}

export function BriefPanel({
  c,
  investigating,
  script,
  onWriteScript,
}: {
  c: TrendCandidate;
  investigating: boolean;
  script?: ScriptState;
  onWriteScript: () => void;
}) {
  const scriptState: ScriptState | undefined = script ?? (c.script ? { running: false, logs: [], result: c.script } : undefined);
  const b = c.brief;
  const s = c.signals;
  const yt = s.youtube;

  return (
    <div className="rise space-y-5">
      <header>
        <div className="flex flex-wrap items-center gap-2">
          <StageBadge stage={c.score.stage} />
          {b && <VerdictBadge verdict={b.verdict} />}
          {b && <span className="text-xs text-mute">confidence: {b.confidence}</span>}
        </div>
        <h2 className="mt-2 text-2xl leading-tight font-semibold capitalize">{c.term}</h2>
        {b ? <p className="mt-2 text-base text-text/90">{b.headline}</p> : <p className="mt-2 text-sm text-mute">{c.reason}</p>}
      </header>

      {!b && (
        <div className="rounded-xl border border-dashed border-line p-4 text-sm text-mute">
          {investigating ? "The agent is investigating this topic — the brief will appear here." : "Only the top topics get a full AI brief. The signals below are live."}
        </div>
      )}

      {!b && !investigating && <ScriptPanel topic={c.term} state={scriptState} onRun={onWriteScript} />}

      {b?.fit && (
        <div className="rounded-xl border border-hawk/30 bg-hawk/5 p-4">
          <div className="text-xs font-semibold tracking-[0.14em] text-hawk uppercase">Why it fits you</div>
          <p className="mt-1.5 text-sm">{b.fit}</p>
        </div>
      )}

      {b && (
        <>
          <p className="text-sm leading-relaxed text-text/85">{b.summary}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-line bg-panel-2 p-3">
              <div className="text-xs text-mute">Post window</div>
              <div className="mt-1 text-sm font-medium">{b.postWindow}</div>
            </div>
            <div className="rounded-xl border border-line bg-panel-2 p-3">
              <div className="text-xs text-mute">Best platforms</div>
              <div className="mt-1 text-sm font-medium">{b.bestPlatforms.join(" · ")}</div>
            </div>
          </div>

          <Section title="Video ideas">
            <div className="grid gap-3">
              {b.contentIdeas.map((idea, i) => (
                <div key={i} className="rounded-xl border border-line bg-panel-2 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="font-medium">{idea.title}</div>
                    <CopyButton text={`${idea.title}\nHook: ${idea.hook}\nFormat: ${idea.format} (${idea.platform})`} />
                  </div>
                  {idea.hook && <p className="mt-2 border-l-2 border-hawk/60 pl-3 text-sm text-text/85 italic">“{idea.hook.replace(/^["“]|["”]$/g, "")}”</p>}
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-mute">
                    {idea.format && <span className="rounded bg-white/5 px-2 py-0.5">{idea.format}</span>}
                    {idea.platform && <span className="rounded bg-white/5 px-2 py-0.5">{idea.platform}</span>}
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <Section title="Script">
            <ScriptPanel topic={c.term} state={scriptState} onRun={onWriteScript} />
          </Section>

          {b.hashtags.length > 0 && (
            <Section title="Hashtags" action={<CopyButton text={b.hashtags.map((h) => `#${h}`).join(" ")} label="Copy all" />}>
              <div className="flex flex-wrap gap-1.5">
                {b.hashtags.map((h) => (
                  <span key={h} className="rounded-md bg-white/5 px-2 py-1 font-mono text-xs text-sky">#{h}</span>
                ))}
              </div>
            </Section>
          )}

          <Section title="Why it's trending">
            <ul className="space-y-2 text-sm text-text/85">
              {b.whyTrending.map((w, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-hawk">▸</span>
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Competition">
            <p className="text-sm text-text/85">{b.competition}</p>
            {b.audience && <p className="mt-2 text-sm text-mute">Audience: {b.audience}</p>}
          </Section>

          {b.risks.length > 0 && (
            <Section title="Watch out">
              <ul className="space-y-1.5 text-sm text-text/75">
                {b.risks.map((r, i) => (
                  <li key={i}>– {r}</li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}

      <Section title="Live signals">
        <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
          {yt && (
            <Stat label="YouTube uploads (30d)" value={`${yt.monthCount}`} sub={`${yt.weekCount} this week · median ${fmtNum(yt.medianViews)} views`} />
          )}
          {s.social.map((x) => (
            <Stat
              key={x.platform}
              label={`${PLATFORM_LABEL[x.platform]} posts (30d)`}
              value={`${x.monthCount}`}
              sub={`${x.weekCount} this week${x.posts[0] ? ` · ${fmtNum(Math.max(...x.posts.map((p) => p.playsPerDay)))} ${x.platform === "x" ? "views" : "plays"}/day` : x.maxLikes ? ` · up to ${fmtNum(x.maxLikes)} likes` : ""}`}
            />
          ))}
          {s.news && <Stat label="News (30d)" value={`${s.news.last30}`} sub={`${s.news.last7} this week`} />}
          {s.trends && <Stat label="Google Trends" value={`${s.trends.growth.toFixed(1)}×`} sub="last 2 weeks vs before" />}
        </div>
        {c.score.momentum.length > 0 && (
          <div className="mt-4 space-y-1.5">
            <div className="text-xs text-mute">Momentum by source (1.0× = steady, above = accelerating)</div>
            {c.score.momentum.map((m) => (
              <div key={m.source} title={m.note} className="grid grid-cols-[120px_1fr_48px] items-center gap-2 text-xs">
                <span className="text-text/75">{m.source}</span>
                <span className="relative h-1.5 rounded-full bg-line">
                  <span className="absolute top-0 left-1/2 h-1.5 w-px bg-mute/60" />
                  <span
                    className="absolute top-0 h-1.5 rounded-full"
                    style={
                      m.ratio >= 1
                        ? { left: "50%", width: `${Math.min(50, (Math.log2(m.ratio) / 2) * 50)}%`, background: "var(--color-hawk)" }
                        : { right: "50%", width: `${Math.min(50, (-Math.log2(m.ratio) / 2) * 50)}%`, background: "var(--color-rose)" }
                    }
                  />
                </span>
                <span className="text-right font-mono">{m.ratio.toFixed(2)}×</span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Evidence">
        <ul className="space-y-2">
          {(b?.evidence ?? [...(yt?.top ?? []), ...s.social.flatMap((x) => x.samples.slice(0, 2)), ...(s.news?.top ?? [])].slice(0, 8)).map((e, i) => (
            <li key={`${e.link}-${i}`}>
              <a href={e.link} target="_blank" rel="noreferrer noopener" className="group flex items-start gap-2 rounded-lg p-1.5 transition hover:bg-white/5">
                <PlatformDot p={e.source} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-1 text-sm group-hover:text-hawk">{e.title || e.link}</span>
                  {(e.meta || e.ageDays !== undefined) && (
                    <span className="line-clamp-1 text-xs text-mute">
                      {[ago(e.ageDays), e.meta].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-line bg-panel-2 p-3">
      <div className="text-[11px] text-mute">{label}</div>
      <div className="mt-0.5 font-mono text-lg font-semibold">{value}</div>
      {sub && <div className="text-[11px] text-mute">{sub}</div>}
    </div>
  );
}
