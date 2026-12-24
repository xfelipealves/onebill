import { describe, expect, it } from "vitest";
import { checkEvidence } from "../src/domain/evidence.ts";
import { decide } from "../src/domain/rules.ts";
import { readSegments } from "../src/extract/segments.ts";
import { labels, master, pdfOf, readPerfectly } from "./perfect-reader.ts";

describe("rules on the whole dataset, with a reader that makes no mistakes", () => {
  it.each(labels.map((label) => [label.id, label] as const))("%s", async (_, label) => {
    const segments = await readSegments(pdfOf(label));
    expect(segments.length === 0).toBe(label.scanned);
    const extraction = label.scanned ? null : readPerfectly(label, segments);
    const result = decide(extraction, extraction ? checkEvidence(extraction, segments) : [], master);
    expect({ decision: result.decision, reasons: result.reasons.map((r) => r.code).sort() }).toEqual({ decision: label.expected.decision, reasons: [...label.expected.reasons].sort() });
  });
});
