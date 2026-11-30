import { config } from "@/lib/config";
import { llmEnabled, llmModel, llmProviderNames } from "@/lib/llm";
import { keyPoolStatus } from "@/lib/scrapingdog";

export async function GET() {
  return Response.json({
    scrapingdog: config.scrapingdogKeys.length > 0,
    scrapingdogKeys: keyPoolStatus(),
    serpApi: Boolean(config.serpApiKey),
    llm: llmEnabled() ? await llmModel() : null,
    llmProviders: llmProviderNames(),
    telegram: Boolean(config.telegramToken && config.telegramChat),
    maxCandidates: config.maxCandidates,
  });
}
