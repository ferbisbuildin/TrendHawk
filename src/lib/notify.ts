import { config } from "./config";
import type { ScanResult } from "./types";

/** Push the top breakout topics to Telegram (optional). */
export async function notifyTelegram(scan: ScanResult) {
  if (!config.telegramToken || !config.telegramChat) return;
  const top = scan.candidates.filter((c) => c.score.stage !== "Saturated" && c.score.stage !== "Cooling").slice(0, 3);
  if (!top.length) return;
  const lines = top.map(
    (c, i) => `${i + 1}. *${c.term}* — ${c.score.total}/100 · ${c.score.stage}\n   ${c.brief?.headline ?? ""}\n   ⏱ ${c.brief?.postWindow ?? ""}`,
  );
  const text = `🦅 *TrendHawk* — breakout topics${scan.input ? ` in _${scan.input}_` : ""} (${scan.geo})\n\n${lines.join("\n\n")}`;
  await fetch(`https://api.telegram.org/bot${config.telegramToken}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: config.telegramChat, text, parse_mode: "Markdown" }),
    signal: AbortSignal.timeout(10_000),
  });
}
