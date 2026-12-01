/**
 * Provider-agnostic LLM access over the OpenAI-compatible Chat Completions API,
 * with automatic fallback across free providers (Groq, Cerebras, Gemini,
 * OpenRouter, or any custom endpoint) and across models within a provider.
 *
 * Free tiers get overloaded (503), rate-limited (429) or reject big requests
 * (413), so every call walks the provider/model list until one answers. Tool
 * histories are flattened to plain text when a conversation has to move to a
 * different provider, so agent runs survive a mid-run fallback.
 */
import OpenAI from "openai";
import { config, type LlmProviderConfig } from "./config";

interface ProviderState {
  cfg: LlmProviderConfig;
  client: OpenAI;
  models: string[] | null;
  coolUntil: number;
  dead: boolean;
}

const states: ProviderState[] = config.llmProviders.map((cfg) => ({
  cfg,
  client: new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseURL, maxRetries: 0, timeout: 75_000 }),
  models: null,
  coolUntil: 0,
  dead: false,
}));

export function llmEnabled() {
  return states.some((s) => !s.dead);
}

const BLOCK = /(image|tts|audio|embed|vision|guard|whisper|live|native|thinking-exp|nano|robotics|computer|learnlm|gemma|aqa|veo|imagen|lyria|banana|transcribe|search|deep-research|antigravity|omni|prompt-guard|safeguard|distil|compound|orpheus|allam)/i;

function rank(id: string): number {
  let s = 0;
  if (/flash/i.test(id)) s += 50;
  if (/gpt-oss-120b|llama-3\.3-70b|llama-4|kimi-k2|qwen-3-235b|deepseek/i.test(id)) s += 45;
  if (/pro/i.test(id)) s += 20;
  const v = /(\d+(?:\.\d+)?)/.exec(id.replace(/^[a-z/-]*?(gemini|llama|gpt-oss|qwen)-/i, ""));
  if (v) s += Math.min(Number(v[1]), 20);
  if (/preview|exp/i.test(id)) s -= 8;
  if (/lite/i.test(id)) s -= 12; // weaker but separate (often larger) free quota → good fallback
  if (/mini|small|8b|1b|3b/i.test(id)) s -= 30;
  return s;
}

/** Preferred models that the provider actually serves (falls back to its best-ranked models). */
async function modelsFor(st: ProviderState): Promise<string[]> {
  if (st.models) return st.models;
  let live: string[] = [];
  try {
    for await (const m of st.client.models.list()) live.push(m.id.replace(/^models\//, ""));
    live = live.filter((id) => !BLOCK.test(id));
    // OpenRouter lists paid models too — only ever use the free ones.
    if (st.cfg.name.startsWith("openrouter")) live = live.filter((id) => id.endsWith(":free"));
  } catch {
    live = [];
  }
  const preferred = st.cfg.models.filter((m) => (!live.length || live.includes(m)) && (!st.cfg.name.startsWith("openrouter") || m.endsWith(":free")));
  const ranked = live.filter((m) => !preferred.includes(m)).sort((a, b) => rank(b) - rank(a));
  st.models = [...preferred, ...ranked].slice(0, 6);
  if (!st.models.length) st.models = st.cfg.models.length ? st.cfg.models : st.cfg.name.startsWith("gemini") ? ["gemini-2.5-flash"] : [];
  return st.models;
}

export async function llmModel(): Promise<string> {
  for (const st of states) {
    if (st.dead) continue;
    const m = (await modelsFor(st))[0];
    if (m) return `${st.cfg.name} · ${m}`;
  }
  return "none";
}

export function llmProviderNames() {
  return states.filter((s) => !s.dead).map((s) => s.cfg.name);
}

export type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
export type ToolDef = OpenAI.Chat.Completions.ChatCompletionTool;

/** Where a conversation is running, so follow-up turns stay on the same model when possible. */
export interface ChatPin {
  provider: string;
  model: string;
}

/** Rewrite tool-call history as plain text so another provider can continue the conversation. */
function flattenTools(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m): ChatMessage => {
    if (m.role === "assistant" && m.tool_calls?.length) {
      const calls = m.tool_calls.map((c) => (c.type === "function" ? `${c.function.name}(${c.function.arguments})` : "")).join("; ");
      return { role: "assistant", content: `${typeof m.content === "string" ? m.content : ""}\n[I called tools: ${calls}]`.trim() };
    }
    if (m.role === "tool") return { role: "user", content: `[Tool result]\n${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}` };
    return m;
  });
}

