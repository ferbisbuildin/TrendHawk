import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Tests must never call paid APIs or LLMs: blank out keys for the test process.
    env: { SCRAPINGDOG_API_KEY: "", SCRAPINGDOG_API_KEYS: "", GROQ_API_KEY: "", GEMINI_API_KEY: "", OPENROUTER_API_KEY: "", CEREBRAS_API_KEY: "", LLM_API_KEY: "" },
  },
});
