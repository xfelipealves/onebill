import type { Extraction, Segment } from "../domain/invoice.ts";

/** What one reading of an invoice cost and where it came from. */
export interface ReaderInfo {
  source: "api" | "claude-cli" | "recording" | "none";
  model: string | null;
  prompt_version: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
}

export type Extractor = (segments: readonly Segment[]) => Promise<{ extraction: Extraction; reader: ReaderInfo }>;
