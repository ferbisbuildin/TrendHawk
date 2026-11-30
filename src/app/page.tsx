"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BriefPanel } from "@/components/BriefPanel";
import type { ScriptState } from "@/components/ScriptPanel";
import { TopicCard } from "@/components/TopicCard";
import { HawkMark, fmtNum } from "@/components/ui";
import type { CreatorProfile } from "@/lib/profile";
import type { ScriptResult } from "@/lib/script";
import type { ScanEvent, ScanResult, TrendCandidate } from "@/lib/types";

type ScriptEvent = { type: "status"; message: string } | { type: "done"; script: ScriptResult } | { type: "error"; message: string };

type Mode = "profile" | "discover" | "track";
type LogLine = { id: number; text: string; level: "info" | "warn" | "agent" | "error" };
interface Status { scrapingdog: boolean; llm: string | null; telegram: boolean; maxCandidates: number }
interface ScanSummary { id: string; createdAt: string; mode: Mode; input: string; geo: string; top: { term: string; score: number; stage: string }[] }

const TABS: { id: Mode; label: string; placeholder: string; help: string }[] = [
  { id: "profile", label: "My profile", placeholder: "instagram.com/yourname · tiktok.com/@you · youtube.com/@channel · x.com/you", help: "We read your recent posts, work out your niche and style, then find breakout topics that fit you." },
  { id: "discover", label: "Niche", placeholder: "e.g. gaming, AI tools, skincare, personal finance — or leave blank for everything", help: "Find what's suddenly blowing up in a niche this week." },
  { id: "track", label: "Track topics", placeholder: "e.g. gta 6 clipping, smart rings, beef tallow balm", help: "Check specific topics you're considering (comma-separated)." },
];

const COUNTRIES = [
  ["US", "United States"], ["IN", "India"], ["GB", "United Kingdom"], ["CA", "Canada"], ["AU", "Australia"], ["DE", "Germany"], ["BR", "Brazil"], ["PH", "Philippines"],
] as const;

const PHASES = ["Profile", "Discover", "Measure", "Investigate", "Done"] as const;

