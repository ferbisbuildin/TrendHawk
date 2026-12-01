import { config } from "./config";
import type { ScanResult } from "./types";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Telegram Bot API sendMessage (HTML parse mode — safe for any topic text). Returns true when delivered. */
export async function sendTelegram(html: string): Promise<boolean> {
  if (!config.telegramToken || !config.telegramChat) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${config.telegramToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: config.telegramChat, text: html, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { description?: string };
      console.warn(`[telegram] send failed: HTTP ${res.status} ${body.description ?? ""}`);
      return false;
    }
    return true;
  } catch (e) {
    console.warn(`[telegram] send failed: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

/** Format a scan's top picks as a Telegram message. Exported for tests. */
export function formatScanAlert(scan: ScanResult, appUrl = process.env.APP_URL || "https://trendhawk-orcin.vercel.app"): string | null {
  const top = scan.candidates.filter((c) => c.score.stage !== "Saturated" && c.score.stage !== "Cooling" && c.brief?.verdict !== "skip").slice(0, 3);
  if (!top.length) return null;
  const who = scan.profile ? `for <b>${esc(scan.profile.name)}</b> (${esc(scan.profile.niche)})` : scan.input ? `in <b>${esc(scan.input)}</b>` : "right now";
  const lines = top.map((c, i) => {
    const b = c.brief;
    const idea = b?.contentIdeas[0];
    return [
      `${i + 1}. <b>${esc(c.term)}</b> — ${c.score.total}/100 · ${esc(c.score.stage)}${b?.verdict === "hot" ? " 🔥" : ""}`,
      b?.headline ? `   ${esc(b.headline)}` : "",
      b?.postWindow ? `   ⏱ ${esc(b.postWindow)}` : "",
      idea ? `   💡 ${esc(idea.title)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  });
  return `🦅 <b>TrendHawk</b> — breakout topics ${who} (${esc(scan.geo)})\n\n${lines.join("\n\n")}\n\n<a href="${esc(appUrl)}">Open TrendHawk</a>`;
}

/** Push the top breakout topics of a finished scan to Telegram. */
export async function notifyTelegram(scan: ScanResult): Promise<boolean> {
  const html = formatScanAlert(scan);
  return html ? sendTelegram(html) : false;
}
