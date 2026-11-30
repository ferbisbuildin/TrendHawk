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

const BLOCK = /(image|tts|audio|embed|vision|guard|whisper|live|native|thinking-exp|nano|robotics|computer|learnlm|gemma|aqa|veo|imagen|lyria|banana|transcribe|search|deep-research|antigravity|omni|prompt-guard|safeguard|distil|compound)/i;

function rank(id: string): number {
  let s = 0;
  if (/flash/i.test(id)) s += 50;
  if (/gpt-oss-120b|llama-3\.3-70b|llama-4|kimi-k2|qwen-3-235b|deepseek/i.test(id)) s += 45;
  if (/pro/i.test(id)) s += 20;
  const v = /(\d+(?:\.\d+)?)/.exec(id.replace(/^[a-z/-]*?(gemini|llama|gpt-oss|qwen)-/i, ""));
  if (v) s += Math.min(Number(v[1]), 20);
  if (/preview|exp/i.test(id)) s -= 8;
  if (/lite|mini|small|8b|1b|3b/i.test(id)) s -= 30;
  return s;
}

/** Preferred models that the provider actually serves (falls back to its best-ranked models). */
async function modelsFor(st: ProviderState): Promise<string[]> {
  if (st.models) return st.models;
  let live: string[] = [];
  try {
    for await (const m of st.client.models.list()) live.push(m.id.replace(/^models\//, ""));
    live = live.filter((id) => !BLOCK.test(id));
  } catch {
    live = [];
  }
  const preferred = st.cfg.models.filter((m) => !live.length || live.includes(m));
  const ranked = live.filter((m) => !preferred.includes(m)).sort((a, b) => rank(b) - rank(a));
  st.models = [...preferred, ...ranked].slice(0, 4);
  if (!st.models.length) st.models = st.cfg.models.length ? st.cfg.models : st.cfg.name === "gemini" ? ["gemini-2.5-flash"] : [];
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
  return provider === "gemini" || /gpt-oss/i.test(model);
}

export async function chat(messages: ChatMessage[], tools?: ToolDef[], pin?: ChatPin): Promise<{ message: OpenAI.Chat.Completions.ChatCompletionMessage | undefined; pin: ChatPin }> {
  const hasToolHistory = messages.some((m) => m.role === "tool");
  const attempts: { st: ProviderState; model: string }[] = [];
  const now = Date.now();
  const live = states.filter((s) => !s.dead);
  const ordered = [...live.filter((s) => s.coolUntil <= now), ...live.filter((s) => s.coolUntil > now)];
  // With a single provider, try more of its models; with several, spread attempts across providers.
  const perProvider = ordered.length === 1 ? 4 : 2;
  for (const st of ordered) for (const model of (await modelsFor(st)).slice(0, perProvider)) attempts.push({ st, model });
  if (pin) {
    const i = attempts.findIndex((a) => a.st.cfg.name === pin.provider && a.model === pin.model);
    if (i > 0) attempts.unshift(...attempts.splice(i, 1));
  }
  if (!attempts.length) throw new Error("No LLM provider configured");

  let lastErr: unknown;
  // Two passes: free tiers often recover from a 503/429 spike within seconds.
  const plan = [...attempts.slice(0, 6), ...attempts.slice(0, 3).map((a) => ({ ...a, wait: true }))] as { st: ProviderState; model: string; wait?: boolean }[];
  for (const { st, model, wait } of plan) {
    if (st.dead) continue;
    if (wait) await new Promise((r) => setTimeout(r, 2500));
    const samePlace = pin && pin.provider === st.cfg.name && pin.model === model;
    const msgs = hasToolHistory && !samePlace ? flattenTools(messages) : messages;
    try {
      const res = await st.client.chat.completions.create({
        model,
        messages: msgs,
        tools: tools?.length ? tools : undefined,
        ...(usesReasoningEffort(st.cfg.name, model) ? { reasoning_effort: "low" as const } : {}),
      });
      return { message: res.choices[0]?.message, pin: { provider: st.cfg.name, model } };
    } catch (e) {
      lastErr = e;
      const status = e instanceof OpenAI.APIError ? e.status : undefined;
      if (status === 401 || status === 403) {
        st.dead = true; // bad key — stop using this provider
      } else if (status === 429) {
        st.coolUntil = Date.now() + 30_000;
      } else if (status === 400 && !/model|decommission|not found|context|too large|tokens/i.test(String((e as Error).message))) {
        throw e; // a genuine request error — another provider won't fix it
      }
      // 404 (model gone), 413 (too large for free tier), 5xx, timeouts → try the next model/provider
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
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
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1)) as T;
    throw new Error("LLM did not return JSON");
  }
}