export default function Home() {
  const [mode, setMode] = useState<Mode>("profile");
  const [input, setInput] = useState("");
  const [platform, setPlatform] = useState("instagram");
  const [geo, setGeo] = useState("US");
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<(typeof PHASES)[number] | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [profile, setProfile] = useState<CreatorProfile | null>(null);
  const [pending, setPending] = useState<string[]>([]);
  const [cands, setCands] = useState<Record<string, TrendCandidate>>({});
  const [investigating, setInvestigating] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [history, setHistory] = useState<ScanSummary[]>([]);
  const [scripts, setScripts] = useState<Record<string, ScriptState>>({});
  const logId = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const logBox = useRef<HTMLDivElement>(null);

  const tab = TABS.find((t) => t.id === mode)!;
  const isHandle = mode === "profile" && input.trim() !== "" && !/[./]/.test(input.trim());

  const loadHistory = useCallback(() => {
    fetch("/api/scans", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ scans?: ScanSummary[] }>)
      .then((j) => setHistory(j.scans ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/api/status", { cache: "no-store" })
      .then((r) => r.json() as Promise<Status>)
      .then(setStatus)
      .catch(() => {});
    fetch("/api/scans", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ scans?: ScanSummary[] }>)
      .then((j) => setHistory(j.scans ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    logBox.current?.scrollTo({ top: logBox.current.scrollHeight, behavior: "smooth" });
  }, [logs]);

  const addLog = (text: string, level: LogLine["level"] = "info") => {
    if (!text) return;
    setLogs((l) => [...l.slice(-200), { id: ++logId.current, text, level }]);
  };

  const handleEvent = (e: ScanEvent) => {
    switch (e.type) {
      case "status":
        if (!e.message) return; // keep-alive
        addLog(e.message, e.level === "warn" ? "warn" : "info");
        setPhase(e.phase === "discover" ? "Discover" : e.phase === "score" ? "Measure" : e.phase === "investigate" ? "Investigate" : "Done");
        break;
      case "profile":
        setProfile(e.profile);
        break;
      case "candidates":
        setPending(e.terms.map((t) => t.term));
        addLog(`Found ${e.terms.length} candidate topics: ${e.terms.map((t) => t.term).join(", ")}`);
        break;
      case "scored":
        setCands((c) => ({ ...c, [e.candidate.term]: e.candidate }));
        setPending((p) => p.filter((t) => t !== e.candidate.term));
        break;
      case "agent":
        setInvestigating((s) => new Set(s).add(e.term));
        addLog(`${e.term}: ${e.step}`, "agent");
        break;
      case "brief":
        setCands((c) => (c[e.term] ? { ...c, [e.term]: { ...c[e.term], brief: e.brief } } : c));
        setInvestigating((s) => {
          const n = new Set(s);
          n.delete(e.term);
          return n;
        });
        break;
      case "done":
        setScan(e.scan);
        setCands(Object.fromEntries(e.scan.candidates.map((c) => [c.term, c])));
        if (e.scan.profile) setProfile(e.scan.profile);
        setSelected((sel) => sel ?? e.scan.candidates[0]?.term ?? null);
        setPhase("Done");
        break;
      case "error":
        setError(e.message);
        addLog(e.message, "error");
        break;
    }
  };

  const start = async () => {
    if (running) return;
    if (mode !== "discover" && !input.trim()) {
      setError(mode === "profile" ? "Paste your profile link (or a handle)." : "Enter at least one topic.");
      return;
    }
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setRunning(true);
    setError(null);
    setLogs([]);
    setProfile(null);
    setPending([]);
    setCands({});
    setInvestigating(new Set());
    setSelected(null);
    setScan(null);
    setScripts({});
    setPhase(mode === "profile" ? "Profile" : mode === "discover" ? "Discover" : "Measure");

    try {
      const res = await fetch("/api/scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode, input: input.trim(), platform: isHandle ? platform : undefined, geo, investigateTop: 4 }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error ?? `Request failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            handleEvent(JSON.parse(line) as ScanEvent);
          } catch {
            /* partial/garbled line */
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message || "Scan failed");
    } finally {
      setRunning(false);
      loadHistory();
    }
  };

  const runScript = async (term: string) => {
    if (scripts[term]?.running) return;
    const update = (fn: (s: ScriptState) => ScriptState) => setScripts((all) => ({ ...all, [term]: fn(all[term] ?? { running: true, logs: [] }) }));
    setScripts((all) => ({ ...all, [term]: { running: true, logs: [] } }));
    try {
      const res = await fetch("/api/script", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topic: term, scanId: scan?.id, geo }),
      });
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error ?? `Request failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let e: ScriptEvent;
          try {
            e = JSON.parse(line) as ScriptEvent;
          } catch {
            continue;
          }
          if (e.type === "status" && e.message) update((s) => ({ ...s, logs: [...s.logs, e.message] }));
          else if (e.type === "done") {
            update((s) => ({ ...s, running: false, result: e.script, error: undefined }));
            setCands((c) => (c[term] ? { ...c, [term]: { ...c[term], script: e.script } } : c));
          } else if (e.type === "error") update((s) => ({ ...s, running: false, error: e.message }));
        }
      }
      update((s) => (s.running ? { ...s, running: false, error: s.result ? undefined : "The script stream ended unexpectedly — try again." } : s));
    } catch (e) {
      update((s) => ({ ...s, running: false, error: (e as Error).message || "Script failed" }));
    }
  };

  const openScan = async (id: string) => {
    if (running) return;
    try {
      const r = await fetch(`/api/scans/${id}`, { cache: "no-store" });
      if (!r.ok) throw new Error("Scan not found");
      const s = (await r.json()) as ScanResult;
      setScan(s);
      setScripts({});
      setCands(Object.fromEntries(s.candidates.map((c) => [c.term, c])));
      setProfile(s.profile ?? null);
      setPending([]);
      setSelected(s.candidates[0]?.term ?? null);
      setLogs([]);
      setPhase("Done");
      setError(null);
      setMode(s.mode as Mode);
      setInput(s.input);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const ranked = useMemo(() => {
    if (scan) return scan.candidates.map((c) => cands[c.term] ?? c);
    return Object.values(cands).sort((a, b) => b.score.total - a.score.total);
  }, [cands, scan]);
  const current = selected ? cands[selected] : null;
  const phases = mode === "profile" ? PHASES : PHASES.filter((p) => p !== "Profile" && (mode !== "track" || p !== "Discover"));
  const phaseIdx = phase ? phases.indexOf(phase as never) : -1;

  return (
    <div className="mx-auto max-w-[1400px] px-4 pb-24 sm:px-6">
      {/* header */}
      <header className="flex flex-wrap items-center justify-between gap-4 py-6">
        <div className="flex items-center gap-3">
          <HawkMark />
          <div>
            <div className="text-xl font-semibold tracking-tight">TrendHawk</div>
            <div className="text-xs text-mute">Breakout topics for creators — before your feed catches on</div>
          </div>
        </div>
        {status && (
          <div className="flex flex-wrap gap-2 text-[11px]">
            <Chip ok={status.scrapingdog} label="Scrapingdog" />
            <Chip ok={!!status.llm} label={status.llm ? `AI · ${status.llm}` : "AI off"} />
            {status.telegram && <Chip ok label="Telegram alerts" />}
          </div>
        )}
      </header>

      {/* hero + input */}
      <section className="rounded-3xl border border-line bg-panel/80 p-5 sm:p-7">
        <h1 className="max-w-3xl text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">
          What should you post <span className="text-hawk">next</span>?
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-mute">
          TrendHawk scans YouTube, TikTok, Instagram, X, Reddit, Google and the news for topics that are suddenly accelerating — then an AI agent digs in and hands you ready-to-film ideas.
        </p>

        <div className="mt-6 inline-flex rounded-xl border border-line bg-ink p-1" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={mode === t.id}
              onClick={() => !running && setMode(t.id)}
              className={`rounded-lg px-3.5 py-1.5 text-sm transition ${mode === t.id ? "bg-hawk font-semibold text-ink" : "text-mute hover:text-text"}`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <form
          className="mt-4 flex flex-col gap-3 lg:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={tab.placeholder}
            disabled={running}
            className="min-w-0 flex-1 rounded-xl border border-line bg-ink px-4 py-3 text-base outline-none placeholder:text-mute/60 focus:border-hawk/60 disabled:opacity-60"
            aria-label={tab.label}
          />
          {isHandle && (
            <select value={platform} onChange={(e) => setPlatform(e.target.value)} disabled={running} className="rounded-xl border border-line bg-ink px-3 py-3 text-sm" aria-label="Platform">
              <option value="instagram">Instagram</option>
              <option value="tiktok">TikTok</option>
              <option value="youtube">YouTube</option>
              <option value="x">X</option>
            </select>
          )}
          <select value={geo} onChange={(e) => setGeo(e.target.value)} disabled={running} className="rounded-xl border border-line bg-ink px-3 py-3 text-sm" aria-label="Country">
            {COUNTRIES.map(([code, name]) => (
              <option key={code} value={code}>{name}</option>
            ))}
          </select>
          {running ? (
            <button type="button" onClick={() => abortRef.current?.abort()} className="rounded-xl border border-line px-6 py-3 text-sm font-semibold text-mute hover:text-text">
              Stop
            </button>
          ) : (
            <button type="submit" className="rounded-xl bg-hawk px-6 py-3 text-sm font-semibold text-ink transition hover:brightness-110">
              {mode === "profile" ? "Analyse & find trends" : mode === "discover" ? "Find breakout topics" : "Check topics"}
            </button>
          )}
        </form>
        <p className="mt-2 text-xs text-mute">{tab.help}</p>
        {error && <div className="mt-4 rounded-xl border border-rose/40 bg-rose/10 px-4 py-3 text-sm text-rose">{error}</div>}
      </section>

      {/* progress + live feed */}
      {(running || logs.length > 0) && (
        <section className="mt-6 grid gap-4 lg:grid-cols-[280px_1fr]">
          <div className="rounded-2xl border border-line bg-panel p-5">
            <div className="flex items-center gap-3">
              <Radar active={running} />
              <div>
                <div className="text-sm font-semibold">{running ? "Scanning…" : scan ? "Scan complete" : "Stopped"}</div>
                <div className="text-xs text-mute">{scan ? `${Math.round(scan.durationMs / 1000)}s · ${scan.apiCalls} live API calls` : "live data, nothing simulated"}</div>
              </div>
            </div>
            <ol className="mt-5 space-y-2">
              {phases.map((p, i) => (
                <li key={p} className="flex items-center gap-2 text-sm">
                  <span className={`h-2 w-2 rounded-full ${i < phaseIdx || phase === "Done" ? "bg-hawk" : i === phaseIdx ? "animate-pulse bg-ember" : "bg-line"}`} />
                  <span className={i <= phaseIdx ? "text-text" : "text-mute"}>{p}</span>
                </li>
              ))}
            </ol>
          </div>
          <div ref={logBox} className="scrollbar-thin h-48 overflow-y-auto rounded-2xl border border-line bg-ink p-4 font-mono text-xs leading-relaxed">
            {logs.map((l) => (
              <div key={l.id} className={l.level === "warn" ? "text-ember/90" : l.level === "error" ? "text-rose" : l.level === "agent" ? "text-sky" : "text-text/70"}>
                <span className="text-mute">›</span> {l.text}
              </div>
            ))}
            {running && <div className="animate-pulse text-hawk">▍</div>}
          </div>
        </section>
      )}

      {/* creator profile */}
      {profile && <ProfileCard p={profile} />}

      {/* results */}
      {(ranked.length > 0 || pending.length > 0) && (
        <section className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold tracking-[0.14em] text-mute uppercase">Topics {scan ? "· ranked" : "· live"}</h2>
              <span className="text-xs text-mute">{ranked.length} measured</span>
            </div>
            {ranked.map((c, i) => (
              <TopicCard key={c.term} c={c} rank={i + 1} active={selected === c.term} investigating={investigating.has(c.term)} onSelect={() => setSelected(c.term)} />
            ))}
            {pending.map((t) => (
              <div key={t} className="animate-pulse rounded-2xl border border-dashed border-line p-4 text-sm text-mute">
                measuring <span className="text-text capitalize">{t}</span> across 7 platforms…
              </div>
            ))}
          </div>
          <div className="lg:sticky lg:top-4 lg:self-start">
            <div className="scrollbar-thin rounded-2xl border border-line bg-panel p-5 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
              {current ? (
                <BriefPanel c={current} investigating={investigating.has(current.term)} script={scripts[current.term]} onWriteScript={() => void runScript(current.term)} />
              ) : (
                <div className="py-16 text-center text-sm text-mute">Pick a topic to see the brief, video ideas and evidence.</div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* history */}
      {!running && history.length > 0 && (
        <section className="mt-10">
          <h2 className="mb-3 text-sm font-semibold tracking-[0.14em] text-mute uppercase">Recent scans</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {history.map((h) => (
              <button key={h.id} onClick={() => openScan(h.id)} className="rounded-2xl border border-line bg-panel p-4 text-left transition hover:border-hawk/40">
                <div className="flex items-center justify-between text-xs text-mute">
                  <span>{h.mode === "profile" ? "Profile" : h.mode === "track" ? "Tracked" : "Niche"} · {h.geo}</span>
                  <span>{new Date(h.createdAt).toLocaleString()}</span>
                </div>
                <div className="mt-1 truncate font-medium">{h.input || "Everything"}</div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {h.top.map((t) => (
                    <span key={t.term} className="rounded-md bg-white/5 px-2 py-0.5 text-xs capitalize">
                      {t.term} <span className="font-mono text-hawk">{t.score}</span>
                    </span>
                  ))}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Chip({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${ok ? "border-hawk/30 text-text/80" : "border-rose/40 text-rose"}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${ok ? "bg-hawk" : "bg-rose"}`} />
      {label}
    </span>
  );
}

