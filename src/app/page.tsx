"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BriefPanel } from "@/components/BriefPanel";
import type { ScriptState } from "@/components/ScriptPanel";
import { TopicCard } from "@/components/TopicCard";
import { LogoMark, fmtNum } from "@/components/ui";
import type { CreatorProfile } from "@/lib/profile";
import type { ScriptResult } from "@/lib/script";
import type { ScanEvent, ScanResult, TrendCandidate } from "@/lib/types";

type Mode = "profile" | "discover" | "track";
type View = "landing" | "results";
type Sheet = null | "menu" | "how" | "history";
type ScriptEvent = { type: "status"; message: string } | { type: "done"; script: ScriptResult } | { type: "error"; message: string };
type LogLine = { id: number; text: string; level: "info" | "warn" | "agent" | "error" };
interface ScanSummary { id: string; createdAt: string; mode: Mode; input: string; geo: string; top: { term: string; score: number; stage: string }[] }

const VIDEO_SRC = "https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260809_012548_ef22562c-c0ae-4816-ad9d-f8922af4e6a7.mp4";

const MODES: { id: Mode; label: string; icon: string; placeholder: string; help: string; cta: string }[] = [
  { id: "profile", label: "My profile", icon: "fa-solid fa-user", placeholder: "instagram.com/you · tiktok.com/@you · youtube.com/@you", help: "We read your recent posts, learn your niche and style, then find trends that fit you.", cta: "Find my trends" },
  { id: "discover", label: "Niche", icon: "fa-solid fa-magnifying-glass", placeholder: "gaming, AI tools, skincare… or leave blank for everything", help: "Find what's suddenly blowing up in a niche this week.", cta: "Find trends" },
  { id: "track", label: "Track topics", icon: "fa-solid fa-crosshairs", placeholder: "gta 6 clipping, smart rings", help: "Check specific topics you're considering (comma-separated).", cta: "Check topics" },
];

const COUNTRIES = [["US", "US"], ["IN", "India"], ["GB", "UK"], ["CA", "Canada"], ["AU", "Australia"], ["DE", "Germany"], ["BR", "Brazil"], ["PH", "Philippines"]] as const;

const STATS = [
  { icon: "<", target: 90, suffix: "s", decimals: 0, label: "Full Scan Time" },
  { icon: "#", target: 7, suffix: "", decimals: 0, label: "Platforms Tracked" },
  { icon: "*", target: 16, suffix: "", decimals: 0, label: "Live Data Sources" },
  { icon: "%", target: 48, suffix: "", decimals: 0, label: "Comments Read Per Script" },
];

const PHASES = ["Profile", "Discover", "Measure", "Investigate", "Done"] as const;

const HOW_STEPS = [
  { n: "01", t: "Discover", d: "We sweep this week's YouTube uploads, TikTok, Instagram, X and Reddit posts, news and Google's AI answers to find topics that are suddenly appearing." },
  { n: "02", t: "Measure", d: "Every topic is checked live on 7 platforms: is it accelerating, is anyone watching, and is there still room for a new creator?" },
  { n: "03", t: "Investigate", d: "An AI agent digs deeper with live searches and writes a brief: why it's trending, how soon to post, and video ideas with hooks." },
  { n: "04", t: "Script", d: "One click studies the top videos' hooks and most-liked comments, then writes a ready-to-shoot script built on what's working." },
];

/** Count-up number for the stats footer (easeOutCubic, starts when visible). */
function CountUp({ target, decimals, suffix, delay, duration }: { target: number; decimals: number; suffix: string; delay: number; duration: number }) {
  const [v, setV] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        io.disconnect();
        timer = setTimeout(() => {
          const t0 = performance.now();
          const tick = (now: number) => {
            const p = Math.min(1, (now - t0) / duration);
            setV(target * (1 - Math.pow(1 - p, 3)));
            if (p < 1) raf = requestAnimationFrame(tick);
          };
          raf = requestAnimationFrame(tick);
        }, delay);
      },
      { threshold: 0.25 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
      if (timer) clearTimeout(timer);
    };
  }, [target, delay, duration]);
  return (
    <div ref={ref} className="stat-value">
      {v.toFixed(decimals)}
      {suffix}
    </div>
  );
}