function usesReasoningEffort(provider: string, model: string) {
  return provider.startsWith("gemini") || /gpt-oss/i.test(model);
}

/**
 * Free tiers rate-limit per model (e.g. Groq: tokens-per-minute per model), so
 * cooldowns are tracked per provider+model, honouring the server's retry-after.
 */
const modelCool = new Map<string, number>();
const coolKey = (p: string, m: string) => `${p}/${m}`;

// Keep concurrent LLM HTTP requests low so bursts don't blow through per-minute token limits.
// A slot is held only for the duration of one completions request — never across retry back-offs.
const MAX_INFLIGHT = 2;
/** How long a request may queue for a free slot before failing cleanly. */
export const MAX_QUEUE_WAIT_MS = 60_000;
let inflight = 0;
const waiters: { wake: () => void }[] = [];

export class LlmQueueTimeoutError extends Error {
  constructor() {
    super("AI is busy with other requests right now — timed out waiting for a free slot");
    this.name = "LlmQueueTimeoutError";
  }
}

async function acquireSlot(maxWaitMs: number): Promise<void> {
  if (inflight < MAX_INFLIGHT && !waiters.length) {
    inflight++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const w = {
      wake: () => {
        clearTimeout(timer);
        resolve();
      },
    };
    const timer = setTimeout(() => {
      const i = waiters.indexOf(w);
      if (i >= 0) waiters.splice(i, 1);
      reject(new LlmQueueTimeoutError());
    }, maxWaitMs);
    waiters.push(w);
  });
  // The releasing holder handed its slot straight to us, so `inflight` is already counted.
}

function releaseSlot() {
  const next = waiters.shift();
  if (next) next.wake();
  else inflight--;
}

/** Run `fn` while holding one of the MAX_INFLIGHT slots; rejects with LlmQueueTimeoutError if none frees up in time. */
export async function llmSlot<T>(fn: () => Promise<T>, maxWaitMs = MAX_QUEUE_WAIT_MS): Promise<T> {
  await acquireSlot(maxWaitMs);
  try {
    return await fn();
  } finally {
    releaseSlot();
  }
}

/** Test helper: current slot usage. */
export function _llmSlotState() {
  return { inflight, queued: waiters.length };
}

/** One-line, human-readable version of an LLM error (no raw JSON dumps in the UI). */
export function shortLlmError(e: unknown): string {
  if (e instanceof OpenAI.APIError) {
    const raw = String(e.message);
    const why = /rate limit|tokens per minute|TPM/i.test(raw) ? "rate limit" : /quota|RESOURCE_EXHAUSTED|per day/i.test(raw) ? "daily quota used up" : /high demand|overloaded|UNAVAILABLE/i.test(raw) ? "overloaded" : raw.replace(/\s+/g, " ").slice(0, 90);
    return `HTTP ${e.status ?? "?"} — ${why}`;
  }
  return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 120);
}

