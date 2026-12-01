import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config";
import type { ScanResult } from "./types";

/**
 * Scan-history store. Uses Supabase (PostgREST, table `public.scans`) when
 * SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set, so history survives
 * serverless restarts; otherwise — or whenever Supabase fails — falls back to
 * JSON files under `config.dataDir`/scans.
 *
 * Row shape: { id, created_at, mode, input, geo, data } where `data` is the full
 * ScanResult plus a small `_top` summary so the history list can select
 * `top:data->_top` instead of downloading every full scan blob.
 */

export interface ScanSummary {
  id: string;
  createdAt: string;
  mode: ScanResult["mode"];
  input: string;
  geo: string;
  top: { term: string; score: number; stage: string }[];
}

const ID_RE = /^[a-z0-9-]{1,40}$/i;
const TIMEOUT_MS = 8_000;

const topOf = (s: ScanResult): ScanSummary["top"] =>
  (s.candidates ?? []).slice(0, 3).map((c) => ({ term: c.term, score: c.score.total, stage: c.score.stage }));

// ─── disk ────────────────────────────────────────────────────────────────────

const scansDir = () => path.join(config.dataDir, "scans");

async function diskSave(scan: ScanResult) {
  try {
    await fs.mkdir(scansDir(), { recursive: true });
    await fs.writeFile(path.join(scansDir(), `${scan.id}.json`), JSON.stringify(scan));
  } catch {
    /* history is best-effort */
  }
}

async function diskList(limit: number): Promise<ScanSummary[]> {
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
    .map((s) => ({ id: s.id, createdAt: s.createdAt, mode: s.mode, input: s.input, geo: s.geo, top: topOf(s) }));
}

async function diskGet(id: string): Promise<ScanResult | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(scansDir(), `${id}.json`), "utf8")) as ScanResult;
  } catch {
    return null;
  }
}

// ─── supabase ────────────────────────────────────────────────────────────────

export const supabaseEnabled = () => !!(config.supabaseUrl && config.supabaseKey);

const warned = new Set<string>();
function warnOnce(op: string, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  const key = `${op}:${msg}`;
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[store] Supabase ${op} failed (${msg}) — using local disk history`);
}

async function sb(pathAndQuery: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${pathAndQuery}`, {
    ...init,
    headers: {
      apikey: config.supabaseKey,
      Authorization: `Bearer ${config.supabaseKey}`,
      "Content-Type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 160).replace(/\s+/g, " ");
    throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  return res;
}

interface ListRow {
  id: string;
  created_at: string;
  mode: ScanResult["mode"];
  input: string | null;
  geo: string | null;
  top: ScanSummary["top"] | null;
}

// ─── public API ──────────────────────────────────────────────────────────────

export async function saveScan(scan: ScanResult): Promise<void> {
  if (supabaseEnabled()) {
    try {
      const row = { id: scan.id, created_at: scan.createdAt, mode: scan.mode, input: scan.input, geo: scan.geo, data: { ...scan, _top: topOf(scan) } };
      await sb("scans?on_conflict=id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(row),
      });
      return;
    } catch (e) {
      warnOnce("save", e);
    }
  }
  await diskSave(scan);
}

export async function listScans(limit = 20): Promise<ScanSummary[]> {
  const n = Math.max(1, Math.min(Math.floor(limit) || 20, 100));
  if (supabaseEnabled()) {
    try {
      const res = await sb(`scans?select=id,created_at,mode,input,geo,top:data->_top&order=created_at.desc&limit=${n}`);
      const rows = (await res.json()) as ListRow[];
      return rows.map((r) => ({
        id: r.id,
        createdAt: new Date(r.created_at).toISOString(),
        mode: r.mode,
        input: r.input ?? "",
        geo: r.geo ?? "",
        top: Array.isArray(r.top) ? r.top : [],
      }));
    } catch (e) {
      warnOnce("list", e);
    }
  }
  return diskList(n);
}

export async function getScan(id: string): Promise<ScanResult | null> {
  if (!ID_RE.test(id)) return null;
  if (supabaseEnabled()) {
    try {
      const res = await sb(`scans?select=data&id=eq.${encodeURIComponent(id)}&limit=1`);
      const rows = (await res.json()) as { data: ScanResult & { _top?: unknown } }[];
      if (rows[0]?.data) {
        const { _top: _ignored, ...scan } = rows[0].data;
        void _ignored;
        return scan;
      }
      // not in Supabase — may have been saved to disk during an outage
    } catch (e) {
      warnOnce("get", e);
    }
  }
  return diskGet(id);
}
