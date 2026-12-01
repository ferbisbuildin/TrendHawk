import { runScan, type ScanRequest } from "@/lib/pipeline";
import { clientKey, limitFromEnv, rateLimit } from "@/lib/ratelimit";
import type { ScanEvent } from "@/lib/types";

export const maxDuration = 300;

/**
 * Streams scan progress as newline-delimited JSON (one ScanEvent per line).
 * Body: { mode: "discover" | "track" | "profile", input, platform?, geo?, investigateTop? }
 *  - discover: input = niche ("" scans everything that's breaking out)
 *  - track:    input = comma-separated topics
 *  - profile:  input = profile URL, or a handle + platform
 */
export async function POST(request: Request) {
  const rl = rateLimit(`scan:${clientKey(request)}`, limitFromEnv("SCAN_LIMIT_PER_HOUR", 12), 3_600_000);
  if (!rl.ok) return Response.json({ error: `Too many scans — try again in ${Math.ceil(rl.retryAfterSec / 60)} min.` }, { status: 429, headers: { "retry-after": String(rl.retryAfterSec) } });
  let body: Partial<ScanRequest>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const mode: ScanRequest["mode"] = body.mode === "track" || body.mode === "profile" ? body.mode : "discover";
  const input = String(body.input ?? "").trim().slice(0, 300);
  if (!input && mode !== "discover") {
    return Response.json({ error: mode === "track" ? "Enter at least one topic." : "Enter a profile link or handle." }, { status: 400 });
  }
  const req: ScanRequest = {
    mode,
    input,
    platform: typeof body.platform === "string" ? body.platform : undefined,
    geo: /^[A-Za-z]{2}$/.test(String(body.geo ?? "")) ? String(body.geo).toUpperCase() : "US",
    investigateTop: Math.max(1, Math.min(Number(body.investigateTop) || 4, 6)),
  };

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const send = (e: ScanEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {
          open = false; // client went away; keep the scan running so it's saved to history
        }
      };
      // Keep-alive so proxies don't drop a quiet connection during long LLM steps.
      const ping = setInterval(() => send({ type: "status", phase: "score", message: "", level: "info" }), 15_000);
      try {
        const scan = await runScan(req, send);
        send({ type: "done", scan });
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
