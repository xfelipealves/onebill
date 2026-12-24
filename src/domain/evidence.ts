import { readDate } from "./dates.ts";
import { type CheckedField, type Extraction, KIND, normalizeId, type Segment } from "./invoice.ts";
import { parseMoney } from "./money.ts";

/** A bare `$` fits more than one currency. The supplier's own currency decides later. */
const SYMBOLS: Record<string, readonly string[]> = { $: ["USD", "CAD"], US$: ["USD"], C$: ["CAD"], CA$: ["CAD"], "£": ["GBP"], "€": ["EUR"] };

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * The quote must be a whole piece of the text. `0455` inside `AFW-20455` is not evidence of `0455`. An amount also means
 * something else when it is the end of a longer one (`1 100.00`) or has a minus, a bracket or a CR beside it.
 */
function containsWhole(text: string, quote: string, isMoney: boolean): boolean {
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const [before, after] = [text.slice(0, at), text.slice(at + quote.length)];
    const cut = /[\p{L}\p{N}\-/.,]$/u.test(before) || /^(?:[\p{L}\p{N}]|[-/.,'’][\p{L}\p{N}])/u.test(after);
    const longer = /\d[ '’]$/.test(before) && /^\d{3}(?!\d)/.test(quote);
    const negative = /[-−–(]\s*(?:[A-Z]{3}|[A-Z]{0,2}[$£€])?\s*$/.test(before) || /^\s*(?:[-−–)]|CR\b)/i.test(after);
    if (!cut && !(isMoney && (longer || negative))) return true;
  }
  return false;
}

function readsAs(kind: (typeof KIND)[keyof typeof KIND], quote: string, value: string): boolean {
  switch (kind) {
    case "text":
      // An amount or a date is not a name or a number of something.
      return normalizeId(quote) !== "" && normalizeId(quote) === normalizeId(value) && parseMoney(quote) === null && !readDate(quote).length;
    case "money":
      return /^-?\d+\.\d{2}$/.test(value) && parseMoney(quote) === parseMoney(value);
    case "date":
      return readDate(quote).includes(value);
    case "currency":
      return new RegExp(`\\b${value}\\b`).test(quote) || (SYMBOLS[/[A-Z]*[$£€]/.exec(quote)?.[0] ?? ""]?.includes(value) ?? false);
  }
}

/** Confirms, in code, that each value is on the page and means what the model said. */
export function checkEvidence(extraction: Extraction, segments: readonly Segment[]): CheckedField[] {
  const byId = new Map(segments.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const used = new Set<string>();
  return extraction.fields.map(({ field, value, quote: raw, segment: id }) => {
    const segment = byId.get(id) ?? null;
    const quote = squash(raw);
    let problem: string | null = null;
    if (seen.has(field)) problem = "The model gave two values for this field";
    else if (!segment) problem = "The model pointed to text that does not exist";
    else if (!quote || !containsWhole(squash(segment.text), quote, KIND[field] === "money")) problem = "The quoted text is not at that place on the page";
    else if (!readsAs(KIND[field], quote, value)) problem = `The page says "${quote}", which does not read as "${value}"`;
    // One piece of text answers one question. The currency is the exception: it is read from an amount.
    else if (field !== "currency" && used.has(`${id} ${quote}`)) problem = "The same text was already used for another field";
    seen.add(field);
    if (field !== "currency") used.add(`${id} ${quote}`);
    // What is posted is what is printed, not the model's spelling of it.
    return { field, value: KIND[field] === "text" && !problem ? quote : value, quote, segment, problem };
  });
}
