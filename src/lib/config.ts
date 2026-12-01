import os from "node:os";
import path from "node:path";

const int = (v: string | undefined, d: number) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};
const env = (k: string) => process.env[k]?.trim() || "";

/** SCRAPINGDOG_API_KEYS="k1,k2,k3" and/or SCRAPINGDOG_API_KEY — all used, rotated on failure. */
const scrapingdogKeys = [...new Set([env("SCRAPINGDOG_API_KEY"), ...env("SCRAPINGDOG_API_KEYS").split(/[,\s]+/)].map((k) => k.trim()).filter(Boolean))];

export interface LlmProviderConfig {
  name: string;
  baseURL: string;
  apiKey: string;
  /** preferred model ids, best first (filtered against the provider's live model list) */
  models: string[];
}

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/";

/**
 * Free OpenAI-compatible LLM providers, tried in order with automatic fallback.
 * Order can be overridden with LLM_PROVIDER_ORDER="groq,cerebras,gemini,openrouter,custom".
 */
/** A provider key var may hold several comma-separated keys (or use the plural *_API_KEYS var); each becomes its own provider slot. */
function keysOf(name: string): string[] {
  return [...new Set([...env(`${name}_API_KEY`).split(/[,\s]+/), ...env(`${name}_API_KEYS`).split(/[,\s]+/)].filter(Boolean))];
}

function llmProviders(): LlmProviderConfig[] {
  const list: LlmProviderConfig[] = [];
  const add = (base: Omit<LlmProviderConfig, "apiKey" | "name"> & { name: string }, keys: string[]) =>
    keys.forEach((apiKey, i) => list.push({ ...base, name: i ? `${base.name}#${i + 1}` : base.name, apiKey }));
  {
    add({ name: "groq", baseURL: "https://api.groq.com/openai/v1", models: [env("GROQ_MODEL"), "openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b", "llama-3.3-70b-versatile"].filter(Boolean) }, keysOf("GROQ"));
  }
  {
    add({ name: "cerebras", baseURL: "https://api.cerebras.ai/v1", models: [env("CEREBRAS_MODEL"), "gpt-oss-120b", "llama-3.3-70b", "qwen-3-235b-a22b-instruct-2507"].filter(Boolean) }, keysOf("CEREBRAS"));
  }
  // Gemini: GEMINI_API_KEY, or the legacy LLM_API_KEY when LLM_BASE_URL points at Gemini (or is unset).
  const legacyIsGemini = !env("LLM_BASE_URL") || env("LLM_BASE_URL").includes("generativelanguage.googleapis.com");
  const geminiKeys = keysOf("GEMINI").length ? keysOf("GEMINI") : legacyIsGemini && env("LLM_API_KEY") ? [env("LLM_API_KEY")] : [];
  add({ name: "gemini", baseURL: GEMINI_URL, models: [env("GEMINI_MODEL") || (legacyIsGemini ? env("LLM_MODEL") : "")].filter(Boolean) }, geminiKeys);
  {
    add({ name: "openrouter", baseURL: "https://openrouter.ai/api/v1", models: [env("OPENROUTER_MODEL"), "nvidia/nemotron-3-ultra-550b-a55b:free", "google/gemma-4-31b-it:free", "nvidia/nemotron-3.5-super-vl:free", "baidu/ernie-5.5-flash-preview:free", "openai/gpt-oss-120b:free"].filter(Boolean) }, keysOf("OPENROUTER"));
  }
  if (env("LLM_API_KEY") && !legacyIsGemini) {
    list.push({ name: "custom", baseURL: env("LLM_BASE_URL"), apiKey: env("LLM_API_KEY"), models: [env("LLM_MODEL")].filter(Boolean) });
  }
  const order = env("LLM_PROVIDER_ORDER").toLowerCase().split(/[,\s]+/).filter(Boolean);
  const base = (n: string) => n.split("#")[0];
  if (order.length) list.sort((a, b) => (order.indexOf(base(a.name)) + 1 || 99) - (order.indexOf(base(b.name)) + 1 || 99));
  return list;
}

export const config = {
  scrapingdogKeys,
  /** first key (kept for simple checks) */
  scrapingdogKey: scrapingdogKeys[0] ?? "",
  concurrency: int(process.env.SCRAPINGDOG_CONCURRENCY, 3),
  maxCandidates: Math.min(int(process.env.MAX_CANDIDATES, 8), 12),
  cacheTtlMs: int(process.env.CACHE_TTL_HOURS, 12) * 3600_000,
  // Vercel's filesystem is read-only except the OS temp dir.
  dataDir: process.env.VERCEL ? path.join(os.tmpdir(), "trendhawk") : path.join(process.cwd(), ".trendhawk"),

  llmProviders: llmProviders(),

  /** Supabase PostgREST scan-history store (falls back to dataDir when unset or unreachable). */
  supabaseUrl: env("SUPABASE_URL").replace(/\/+$/, ""),
  supabaseKey: env("SUPABASE_SERVICE_ROLE_KEY"),

  telegramToken: env("TELEGRAM_BOT_TOKEN"),
  telegramChat: env("TELEGRAM_CHAT_ID"),
};
