import type { InvoiceRow } from "./api.ts";

export type Tone = "good" | "wait" | "bad" | "busy" | "done";

export function statusOf(row: Pick<InvoiceRow, "status" | "rejected_by" | "state" | "decision">): { text: string; tone: Tone } {
  if (row.rejected_by) return { text: row.state ? "Closed" : "Rejected", tone: "bad" };
  switch (row.state) {
    case "approved":
    case "posting":
      return { text: "Posting", tone: "busy" };
    case "unknown":
      return { text: "Checking", tone: "busy" };
    case "posted":
      return { text: "Posted", tone: "done" };
    case "parked":
      return { text: "Needs you", tone: "wait" };
    case "refused":
      return { text: "ERP refused", tone: "bad" };
  }
  if (row.status === "reading") return { text: "Reading", tone: "busy" };
  if (row.status === "failed") return { text: "Not read", tone: "bad" };
  if (row.decision === "ready") return { text: "Ready", tone: "good" };
  if (row.decision === "review") return { text: "Review", tone: "wait" };
  return { text: "Do not pay", tone: "bad" };
}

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

export const money = (cents: number, currency: string): string => new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code" }).format(cents / 100).replace(/\u00a0/g, " ");
