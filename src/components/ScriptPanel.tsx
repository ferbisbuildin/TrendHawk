"use client";

import type { ScriptResult } from "@/lib/script";
import { CopyButton, fmtNum } from "./ui";

export interface ScriptState {
  running: boolean;
  logs: string[];
  result?: ScriptResult;
  error?: string;
}

function scriptToText(r: ScriptResult): string {
  const s = r.script;
  return [
    `${s.title}`,
    `Platform: ${s.platform} · Length: ${s.length} · Thumbnail: "${s.thumbnailText}"`,
    "",
    `HOOK: ${s.hook}`,
    "",
    ...s.beats.map((b) => `[${b.time}]\nVO: ${b.voiceover}\nON-SCREEN: ${b.onScreen}\nVISUAL: ${b.visual}\n`),
    `CTA: ${s.cta}`,
    "",
    `CAPTION: ${s.caption}`,
    s.hashtags.map((h) => `#${h}`).join(" "),
  ].join("\n");
}

export function ScriptPanel({ topic, state, onRun }: { topic: string; state?: ScriptState; onRun: () => void }) {
  const r = state?.result;

  if (!r && !state?.running) {
    return (
      <div className="rounded-2xl border border-hawk/30 bg-gradient-to-br from-hawk/10 to-transparent p-5">
        <div className="text-sm font-semibold">Turn this into a script</div>
        <p className="mt-1 text-sm text-mute">
          We study the top videos on <span className="text-text capitalize">{topic}</span>: their hooks (from transcripts), what viewers loved and asked in the most-liked comments, and how TikToks performed. Then we write a ready-to-shoot script.
        </p>
        {state?.error && <p className="mt-2 text-sm text-rose">{state.error}</p>}
        <button type="button" onClick={onRun} className="mt-3 rounded-xl bg-hawk px-4 py-2 text-sm font-semibold text-ink transition hover:brightness-110">
          ✍️ Write my script
        </button>
      </div>
    );
  }

  if (!r) {
    return (
      <div className="rounded-2xl border border-line bg-ink p-4 font-mono text-xs leading-relaxed">
        {state?.logs.map((l, i) => (
          <div key={i} className="text-text/70">
            <span className="text-mute">›</span> {l}
          </div>
        ))}
        <div className="animate-pulse text-hawk">▍ studying videos & comments…</div>
      </div>
    );
  }

  const s = r.script;
  const ins = r.insights;
  return (
    <div className="rise space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-mute">
          Analysed <b className="text-text">{r.analysed.videos}</b> top videos · <b className="text-text">{r.analysed.transcripts}</b> transcripts · <b className="text-text">{r.analysed.comments}</b> most-liked comments · <b className="text-text">{r.analysed.tiktoks}</b> TikToks{r.analysed.instagram ? <> · <b className="text-text">{r.analysed.instagram}</b> Instagram posts</> : null}
        </div>
        <button type="button" onClick={onRun} className="text-xs text-mute underline-offset-2 hover:text-hawk hover:underline">
          Regenerate
        </button>
      </div>

      {/* what's working */}
      <div>
        <h4 className="mb-2 text-xs font-semibold tracking-[0.14em] text-mute uppercase">Hooks that worked</h4>
        <div className="space-y-2">
          {ins.winningHooks.map((h, i) => (
            <div key={i} className="rounded-xl border border-line bg-panel-2 p-3">
              <p className="text-sm italic">“{h.line}”</p>
              <div className="mt-1.5 text-xs text-mute">
                {h.source}
                {h.views ? <> · <span className="font-mono text-hawk">{fmtNum(h.views)} views</span></> : null}
              </div>
              {h.whyItWorks && <div className="mt-1 text-xs text-text/70">→ {h.whyItWorks}</div>}
            </div>
          ))}
        </div>
      </div>

      {ins.lovedMoments.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs font-semibold tracking-[0.14em] text-mute uppercase">What viewers loved (top comments)</h4>
          <div className="space-y-2">
            {ins.lovedMoments.map((m, i) => (
              <div key={i} className="rounded-xl border border-line bg-panel-2 p-3">
                <div className="flex items-start gap-2">
                  <span className="shrink-0 rounded bg-ember/15 px-1.5 py-0.5 font-mono text-[11px] text-ember">♥ {fmtNum(m.likes)}</span>
                  <p className="text-sm">“{m.quote.length > 220 ? `${m.quote.slice(0, 220)}…` : m.quote}”</p>
                </div>
                {m.insight && <div className="mt-1.5 text-xs text-text/70">→ {m.insight}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {ins.viewerQuestions.length > 0 && (
          <div className="rounded-xl border border-line p-3">
            <div className="text-xs font-semibold text-sky">Viewers are asking (content gaps)</div>
            <ul className="mt-1.5 space-y-1 text-sm text-text/80">
              {ins.viewerQuestions.map((q, i) => (
                <li key={i}>? {q}</li>
              ))}
            </ul>
          </div>
        )}
        {ins.complaints.length > 0 && (
          <div className="rounded-xl border border-line p-3">
            <div className="text-xs font-semibold text-rose">Viewers complained about</div>
            <ul className="mt-1.5 space-y-1 text-sm text-text/80">
              {ins.complaints.map((c, i) => (
                <li key={i}>– {c}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {(ins.patterns.length > 0 || ins.keywords.length > 0) && (
        <div className="rounded-xl border border-line p-3 text-sm">
          {ins.patterns.length > 0 && (
            <>
              <div className="text-xs font-semibold text-hawk">Patterns in the top videos</div>
              <ul className="mt-1.5 space-y-1 text-text/80">
                {ins.patterns.map((p, i) => (
                  <li key={i}>▸ {p}</li>
                ))}
              </ul>
            </>
          )}
          {ins.keywords.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {ins.keywords.map((k) => (
                <span key={k} className="rounded-md bg-white/5 px-2 py-0.5 text-xs">{k}</span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* the script */}
      <div className="rounded-2xl border border-hawk/40 bg-ink p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="text-xs tracking-[0.14em] text-hawk uppercase">Your script</div>
            <div className="mt-1 text-lg leading-snug font-semibold">{s.title}</div>
            <div className="mt-1 text-xs text-mute">
              {s.platform} · {s.length} · thumbnail: <span className="text-text">“{s.thumbnailText}”</span>
            </div>
          </div>
          <CopyButton text={scriptToText(r)} label="Copy script" />
        </div>
        <div className="mt-3 rounded-lg bg-hawk/10 p-3 text-sm">
          <span className="font-semibold text-hawk">Hook · </span>
          {s.hook}
        </div>
        <ol className="mt-3 space-y-3">
          {s.beats.map((b, i) => (
            <li key={i} className="grid grid-cols-[72px_1fr] gap-3 text-sm">
              <span className="font-mono text-xs text-mute">{b.time}</span>
              <div>
                <p>{b.voiceover}</p>
                {(b.onScreen || b.visual) && (
                  <p className="mt-1 text-xs text-mute">
                    {b.onScreen && (
                      <span className="mr-3">
                        <span className="text-hawk/80">Text:</span> {b.onScreen}
                      </span>
                    )}
                    {b.visual && (
                      <span>
                        <span className="text-sky/80">Shot:</span> {b.visual}
                      </span>
                    )}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
        <div className="mt-4 space-y-2 border-t border-line pt-3 text-sm">
          <p>
            <span className="text-mute">CTA:</span> {s.cta}
          </p>
          <p>
            <span className="text-mute">Caption:</span> {s.caption}
          </p>
          {s.hashtags.length > 0 && <p className="font-mono text-xs text-sky">{s.hashtags.map((h) => `#${h}`).join(" ")}</p>}
          {s.whyThisWorks && <p className="text-xs text-text/70">Why this works: {s.whyThisWorks}</p>}
        </div>
      </div>

      {/* sources */}
      <div>
        <h4 className="mb-2 text-xs font-semibold tracking-[0.14em] text-mute uppercase">Videos analysed</h4>
        <ul className="space-y-1.5">
          {r.references.map((v) => (
            <li key={v.link}>
              <a href={v.link} target="_blank" rel="noreferrer noopener" className="block rounded-lg p-1.5 text-sm hover:bg-white/5">
                <span className="line-clamp-1 hover:text-hawk">{v.title}</span>
                <span className="text-xs text-mute">
                  {v.channel} · {fmtNum(v.views)} views{v.likes ? ` · ${fmtNum(v.likes)} likes` : ""}{v.comments ? ` · ${fmtNum(v.comments)} comments` : ""}
                </span>
              </a>
            </li>
          ))}
          {(r.instagram ?? []).map((p) => (
            <li key={p.link}>
              <a href={p.link} target="_blank" rel="noreferrer noopener" className="block rounded-lg p-1.5 text-sm hover:bg-white/5">
                <span className="line-clamp-1 hover:text-hawk">
                  <span className="mr-1 font-mono text-[10px] text-[#e1306c]">IG</span>
                  {p.caption || p.link}
                </span>
                <span className="text-xs text-mute">
                  {fmtNum(p.likes)} likes · {fmtNum(p.comments)} comments
                  {p.sampleComments[0] ? ` · e.g. “${p.sampleComments[0].slice(0, 60)}”` : ""}
                </span>
              </a>
            </li>
          ))}
        </ul>
        {r.generatedBy === "rules" && <p className="mt-2 text-xs text-ember">AI was unavailable — this script was assembled directly from the evidence.</p>}
      </div>
    </div>
  );
}
