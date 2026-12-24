/**
 * Runs the recorded model answers through the same evidence check and rules as the product, and writes what onebill
 * would have done. It does not look at the labels. evals/score.py compares the two.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Master } from "../src/agent/desk.ts";
import { checkEvidence } from "../src/domain/evidence.ts";
import type { Extraction } from "../src/domain/invoice.ts";
import { decide, type RuleContext } from "../src/domain/rules.ts";
import type { ReaderInfo } from "../src/extract/extractor.ts";
import { PROMPT_VERSION } from "../src/extract/prompt.ts";
import { replayExtractor } from "../src/extract/replay.ts";
import { readSegments } from "../src/extract/segments.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const master = JSON.parse(read("../data/master.json").toString()) as Master & RuleContext;
const recordings = new URL("./recordings/", import.meta.url);
const out = new URL("./predictions/", import.meta.url);
mkdirSync(out, { recursive: true });

for (const model of readdirSync(recordings)) {
  const extract = replayExtractor(model, new URL(`${model}/`, recordings));
  const predictions = [];
  const missing: string[] = [];
  for (const file of readdirSync(new URL("../data/invoices/", import.meta.url)).filter((f) => f.endsWith(".pdf")).sort()) {
    const id = file.replace(".pdf", "");
    const segments = await readSegments(read(`../data/invoices/${file}`));
    let answer: { extraction: Extraction | null; reader: ReaderInfo | null } = { extraction: null, reader: null };
    if (segments.length) {
      try {
        answer = await extract(segments);
      } catch {
        missing.push(id);
        continue;
      }
    }
    const fields = answer.extraction ? checkEvidence(answer.extraction, segments) : [];
    const { decision, reasons, bill } = decide(answer.extraction, segments, master);
    predictions.push({
      id, decision, reasons: reasons.map((r) => r.code), bill, doc_type: answer.extraction?.doc_type ?? null,
      fields: fields.map(({ field, value, segment, problem }) => ({ field, value, page: segment?.page ?? null, box: segment?.box ?? null, accepted: problem === null })),
      cost_usd: answer.reader?.cost_usd ?? 0, duration_ms: answer.reader?.duration_ms ?? 0,
    });
  }
  writeFileSync(new URL(`${model}.json`, out), `${JSON.stringify({ model, prompt_version: PROMPT_VERSION, missing, predictions }, null, 1)}\n`);
  console.log(`${model}: ${predictions.length} invoices${missing.length ? `, no recording for ${missing.join(" ")}` : ""}`);
}
