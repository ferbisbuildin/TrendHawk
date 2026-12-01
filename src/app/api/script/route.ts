import { config } from "@/lib/config";
import { getScan, saveScan } from "@/lib/pipeline";
import { creatorContextOf } from "@/lib/profile";
import { writeScript, type ScriptResult } from "@/lib/script";
import { clientKey, limitFromEnv, rateLimit } from "@/lib/ratelimit";
import type { Ctx } from "@/lib/sources";

export const maxDuration = 300;

type ScriptEvent = { type: "status"; message: string; level?: "info" | "warn" } | { type: "done"; script: ScriptResult } | { type: "error"; message: string };

/**
 * POST { topic, scanId?, platform?, geo? } → NDJSON stream of ScriptEvents.
 * With scanId, the creator profile from that scan personalises the script and
 * the finished script is saved back into the scan.
 */
export async function POST(request: Request) {
  const rl = rateLimit(`script:${clientKey(request)}`, limitFromEnv("SCRIPT_LIMIT_PER_HOUR", 30), 3_600_000);
  if (!rl.ok) return Response.json({ error: `Too many scripts — try again in ${Math.ceil(rl.retryAfterSec / 60)} min.` }, { status: 429, headers: { "retry-after": String(rl.retryAfterSec) } });
  let body: { topic?: unknown; scanId?: unknown; platform?: unknown; geo?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const topic = String(body.topic ?? "").trim().slice(0, 120);
  if (!topic) return Response.json({ error: "topic is required" }, { status: 400 });
  if (!config.scrapingdogKeys.length) return Response.json({ error: "SCRAPINGDOG_API_KEY is not set" }, { status: 500 });
  const scanId = typeof body.scanId === "string" ? body.scanId : undefined;
  const platform = typeof body.platform === "string" ? body.platform.slice(0, 40) : undefined;
  const geo = /^[A-Za-z]{2}$/.test(String(body.geo ?? "")) ? String(body.geo).toUpperCase() : undefined;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const send = (e: ScriptEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {
          open = false;
        }
      };
      const ping = setInterval(() => send({ type: "status", message: "" }), 15_000);
      try {
        const scan = scanId ? await getScan(scanId) : null;
        const ctx: Ctx = {
          geo: geo ?? scan?.geo ?? "US",
          meter: { credits: 0, calls: 0, cacheHits: 0 },
          trendsOk: false,
          log: (message, level = "info") => send({ type: "status", message, level }),
        };
        const script = await writeScript(topic, ctx, {
          creator: scan?.profile ? creatorContextOf(scan.profile) : undefined,
          platform: platform ?? (scan?.profile ? { youtube: "YouTube", tiktok: "TikTok", instagram: "Instagram Reels", x: "X" }[scan.profile.platform] : undefined),
        });
        if (scan) {
          const c = scan.candidates.find((x) => x.term === topic);
          if (c) {
            c.script = script;
            await saveScan(scan);
          }
        }
        send({ type: "status", message: `Done — ${ctx.meter.calls} API calls (~${ctx.meter.credits} credits), ${ctx.meter.cacheHits} from cache` });
        send({ type: "done", script });
      } catch (e) {
        send({ type: "error", message: e instanceof Error ? e.message : String(e) });
      } finally {
        clearInterval(ping);
        if (open) controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
}
