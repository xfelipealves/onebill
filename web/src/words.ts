import type { InvoiceDetail, InvoiceRow } from "./api.ts";

/** `held` cannot be approved as it is. `wait` can, by somebody who says why. `shut` needs nothing more. */
export type Tone = "good" | "wait" | "held" | "busy" | "done" | "shut";

export function statusOf(row: Pick<InvoiceRow, "status" | "rejected_by" | "state" | "decision" | "approvable">): { text: string; tone: Tone } {
  if (row.rejected_by) return { text: row.state ? "Closed" : "Rejected", tone: "shut" };
  switch (row.state) {
    case "approved":
    case "posting":
      return { text: "Posting", tone: "busy" };
    case "unknown":
      return { text: "Checking", tone: "busy" };
    case "posted":
      return { text: "Posted", tone: "done" };
    case "parked":
      return { text: "Stopped", tone: row.approvable ? "wait" : "held" };
    case "refused":
      return { text: "ERP refused", tone: "shut" };
  }
  if (row.status === "reading") return { text: "Reading", tone: "busy" };
  if (row.status === "failed") return { text: "Not read", tone: "held" };
  if (row.decision === "ready") return { text: "Ready", tone: "good" };
  if (row.decision === "review") return { text: "Review", tone: row.approvable ? "wait" : "held" };
  return { text: "Do not pay", tone: "held" };
}

/** The order in which a clerk works: quick ones, then the ones to think about. */
export const GROUPS: { title: string; tones: Tone[] }[] = [
  { title: "Ready to approve", tones: ["good"] },
  { title: "Needs you", tones: ["wait", "held"] },
  { title: "On the way", tones: ["busy"] },
  { title: "Finished", tones: ["done", "shut"] },
];

/** One short line that says why an invoice is where it is. */
export function noteOf(row: InvoiceRow): string {
  const { text, tone } = statusOf(row);
  if (row.state === "posted") return `Bill ${row.bill_id}`;
  if (tone === "good" && row.due_date) return `Due ${row.due_date}`;
  if ((tone === "wait" || tone === "held") && !row.state && row.reasons[0]) return REASON_TITLE[row.reasons[0]] ?? text;
  return text;
}

/** The place on the page that a reason talks about, if there is one. */
export const placeOf = (reason: { code: string; fields: readonly string[] }, invoice: InvoiceDetail): string | undefined =>
  reason.code === "INSTRUCTIONS_IN_DOCUMENT" ? invoice.instructions[0]?.id : reason.fields[0];

export const FIELD_LABEL: Record<string, string> = {
  supplier_name: "Supplier",
  supplier_tax_id: "Tax ID",
  invoice_number: "Invoice number",
  invoice_date: "Invoice date",
  due_date: "Due date",
  po_number: "Purchase order",
  currency: "Currency",
  subtotal: "Subtotal",
  shipping: "Shipping",
  tax: "Tax",
  total: "Total",
  bank_account: "Pay to account",
};

/** Fields that are read together stay together. */
export const FIELD_GROUPS = [
  ["supplier_name", "supplier_tax_id"],
  ["invoice_number", "invoice_date", "due_date", "po_number"],
  ["currency", "subtotal", "shipping", "tax", "total"],
  ["bank_account"],
];

export const REASON_TITLE: Record<string, string> = {
  NOT_AN_INVOICE: "Not an invoice",
  SUPPLIER_BLOCKED: "Supplier is blocked",
  DUPLICATE_INVOICE: "Already posted",
  NO_TEXT_LAYER: "Scanned picture",
  MISSING_FIELD: "Something is missing",
  EVIDENCE_MISMATCH: "Value is not on the page",
  TOTALS_DO_NOT_ADD_UP: "Totals do not add up",
  UNKNOWN_SUPPLIER: "Unknown supplier",
  SUPPLIER_NAME_DIFFERS: "Supplier name differs",
  BANK_ACCOUNT_CHANGED: "Bank account changed",
  CURRENCY_MISMATCH: "Wrong currency",
  DATE_READS_DIFFERENTLY: "Date can mean another day",
  DUE_BEFORE_INVOICE: "Due before it was issued",
  PO_NOT_FOUND: "No such purchase order",
  PO_WRONG_SUPPLIER: "Order of another supplier",
  PO_EXCEEDED: "Above the purchase order",
  POSSIBLE_DUPLICATE: "Looks like a posted bill",
  DATE_IN_FUTURE: "Dated in the future",
  INSTRUCTIONS_IN_DOCUMENT: "Text that gives orders",
  TITLE_OF_ANOTHER_DOCUMENT: "Looks like another document",
};

/** A message of the system as a sentence, however it was written. */
export const asSentence = (text: string): string => text.trim().replace(/^./, (first) => first.toUpperCase()).replace(/([^.!?])$/, "$1.");

/** `1844.38` as `1,844.38`. The text of the page is shown when it is not a plain amount. */
export const grouped = (amount: string): string => (/^\d+\.\d{2}$/.test(amount) ? amount.replace(/\B(?=(\d{3})+\.)/g, ",") : amount);
export const money = (cents: number, currency: string): string => new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code" }).format(cents / 100).replace(/\u00a0/g, " ");
