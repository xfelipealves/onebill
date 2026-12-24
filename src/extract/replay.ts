import { readdirSync, readFileSync } from "node:fs";
import { Extraction } from "../domain/invoice.ts";
import type { Extractor, ReaderInfo } from "./extractor.ts";
import { recordingKey } from "./prompt.ts";

/** One real answer of a model, kept so that the demo and the evals run without a key. */
export interface Recording {
  key: string;
  invoice: string;
  recorded_at: string;
  reader: ReaderInfo;
  extraction: Extraction;
}

export function loadRecordings(folder: URL): Recording[] {
  return readdirSync(folder).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(new URL(f, folder), "utf8")) as Recording);
}

export function replayExtractor(model: string, folder: URL): Extractor {
  const byKey = new Map(loadRecordings(folder).map((r) => [r.key, r]));
  return async (segments) => {
    const found = byKey.get(recordingKey(model, segments));
    if (!found) throw new Error("There is no recording for this PDF. Sign in to the Claude API to read new files.");
    return { extraction: Extraction.parse(found.extraction), reader: { ...found.reader, source: "recording" } };
  };
}