function Radar({ active }: { active: boolean }) {
  return (
    <svg viewBox="0 0 48 48" className="h-12 w-12" aria-hidden>
      <circle cx="24" cy="24" r="22" fill="none" stroke="var(--color-line)" />
      <circle cx="24" cy="24" r="14" fill="none" stroke="var(--color-line)" />
      <circle cx="24" cy="24" r="6" fill="none" stroke="var(--color-line)" />
      {active && (
        <g className="radar-sweep">
          <path d="M24 24 L24 2 A22 22 0 0 1 43 13 Z" fill="var(--color-hawk)" opacity="0.25" />
        </g>
      )}
      <circle cx="24" cy="24" r="2" fill="var(--color-hawk)" />
    </svg>
  );
}

function ProfileCard({ p }: { p: CreatorProfile }) {
  return (
    <section className="rise mt-6 rounded-2xl border border-line bg-panel p-5">
      <div className="flex flex-wrap items-start gap-4">
        {p.avatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.avatar} alt="" referrerPolicy="no-referrer" className="h-16 w-16 rounded-full border border-line object-cover" />
        ) : (
          <div className="flex h-16 w-16 items-center justify-center rounded-full border border-line text-xl">{p.name[0]}</div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <a href={p.url} target="_blank" rel="noreferrer noopener" className="text-lg font-semibold hover:text-hawk">{p.name}</a>
            <span className="text-sm text-mute">@{p.handle.replace(/^@/, "")} · {p.platform === "x" ? "X" : p.platform[0].toUpperCase() + p.platform.slice(1)}</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-sm text-mute">
            <span><span className="font-mono text-text">{fmtNum(p.followers)}</span> followers</span>
            <span><span className="font-mono text-text">{p.posts.length}</span> recent posts analysed</span>
            {p.postsPerWeek !== undefined && <span><span className="font-mono text-text">{p.postsPerWeek}</span> posts/week</span>}
          </div>
          {p.bio && <p className="mt-2 line-clamp-2 text-sm text-text/75">{p.bio}</p>}
        </div>
        <div className="w-full space-y-2 text-sm lg:w-[420px]">
          <div>
            <span className="text-xs tracking-[0.14em] text-mute uppercase">Niche</span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <span className="rounded-md bg-hawk px-2 py-0.5 font-semibold text-ink">{p.niche}</span>
              {p.subNiches.map((s) => (
                <span key={s} className="rounded-md border border-line px-2 py-0.5">{s}</span>
              ))}
            </div>
          </div>
          {p.style && <p className="text-text/75"><span className="text-mute">Style:</span> {p.style}</p>}
          {p.audience && <p className="text-text/75"><span className="text-mute">Audience:</span> {p.audience}</p>}
        </div>
      </div>
    </section>
  );
}
