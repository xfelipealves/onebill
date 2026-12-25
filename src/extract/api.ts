import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { Extraction } from "../domain/invoice.ts";
import type { Extractor } from "./extractor.ts";
import { listPrice } from "./prices.ts";
import { EFFORT, PROMPT_VERSION, SYSTEM, userMessage } from "./prompt.ts";

export function apiExtractor(model: string, client = new Anthropic({ timeout: 120_000 })): Extractor {
  // If a safety classifier declines a request, the API tries another model inside the same call. Haiku has no such fallback.
  const fallback = model.includes("haiku") ? {} : { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const };
  return async (segments) => {
    const started = performance.now();
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 16_000,
      system: SYSTEM,
      messages: [{ role: "user", content: userMessage(segments) }],
      output_config: { effort: EFFORT, format: zodOutputFormat(Extraction) },
      ...fallback,
    }).catch((error: unknown) => {
      // The message of the SDK is the raw answer of the API. The log has it, the screen does not need it.
      throw error instanceof Anthropic.APIError ? new Error(error.status ? `The Claude API answered ${error.status}.` : "The Claude API did not answer.", { cause: error }) : error;
    });
    if (response.stop_reason !== "end_turn" || !response.parsed_output) throw new Error(`The model gave no usable answer (${response.stop_reason}).`);
    return {
      extraction: response.parsed_output,
      reader: {
        source: "api",
        model: response.model,
        prompt_version: PROMPT_VERSION,
        cost_usd: listPrice(response.model, response.usage.input_tokens, response.usage.output_tokens),
        duration_ms: Math.round(performance.now() - started),
      },
    };
  };
}