export async function chat(messages: ChatMessage[], tools?: ToolDef[], pin?: ChatPin): Promise<{ message: OpenAI.Chat.Completions.ChatCompletionMessage | undefined; pin: ChatPin }> {
  const hasToolHistory = messages.some((m) => m.role === "tool");
  const attempts: { st: ProviderState; model: string }[] = [];
  for (const st of states.filter((s) => !s.dead)) for (const model of (await modelsFor(st)).slice(0, 6)) attempts.push({ st, model });
  if (pin) {
    const i = attempts.findIndex((a) => a.st.cfg.name === pin.provider && a.model === pin.model);
    if (i > 0) attempts.unshift(...attempts.splice(i, 1));
  }
  if (!attempts.length) throw new Error("No LLM provider configured");

  let lastErr: unknown;
  // Keep going until an answer or a 2-minute deadline: free tiers recover from per-minute
  // limits within ~20s, so waiting beats giving up on an AI answer.
  const deadline = Date.now() + 120_000;
  for (let pass = 0; Date.now() < deadline; pass++) {
    if (pass > 0) {
      const live = attempts.filter((a) => !a.st.dead);
      if (!live.length) break;
      const soonest = Math.min(...live.map((a) => modelCool.get(coolKey(a.st.cfg.name, a.model)) ?? 0));
      if (soonest - Date.now() > 10 * 60_000) break; // everything is out of daily quota — no point waiting
      const wait = Math.min(25_000, deadline - Date.now(), Math.max(1_500, soonest - Date.now()));
      if (wait <= 0) break;
      await new Promise((r) => setTimeout(r, wait));
    }
    for (const { st, model } of attempts) {
      if (st.dead) continue;
      if ((modelCool.get(coolKey(st.cfg.name, model)) ?? 0) > Date.now()) continue;
      const samePlace = pin && pin.provider === st.cfg.name && pin.model === model;
      const msgs = hasToolHistory && !samePlace ? flattenTools(messages) : messages;
      try {
        // Hold a concurrency slot only for this one HTTP request (not across the retry waits above).
        const res = await llmSlot(
          () =>
            st.client.chat.completions.create({
              model,
              messages: msgs,
              tools: tools?.length ? tools : undefined,
              ...(usesReasoningEffort(st.cfg.name, model) ? { reasoning_effort: "low" as const } : {}),
            }),
          Math.max(1_000, Math.min(MAX_QUEUE_WAIT_MS, deadline - Date.now())),
        );
        return { message: res.choices[0]?.message, pin: { provider: st.cfg.name, model } };
      } catch (e) {
        if (e instanceof LlmQueueTimeoutError) throw e; // queue saturated — fail cleanly rather than spin
        lastErr = e;
        const status = e instanceof OpenAI.APIError ? e.status : undefined;
        const msg = String((e as Error).message);
        if (process.env.DEBUG_LLM) console.warn(`[llm] ${st.cfg.name}/${model} → ${status ?? "ERR"} ${msg.replace(/\s+/g, " ").slice(0, 300)}`);
        if (status === 401 || status === 403) {
          st.dead = true; // bad key — stop using this provider
        } else if (status === 429) {
          // Daily quota → park the model for an hour; per-minute limit → honour retry-after.
          const isDaily = /per day|daily|RESOURCE_EXHAUSTED|exceeded your current quota|PerDay/i.test(msg);
          const retryAfter = Number((e as InstanceType<typeof OpenAI.APIError>).headers?.get?.("retry-after")) || /try again in ([\d.]+)s/i.exec(msg)?.[1];
          const ms = isDaily ? 3_600_000 : Math.min(60_000, (Number(retryAfter) || 20) * 1000);
          modelCool.set(coolKey(st.cfg.name, model), Date.now() + ms);
        } else if (status === 503 || status === 413 || status === 404) {
          modelCool.set(coolKey(st.cfg.name, model), Date.now() + (status === 404 ? 3_600_000 : 15_000));
        } else if (status === 400 && !/model|decommission|not found|context|too large|tokens|tool/i.test(msg)) {
          throw e; // a genuine request error — another provider won't fix it
        }
        // 5xx / timeouts / the above → try the next model or provider
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("all free AI models are rate-limited or out of daily quota right now");
}

/** Ask for JSON and parse it leniently (models sometimes wrap it in prose/fences). */
export async function chatJSON<T>(system: string, user: string): Promise<T> {
  const { message } = await chat([
    { role: "system", content: `${system}\nRespond with ONLY a single valid JSON object, no markdown fences.` },
    { role: "user", content: user },
  ]);
  return extractJSON<T>(message?.content ?? "");
}

export function extractJSON<T>(text: string): T {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/```(?:json)?/gi, "").trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1)) as T;
    throw new Error("LLM did not return JSON");
  }
}
