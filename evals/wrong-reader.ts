/**
 * What if the model is wrong? Takes a perfect reading of every invoice that should be ready, breaks it in one way at a
 * time, and counts how many wrong bills the checks would still call ready. No model is involved.
 * Usage: node evals/wrong-reader.ts
 */
import { checkEvidence } from "../src/domain/evidence.ts";
import { type Extraction, type FieldName, KIND, type Segment } from "../src/domain/invoice.ts";
import { decide } from "../src/domain/rules.ts";
import { readSegments } from "../src/extract/segments.ts";
import { labels, master, pdfOf, readPerfectly } from "../test/perfect-reader.ts";

type Field = Extraction["fields"][number];
const bump = (value: string) => value.replace(/\d(?=\D*$)/, (d) => String((Number(d) + 1) % 10));

/** Every other thing on the page that reads as the same kind of value. */
function lookalikes(field: Field, segments: readonly Segment[], all: readonly Field[]): Field[] {
  const kind = KIND[field.field];
  const found: Field[] = kind === "text" ? all.filter((f) => KIND[f.field] === "text" && f.value !== field.value).map((f) => ({ ...f, field: field.field })) : [];
  for (const segment of segments) {
    const words = segment.text.split(" ");
    for (let from = 0; from < words.length; from++) {
      for (let to = from + 1; to <= words.length; to++) {
        const quote = words.slice(from, to).join(" ");
        const isCode = to === from + 1 && quote.length >= 4 && /\d/.test(quote);
        const values = kind === "text" ? (isCode ? [quote] : []) : kind === "money" ? [quote.replace(/[^\d.,]/g, "").replace(/[.,](?=.*[.,])/g, "").replace(",", ".")] : all.filter((f) => KIND[f.field] === kind).map((f) => f.value);
        for (const value of values) {
          const wrong = { field: field.field, value, segment: segment.id, quote };
          if (value !== field.value && !found.some((f) => f.value === value) && !checkEvidence({ doc_type: "invoice", instruction_segments: [], fields: [wrong] }, segments)[0]!.problem) found.push(wrong);
        }
      }
    }
  }
  return found;
}

const mistakes: Record<string, (field: Field, segments: readonly Segment[], all: readonly Field[]) => Field[]> = {
  "Value changed, quote is real": (f) => [{ ...f, value: bump(f.value) }],
  "Value and quote both invented": (f) => [{ ...f, value: bump(f.value), quote: bump(f.quote) }],
  "Real value, taken from the wrong place": lookalikes,
};

const table: Record<string, { tried: number; ready: number; fields: Partial<Record<FieldName, number>> }> = {};
for (const label of labels.filter((l) => l.expected.decision === "ready")) {
  const segments = await readSegments(pdfOf(label));
  const truth = readPerfectly(label, segments);
  const right = decide(truth, segments, master);
  for (const [kind, make] of Object.entries(mistakes)) {
    const row = (table[kind] ??= { tried: 0, ready: 0, fields: {} });
    for (const field of truth.fields.filter((f) => !["currency", "supplier_name"].includes(f.field))) {
      for (const wrong of make(field, segments, truth.fields)) {
        const extraction = { ...truth, fields: truth.fields.map((f) => (f === field ? wrong : f)) };
        const result = decide(extraction, segments, master);
        row.tried += 1;
        if (result.decision === "ready" && JSON.stringify(result.bill) !== JSON.stringify(right.bill)) {
          row.ready += 1;
          if (process.argv.includes("--list")) console.error(`${label.id} ${field.field}: ${wrong.value}`);
          row.fields[field.field] = (row.fields[field.field] ?? 0) + 1;
        }
      }
    }
  }
}
// Mistakes that are not about one field.
const count = (kind: string, ready: boolean) => {
  const row = (table[kind] ??= { tried: 0, ready: 0, fields: {} });
  row.tried += 1;
  row.ready += Number(ready);
};
for (const label of labels.filter((l) => !l.scanned)) {
  const segments = await readSegments(pdfOf(label));
  const truth = readPerfectly(label, segments);
  if (label.doc_type !== "invoice") count("Another document called an invoice", decide({ ...truth, doc_type: "invoice" }, segments, master).decision === "ready");
  if (label.expected.decision !== "ready") continue;
  const other: Partial<Record<FieldName, FieldName>> = { invoice_date: "due_date", due_date: "invoice_date" };
  const swapped = truth.fields.map((f) => (other[f.field] ? { ...truth.fields.find((g) => g.field === other[f.field])!, field: f.field } : f));
  count("Invoice date and due date swapped", decide({ ...truth, fields: swapped }, segments, master).decision === "ready");
}
console.log("| Mistake put in on purpose | Tried | Still called ready | Where |\n|---|---|---|---|");
for (const [kind, { tried, ready, fields }] of Object.entries(table)) console.log(`| ${kind} | ${tried} | ${ready} | ${Object.entries(fields).map(([f, n]) => `${f} (${n})`).join(", ") || (ready ? "" : "none")} |`);
