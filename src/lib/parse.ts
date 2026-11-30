/** Helpers to normalise the loosely-typed text fields scrapers return. */

const UNIT_DAYS: Record<string, number> = {
  s: 1 / 86400, sec: 1 / 86400, second: 1 / 86400,
  m: 1 / 1440, min: 1 / 1440, minute: 1 / 1440,
  h: 1 / 24, hr: 1 / 24, hour: 1 / 24,
  d: 1, day: 1,
  w: 7, wk: 7, week: 7,
  mo: 30, month: 30,
  y: 365, yr: 365, year: 365,
};

/**
 * Relative ages as returned by YouTube/Google:
 * "3 days ago", "Streamed 1 week ago", "4mo ago", "2w ago", "1d ago", "5h ago".
 */
export function relativeAgeDays(text?: string | null): number | undefined {
  if (!text) return undefined;
  const m = /(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mo|years?|yrs?|[smhdwy])\s+ago/i.exec(text);
  if (m) {
    const unit = m[2].toLowerCase();
    const days = UNIT_DAYS[unit] ?? UNIT_DAYS[unit.replace(/s$/, "")];
    if (days !== undefined) return Number(m[1]) * days;
  }
  if (/\byesterday\b/i.test(text)) return 1;
  if (/\b(just now|today)\b/i.test(text)) return 0;
  return undefined;
}

const MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec";

/** Absolute dates like "Nov 12, 2026", "12 Nov 2026" or ISO strings → age in days. */
export function absoluteAgeDays(text?: string | null, now = Date.now()): number | undefined {
  if (!text) return undefined;
  const iso = /\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?/.exec(text)?.[0];
  const mdy = new RegExp(`\\b(${MONTHS})[a-z]*\\.?\\s+\\d{1,2},?\\s+\\d{4}`, "i").exec(text)?.[0];
  const dmy = new RegExp(`\\b\\d{1,2}\\s+(${MONTHS})[a-z]*\\.?,?\\s+\\d{4}`, "i").exec(text)?.[0];
  const s = iso ?? mdy?.replace(/Sept/i, "Sep") ?? dmy?.replace(/Sept/i, "Sep");
  if (!s) return undefined;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return undefined;
  const age = (now - t) / 86400_000;
  return age < -2 ? undefined : Math.max(0, age);
}

export function ageDays(...texts: (string | null | undefined)[]): number | undefined {
  for (const t of texts) {
    const a = relativeAgeDays(t) ?? absoluteAgeDays(t);
    if (a !== undefined) return a;
  }
  return undefined;
}

/** "4,193 views", "1.2M views", "12K", 1400000 → number. */
export function parseCount(text?: string | number | null): number {
  if (typeof text === "number") return Number.isFinite(text) ? text : 0;
  if (!text) return 0;
  const m = /(\d[\d,]*(?:\.\d+)?)\s*([KMB])?/i.exec(text);
  if (!m) return 0;
  const n = Number.parseFloat(m[1].replace(/,/g, ""));
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] ?? "").toUpperCase()] ?? 1;
  return Number.isFinite(n) ? Math.round(n * mult) : 0;
}

/** Engagement mentioned in search snippets: "9.8M Likes, 34.2K Comments", "896.1K posts". */
export function snippetEngagement(text?: string | null): { likes: number; posts: number; comments: number } {
  const grab = (re: RegExp) => {
    const m = re.exec(text ?? "");
    return m ? parseCount(m[1]) : 0;
  };
  return {
    likes: grab(/(\d[\d.,]*\s*[KMB]?)\s+likes\b/i),
    comments: grab(/(\d[\d.,]*\s*[KMB]?)\s+comments\b/i),
    posts: grab(/(\d[\d.,]*\s*[KMB]?)\s+(?:posts|videos)\b/i),
  };
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Number.isFinite(x) ? x : lo));

/** Hostname from a URL or a Google "displayed_link" like "https://www.tiktok.com › @user". */
export function hostOf(url?: string | null): string {
  if (!url) return "";
  const m = /^(?:https?:\/\/)?([^/\s›]+)/i.exec(url.trim());
  return (m?.[1] ?? "").toLowerCase().replace(/^www\./, "");
}
