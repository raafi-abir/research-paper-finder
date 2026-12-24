// lib/ai/client.ts
import { AIProvider } from "./types";
import { getAIConfig } from "@/lib/env";
import { MockAIProvider } from "./providers/mockProvider";
import { GeminiAIProvider } from "./providers/geminiProvider";

let defaultProvider: AIProvider | null = null;

/**
 * Get or initialize the configured AI provider.
 * Selection priority:
 * 1. AI_PROVIDER env var ("mock" | "gemini" | "google")
 * 2. If AI_API_KEY / GEMINI_API_KEY exists -> GeminiAIProvider
 * 3. Default fallback -> MockAIProvider
 */
export function getAIProvider(): AIProvider {
  if (defaultProvider) return defaultProvider;

  const { provider: providerType, geminiApiKey, aiApiKey } = getAIConfig();

  if (providerType === "gemini") {
    defaultProvider = new GeminiAIProvider();
  } else if (providerType === "mock") {
    defaultProvider = new MockAIProvider();
  } else {
    // Auto-detect based on presence of API keys
    if (geminiApiKey || (aiApiKey && aiApiKey.startsWith("AIza"))) {
      defaultProvider = new GeminiAIProvider();
    } else {
      defaultProvider = new MockAIProvider();
    }
  }

  return defaultProvider;
}

export function setAIProvider(provider: AIProvider) {
  defaultProvider = provider;
}