function Radar({ active }: { active: boolean }) {
  return (
    <svg viewBox="0 0 48 48" className="h-12 w-12" aria-hidden>
      <circle cx="24" cy="24" r="22" fill="none" stroke="rgba(255,255,255,0.15)" />
      <circle cx="24" cy="24" r="14" fill="none" stroke="rgba(255,255,255,0.15)" />
      <circle cx="24" cy="24" r="6" fill="none" stroke="rgba(255,255,255,0.15)" />
      {active && (
        <g className="radar-sweep">
          <path d="M24 24 L24 2 A22 22 0 0 1 43 13 Z" fill="#fff" opacity="0.22" />
        </g>
      )}
      <circle cx="24" cy="24" r="2" fill="#fff" />
    </svg>
  );
}

export default function Home() {
  const [view, setView] = useState<View>("landing");
  const [sheet, setSheet] = useState<Sheet>(null);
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
  const [history, setHistory] = useState<ScanSummary[]>([]);
  const [scripts, setScripts] = useState<Record<string, ScriptState>>({});
  const logId = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const logBox = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const tab = MODES.find((t) => t.id === mode)!;
  const isHandle = mode === "profile" && input.trim() !== "" && !/[./]/.test(input.trim());

  const loadHistory = useCallback(() => {
    fetch("/api/scans", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ scans?: ScanSummary[] }>)
      .then((j) => setHistory(j.scans ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/api/scans", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ scans?: ScanSummary[] }>)
      .then((j) => setHistory(j.scans ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    logBox.current?.scrollTo({ top: logBox.current.scrollHeight, behavior: "smooth" });
  }, [logs]);

  // Sheets: close on Escape and when resizing past the mobile breakpoint.
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setSheet(null);
    const onResize = () => sheet === "menu" && window.innerWidth > 720 && setSheet(null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    document.body.classList.add("menu-open");
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      document.body.classList.remove("menu-open");
    };
  }, [sheet]);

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
      inputRef.current?.focus();
      return;
    }
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setView("results");
    setSheet(null);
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
    window.scrollTo({ top: 0 });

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
      setView("results");
      setSheet(null);
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const goHome = () => {
    if (running) abortRef.current?.abort();
    setView("landing");
    setSheet(null);
    setError(null);
  };

  const ranked = useMemo(() => {
    if (scan) return scan.candidates.map((c) => cands[c.term] ?? c);
    return Object.values(cands).sort((a, b) => b.score.total - a.score.total);
  }, [cands, scan]);
  const current = selected ? cands[selected] : null;
  const phases = mode === "profile" ? PHASES : PHASES.filter((p) => p !== "Profile" && (mode !== "track" || p !== "Discover"));
  const phaseIdx = phase ? phases.indexOf(phase as never) : -1;

  const navItems: { id: string; label: string; onClick: () => void; active: boolean }[] = [
    { id: "home", label: "Home", onClick: goHome, active: view === "landing" && sheet !== "how" && sheet !== "history" },
    { id: "how", label: "How it works", onClick: () => setSheet("how"), active: sheet === "how" },
    { id: "history", label: "History", onClick: () => setSheet("history"), active: sheet === "history" },
    ...(scan || running ? [{ id: "results", label: "Results", onClick: () => { setView("results"); setSheet(null); }, active: view === "results" && !sheet }] : []),
  ];

  const composer = (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <div className="modes" role="tablist" aria-label="Scan mode">
        {MODES.map((m) => (
          <button key={m.id} type="button" role="tab" aria-selected={mode === m.id} className={`mode ${mode === m.id ? "on" : ""}`} onClick={() => !running && setMode(m.id)}>
            {m.label}
          </button>
        ))}
      </div>
      <div className="composer-row">
        <label className="field">
          <i className={tab.icon} aria-hidden />
          <input ref={inputRef} value={input} onChange={(e) => setInput(e.target.value)} placeholder={tab.placeholder} disabled={running} aria-label={tab.label} />
          {isHandle && (
            <select value={platform} onChange={(e) => setPlatform(e.target.value)} disabled={running} aria-label="Platform">
              <option value="instagram">Instagram</option>
              <option value="tiktok">TikTok</option>
              <option value="youtube">YouTube</option>
              <option value="x">X</option>
            </select>
          )}
          <select value={geo} onChange={(e) => setGeo(e.target.value)} disabled={running} aria-label="Country">
            {COUNTRIES.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {running ? (
          <button type="button" className="cta" onClick={() => abortRef.current?.abort()}>
            Stop
          </button>
        ) : (
          <button type="submit" className="cta">
            {tab.cta}
          </button>
        )}
      </div>
      <p className="hint">{tab.help}</p>
    </form>
  );

  const header = (
    <header className="header" style={sheet ? { zIndex: 45 } : undefined}>
      <button type="button" className="logo" onClick={goHome} aria-label="TrendHawk home" title="TrendHawk — Discover Tomorrow's Trends, Today">
        <LogoMark />
      </button>
      <nav className="nav" aria-label="Main">
        {navItems.map((n) => (
          <button key={n.id} type="button" className={n.active ? "active" : ""} onClick={n.onClick}>
            {n.label}
          </button>
        ))}
      </nav>
      <button
        type="button"
        className="pill-dark"
        onClick={() => {
          if (view === "landing") inputRef.current?.focus();
          else goHome();
        }}
      >
        {view === "landing" ? "Start scanning" : "New scan"}
      </button>
      <button type="button" className="burger" aria-label={sheet ? "Close" : "Menu"} aria-expanded={sheet !== null} onClick={() => setSheet(sheet ? null : "menu")}>
        <span />
        <span />
        <span />
      </button>
    </header>
  );

  return (
    <div className={`th ${view}`}>
      <div className="bg" aria-hidden>
        <video className="bg-video" autoPlay muted loop playsInline>
          <source src={VIDEO_SRC} type="video/mp4" />
        </video>
        <div className="bg-dim" />
      </div>

      {view === "landing" ? (
        <div className="page">
          {header}
          <main className="hero">
            <div className="trust anim" style={{ ["--d" as string]: "0.05s" }}>
              <div className="trust-av">
                <span>
                  <i className="fa-brands fa-youtube" aria-hidden />
                </span>
              </div>
              <div className="trust-av">
                <span>
                  <i className="fa-brands fa-tiktok" aria-hidden />
                </span>
              </div>
              <div className="trust-av">
                <span>
                  <i className="fa-brands fa-instagram" aria-hidden />
                </span>
              </div>
              <div className="trust-pill">Tracking 7 platforms live</div>
            </div>
            <h1 className="headline anim-none">
              <span>Catch The Trend</span>
              <span>Before It Peaks</span>
            </h1>
            <p className="subhead anim" style={{ ["--d" as string]: "0.28s" }}>
              Spot topics taking off on YouTube, TikTok, Instagram, X and Reddit — and get the hook, the angle and a ready-to-shoot script.
            </p>
            <div className="anim-pulse w-full" style={{ ["--d" as string]: "0.4s" }}>
              {composer}
              {error && <div className="error-pill">{error}</div>}
            </div>
          </main>
          <footer className="stats">
            {STATS.map((s, i) => (
              <div key={s.label} className="anim" style={{ ["--d" as string]: `${0.5 + i * 0.08}s` }}>
                <div className="stat-icon">{s.icon}</div>
                <CountUp target={s.target} decimals={s.decimals} suffix={s.suffix} delay={480 + i * 90} duration={1500 + i * 80} />
                <div className="stat-label">{s.label}</div>
              </div>
            ))}
          </footer>
        </div>
      ) : (
        <div className="app">
          {header}
          <div className="app-body">
            {/* compact composer + progress */}
            <section className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
              <div className="glass p-5">
                <div className="font-display text-2xl leading-none">{scan || running ? (running ? "Scanning…" : "Results") : "New scan"}</div>
                <p className="mt-1 text-sm text-mute">{scan ? `${scan.input || "Everything"} · ${scan.geo} · ${new Date(scan.createdAt).toLocaleString()}` : tab.help}</p>
                <div className="[&_.composer]:mt-4 [&_.composer]:max-w-none [&_.hint]:hidden [&_.modes]:justify-start">{composer}</div>
                {error && <div className="error-pill">{error}</div>}
              </div>
              <div className="glass flex gap-5 p-5">
                <div className="shrink-0">
                  <Radar active={running} />
                  <ol className="mt-4 space-y-2">
                    {phases.map((p, i) => (
                      <li key={p} className="flex items-center gap-2 text-sm">
                        <span className={`h-2 w-2 rounded-full ${i < phaseIdx || phase === "Done" ? "bg-white" : i === phaseIdx ? "animate-pulse bg-ember" : "bg-white/15"}`} />
                        <span className={i <= phaseIdx ? "text-text" : "text-mute"}>{p}</span>
                      </li>
                    ))}
                  </ol>
                </div>
                <div ref={logBox} className="scrollbar-thin h-52 min-w-0 flex-1 overflow-y-auto font-mono text-[11.5px] leading-relaxed">
                  {logs.length === 0 && <div className="text-mute">{scan ? `${ranked.length} topics · ${Math.round(scan.durationMs / 1000)}s` : "Waiting for the scan to start…"}</div>}
                  {logs.map((l) => (
                    <div key={l.id} className={l.level === "warn" ? "text-ember/90" : l.level === "error" ? "text-rose" : l.level === "agent" ? "text-sky" : "text-text/70"}>
                      <span className="text-mute">›</span> {l.text}
                    </div>
                  ))}
                  {running && <div className="animate-pulse text-white">▍</div>}
                </div>
              </div>
            </section>

            {profile && <ProfileCard p={profile} />}

            {(ranked.length > 0 || pending.length > 0) && (
              <section className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
                <div className="space-y-3">
                  <div className="flex items-baseline justify-between px-1">
                    <h2 className="font-display text-xl">Topics</h2>
                    <span className="text-xs text-mute">{ranked.length} measured{scan ? " · ranked" : " · live"}</span>
                  </div>
                  {ranked.map((c, i) => (
                    <TopicCard key={c.term} c={c} rank={i + 1} active={selected === c.term} investigating={investigating.has(c.term)} onSelect={() => setSelected(c.term)} />
                  ))}
                  {pending.map((t) => (
                    <div key={t} className="glass animate-pulse p-4 text-sm text-mute">
                      measuring <span className="text-text capitalize">{t}</span> across 7 platforms…
                    </div>
                  ))}
                </div>
                <div className="lg:sticky lg:top-4 lg:self-start">
                  <div className="glass scrollbar-thin p-5 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
                    {current ? (
                      <BriefPanel c={current} investigating={investigating.has(current.term)} script={scripts[current.term]} onWriteScript={() => void runScript(current.term)} />
                    ) : (
                      <div className="py-16 text-center text-sm text-mute">Pick a topic to see the brief, video ideas and evidence.</div>
                    )}
                  </div>
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      {/* sheets */}
      {sheet && <div className="overlay" onClick={() => setSheet(null)} />}
      {sheet === "menu" && (
        <div className="sheet" role="dialog" aria-label="Menu">
          <div className="sheet-links">
            {navItems.map((n, i) => (
              <button key={n.id} type="button" className={n.active ? "active" : ""} style={{ animationDelay: `${0.05 + i * 0.05}s` }} onClick={() => { n.onClick(); if (n.id === "home" || n.id === "results") setSheet(null); }}>
                {n.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="sheet-signin"
            onClick={() => {
              setSheet(null);
              if (view === "landing") setTimeout(() => inputRef.current?.focus(), 50);
              else goHome();
            }}
          >
            {view === "landing" ? "Start scanning" : "New scan"}
          </button>
        </div>
      )}
      {sheet === "how" && (
        <div className="sheet" role="dialog" aria-label="How it works">
          <div className="mb-3 text-center font-display text-3xl">How it works</div>
          <ol className="space-y-3">
            {HOW_STEPS.map((s) => (
              <li key={s.n} className="flex gap-4 rounded-2xl bg-black/[0.04] p-4">
                <span className="font-display text-2xl leading-none">{s.n}</span>
                <div>
                  <div className="font-semibold">{s.t}</div>
                  <p className="mt-0.5 text-sm text-black/60">{s.d}</p>
                </div>
              </li>
            ))}
          </ol>
          <button type="button" className="sheet-signin" onClick={() => { setSheet(null); setView("landing"); setTimeout(() => inputRef.current?.focus(), 50); }}>
            Try it now
          </button>
        </div>
      )}
      {sheet === "history" && (
        <div className="sheet" role="dialog" aria-label="Scan history">
          <div className="mb-3 text-center font-display text-3xl">History</div>
          {history.length === 0 ? (
            <p className="py-6 text-center text-sm text-black/50">No scans yet — run your first one.</p>
          ) : (
            <ul className="space-y-2">
              {history.map((h) => (
                <li key={h.id}>
                  <button type="button" onClick={() => void openScan(h.id)} className="w-full rounded-2xl bg-black/[0.04] p-3 text-left transition hover:bg-black/[0.08]">
                    <div className="flex items-center justify-between text-xs text-black/50">
                      <span>
                        {h.mode === "profile" ? "Profile" : h.mode === "track" ? "Tracked" : "Niche"} · {h.geo}
                      </span>
                      <span>{new Date(h.createdAt).toLocaleString()}</span>
                    </div>
                    <div className="mt-0.5 truncate font-medium">{h.input || "Everything"}</div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {h.top.map((t) => (
                        <span key={t.term} className="rounded-full bg-black/[0.06] px-2 py-0.5 text-xs capitalize">
                          {t.term} <b className="font-semibold">{t.score}</b>
                        </span>
                      ))}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function ProfileCard({ p }: { p: CreatorProfile }) {
  return (
    <section className="glass rise mt-6 p-5">
      <div className="flex flex-wrap items-start gap-4">
        {p.avatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.avatar} alt="" referrerPolicy="no-referrer" className="h-16 w-16 rounded-full border border-white/20 object-cover" />
        ) : (
          <div className="flex h-16 w-16 items-center justify-center rounded-full border border-white/20 text-xl">{p.name[0]}</div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <a href={p.url} target="_blank" rel="noreferrer noopener" className="text-lg font-semibold hover:underline">
              {p.name}
            </a>
            <span className="text-sm text-mute">
              @{p.handle.replace(/^@/, "")} · {p.platform === "x" ? "X" : p.platform[0].toUpperCase() + p.platform.slice(1)}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-sm text-mute">
            <span>
              <span className="font-display text-base text-text">{fmtNum(p.followers)}</span> followers
            </span>
            <span>
              <span className="font-display text-base text-text">{p.posts.length}</span> recent posts analysed
            </span>
            {p.postsPerWeek !== undefined && (
              <span>
                <span className="font-display text-base text-text">{p.postsPerWeek}</span> posts/week
              </span>
            )}
          </div>
          {p.bio && <p className="mt-2 line-clamp-2 text-sm text-text/75">{p.bio}</p>}
        </div>
        <div className="w-full space-y-2 text-sm lg:w-[420px]">
          <div>
            <span className="text-xs tracking-[0.14em] text-mute uppercase">Niche</span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <span className="rounded-full bg-white px-2.5 py-0.5 font-semibold text-black">{p.niche}</span>
              {p.subNiches.map((s) => (
                <span key={s} className="rounded-full border border-white/20 px-2.5 py-0.5">
                  {s}
                </span>
              ))}
            </div>
          </div>
          {p.style && (
            <p className="text-text/75">
              <span className="text-mute">Style:</span> {p.style}
            </p>
          )}
          {p.audience && (
            <p className="text-text/75">
              <span className="text-mute">Audience:</span> {p.audience}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
