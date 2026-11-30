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
function llmProviders(): LlmProviderConfig[] {
  const list: LlmProviderConfig[] = [];
  if (env("GROQ_API_KEY")) {
    list.push({ name: "groq", baseURL: "https://api.groq.com/openai/v1", apiKey: env("GROQ_API_KEY"), models: [env("GROQ_MODEL"), "openai/gpt-oss-120b", "llama-3.3-70b-versatile", "moonshotai/kimi-k2-instruct"].filter(Boolean) });
  }
  if (env("CEREBRAS_API_KEY")) {
    list.push({ name: "cerebras", baseURL: "https://api.cerebras.ai/v1", apiKey: env("CEREBRAS_API_KEY"), models: [env("CEREBRAS_MODEL"), "gpt-oss-120b", "llama-3.3-70b", "qwen-3-235b-a22b-instruct-2507"].filter(Boolean) });
  }
  // Gemini: GEMINI_API_KEY, or the legacy LLM_API_KEY when LLM_BASE_URL points at Gemini (or is unset).
  const legacyIsGemini = !env("LLM_BASE_URL") || env("LLM_BASE_URL").includes("generativelanguage.googleapis.com");
  const geminiKey = env("GEMINI_API_KEY") || (legacyIsGemini ? env("LLM_API_KEY") : "");
  if (geminiKey) {
    list.push({ name: "gemini", baseURL: GEMINI_URL, apiKey: geminiKey, models: [env("GEMINI_MODEL") || (legacyIsGemini ? env("LLM_MODEL") : "")].filter(Boolean) });
  }
  if (env("OPENROUTER_API_KEY")) {
    list.push({ name: "openrouter", baseURL: "https://openrouter.ai/api/v1", apiKey: env("OPENROUTER_API_KEY"), models: [env("OPENROUTER_MODEL"), "openai/gpt-oss-120b:free", "meta-llama/llama-3.3-70b-instruct:free", "deepseek/deepseek-chat-v3-0324:free"].filter(Boolean) });
  }
  if (env("LLM_API_KEY") && !legacyIsGemini) {
    list.push({ name: "custom", baseURL: env("LLM_BASE_URL"), apiKey: env("LLM_API_KEY"), models: [env("LLM_MODEL")].filter(Boolean) });
  }
  const order = env("LLM_PROVIDER_ORDER").toLowerCase().split(/[,\s]+/).filter(Boolean);
  if (order.length) list.sort((a, b) => (order.indexOf(a.name) + 1 || 99) - (order.indexOf(b.name) + 1 || 99));
  return list;
}

export const config = {
  scrapingdogKeys,
  /** first key (kept for simple checks) */
  scrapingdogKey: scrapingdogKeys[0] ?? "",
  serpApiKey: env("SERPAPI_API_KEY"),
  concurrency: int(process.env.SCRAPINGDOG_CONCURRENCY, 3),
  maxCandidates: Math.min(int(process.env.MAX_CANDIDATES, 8), 12),
  cacheTtlMs: int(process.env.CACHE_TTL_HOURS, 12) * 3600_000,
  // Vercel's filesystem is read-only except the OS temp dir.
  dataDir: process.env.VERCEL ? path.join(os.tmpdir(), "trendhawk") : path.join(process.cwd(), ".trendhawk"),

  llmProviders: llmProviders(),

  telegramToken: env("TELEGRAM_BOT_TOKEN"),
  telegramChat: env("TELEGRAM_CHAT_ID"),
};
