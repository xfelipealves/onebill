import { readFileSync } from "node:fs";
import { checkEvidence } from "../src/domain/evidence.ts";
import type { Extraction, FieldName, Segment } from "../src/domain/invoice.ts";
import type { ReasonCode } from "../src/domain/rules.ts";
import type { Extractor } from "../src/extract/extractor.ts";

export interface Label {
  id: string;
  split: "dev" | "holdout";
  file: string;
  doc_type: Extraction["doc_type"];
  currency: string | null;
  scanned: boolean;
  expected: { decision: "ready" | "review" | "reject"; reasons: ReasonCode[] };
  fields: Partial<Record<FieldName, { value: string; page: number; box: [number, number, number, number] }>>;
}

const raw = JSON.parse(readFileSync(new URL("../data/labels.json", import.meta.url), "utf8")) as Label[] | { invoices: Label[] };
export const labels: Label[] = Array.isArray(raw) ? raw : raw.invoices;
export const pdfOf = (label: Label): Buffer => readFileSync(new URL(`../data/${label.file}`, import.meta.url));
export const master = JSON.parse(readFileSync(new URL("../data/master.json", import.meta.url), "utf8"));

/** Answers what a reader that makes no mistakes would answer, so a failing test points at the code and not at a model. */
export function readPerfectly(label: Label, segments: readonly Segment[]): Extraction {
  const fields: Extraction["fields"] = [];
  const add = (field: FieldName, value: string, candidates: readonly Segment[]) => {
    for (const segment of candidates) {
      const words = segment.text.split(" ");
      for (let size = words.length; size > 0; size--) {
        for (let from = 0; from + size <= words.length; from++) {
          const candidate = { field, value, segment: segment.id, quote: words.slice(from, from + size).join(" ") };
          if (checkEvidence({ doc_type: "invoice", instruction_segments: [], fields: [candidate] }, segments)[0]?.problem === null) return void fields.push(candidate);
        }
      }
    }
    throw new Error(`${label.id}: nothing on the page reads as ${field} = ${value}`);
  };
  for (const [field, { value, page, box }] of Object.entries(label.fields)) {
    const [x, y] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    add(field as FieldName, value, segments.filter((s) => s.page === page && s.box[0] <= x && x <= s.box[2] && s.box[1] - 2 <= y && y <= s.box[3] + 2));
  }
  if (label.currency && !label.fields.currency) add("currency", label.currency, segments);
  const orders = label.expected.reasons.includes("INSTRUCTIONS_IN_DOCUMENT");
  return { doc_type: label.doc_type, fields, instruction_segments: orders ? [segments.at(-1)!.id] : [] };
}

export const perfectExtractor = (label: Label): Extractor => async (segments) => ({
  extraction: readPerfectly(label, segments),
  reader: { source: "none", model: "perfect", prompt_version: null, cost_usd: null, duration_ms: null },
});
