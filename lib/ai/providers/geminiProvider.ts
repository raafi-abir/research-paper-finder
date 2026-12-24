// lib/ai/providers/geminiProvider.ts
import { z } from "zod";
import { getAIConfig } from "@/lib/env";
import { createLogger } from "@/lib/logger";
import { AIProvider } from "../types";

const aiLogger = createLogger("ai.gemini");

export class GeminiAIProvider implements AIProvider {
  name = "gemini";
  private apiKey: string;
  private model: string;

  constructor(apiKey?: string, model?: string) {
    const config = getAIConfig();
    this.apiKey = apiKey || config.apiKey || "";
    this.model = model || config.model || "gemini-1.5-flash";
    if (!this.apiKey) {
      aiLogger.warn("GeminiAIProvider initialized without API key configured.");
    }
  }

  async generateStructured<T>(
    prompt: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    systemPrompt?: string
  ): Promise<T> {
    if (!this.apiKey) {
      throw new Error("AI_API_KEY or GEMINI_API_KEY is not configured on the server.");
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${this.apiKey}`;

    const payload = {
      systemInstruction: systemPrompt
        ? {
            parts: [{ text: systemPrompt }],
          }
        : undefined,
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `${prompt}\n\nIMPORTANT: Return ONLY a valid JSON object matching the required schema. Do not wrap in markdown or backticks.`,
            },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.1,
      },
    };

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new Error(`Gemini API error (${response.status}): ${errText.slice(0, 200)}`);
    }

    const data = await response.json();
    const candidateText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!candidateText) {
      throw new Error("Gemini returned an empty response.");
    }

    const parsedJson = JSON.parse(candidateText);
    return schema.parse(parsedJson);
  }
}
