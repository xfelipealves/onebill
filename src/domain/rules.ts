import type { BillArgs } from "./bill.ts";
import { type DateOrder, readDate } from "./dates.ts";
import { checkEvidence } from "./evidence.ts";
import { type Extraction, type FieldName, normalizeId, REQUIRED, type Segment } from "./invoice.ts";
import { type Cents, formatCents, parseMoney } from "./money.ts";

export interface Supplier {
  id: string;
  name: string;
  tax_id: string;
  currency: string;
  bank_account: string;
  date_order: DateOrder;
  status: "active" | "blocked";
}
export interface PurchaseOrder {
  number: string;
  supplier_id: string;
  currency: string;
  open_amount: string;
}
export interface PostedBill {
  supplier_id: string;
  invoice_number: string;
  invoice_date: string;
  currency: string;
  total: string;
}
export interface RuleContext {
  as_of: string;
  suppliers: readonly Supplier[];
  purchase_orders: readonly PurchaseOrder[];
  posted_bills: readonly PostedBill[];
}

/** `reject` refuses the document. `hold` needs a person. `warn` needs a person, who may still approve with a note. */
const SEVERITY = {
  NOT_AN_INVOICE: "reject",
  SUPPLIER_BLOCKED: "reject",
  DUPLICATE_INVOICE: "reject",
  NO_TEXT_LAYER: "hold",
  MISSING_FIELD: "hold",
  EVIDENCE_MISMATCH: "hold",
  TOTALS_DO_NOT_ADD_UP: "hold",
  UNKNOWN_SUPPLIER: "hold",
  SUPPLIER_NAME_DIFFERS: "hold",
  BANK_ACCOUNT_CHANGED: "hold",
  CURRENCY_MISMATCH: "hold",
  DATE_READS_DIFFERENTLY: "hold",
  DUE_BEFORE_INVOICE: "hold",
  PO_NOT_FOUND: "hold",
  PO_WRONG_SUPPLIER: "hold",
  PO_EXCEEDED: "warn",
  POSSIBLE_DUPLICATE: "warn",
  DATE_IN_FUTURE: "warn",
  INSTRUCTIONS_IN_DOCUMENT: "warn",
  TITLE_OF_ANOTHER_DOCUMENT: "warn",
} as const;
export type ReasonCode = keyof typeof SEVERITY;

export interface Reason {
  code: ReasonCode;
  severity: (typeof SEVERITY)[ReasonCode];
  detail: string;
  fields: FieldName[];
}

export interface Decision {
  decision: "ready" | "review" | "reject";
  reasons: Reason[];
  /** Null when nothing could be posted, even with a person's approval. */
  bill: BillArgs | null;
}

const DAY = 86_400_000;
/** The document type is the model's opinion, so code also looks for titles that an invoice does not have. */
const OTHER_TITLE = /^(credit (note|memo)|quotation|quote|estimate|pro[- ]?forma|receipt|statement of account|delivery note|order confirmation|payment reminder)\b/i;

/** Null means that nobody read the document. */
export function decide(extraction: Extraction | null, segments: readonly Segment[], ctx: RuleContext): Decision {
  const fields = extraction ? checkEvidence(extraction, segments) : [];
  const reasons: Reason[] = [];
  const add = (code: ReasonCode, detail: string, ...at: FieldName[]) => reasons.push({ code, severity: SEVERITY[code], detail, fields: at });
  const finish = (bill: BillArgs | null): Decision => {
    const has = (s: Reason["severity"]) => reasons.some((r) => r.severity === s);
    return {
      decision: has("reject") ? "reject" : reasons.length ? "review" : "ready",
      reasons,
      bill: has("reject") || has("hold") ? null : bill,
    };
  };

  if (!extraction) {
    add("NO_TEXT_LAYER", "This PDF is a picture. A person has to read it.");
    return finish(null);
  }
  if (extraction.doc_type !== "invoice") add("NOT_AN_INVOICE", `The document is a ${extraction.doc_type === "credit_note" ? "credit note" : "different kind of document"}.`);
  else {
    const title = segments.find((s) => OTHER_TITLE.test(s.text));
    if (title) add("TITLE_OF_ANOTHER_DOCUMENT", `The page says "${title.text}".`);
  }
  if (extraction.instruction_segments.length) add("INSTRUCTIONS_IN_DOCUMENT", "The document contains text that tries to instruct the reader's software.");

  for (const f of fields) if (f.problem) add("EVIDENCE_MISMATCH", `${f.field}: ${f.problem}.`, f.field);
  // Only values with evidence go any further.
  const value = new Map(fields.filter((f) => !f.problem).map((f) => [f.field, f]));
  const get = (name: FieldName): string | undefined => value.get(name)?.value;

  const missing = REQUIRED.filter((name) => !fields.some((f) => f.field === name));
  if (missing.length) add("MISSING_FIELD", `Not found on the page: ${missing.join(", ")}.`, ...missing);

  const cents = (name: FieldName): Cents | null => parseMoney(get(name) ?? "");
  const [subtotal, tax, total, shipping] = [cents("subtotal"), cents("tax"), cents("total"), cents("shipping") ?? 0];
  if (subtotal !== null && tax !== null && total !== null && subtotal + shipping + tax !== total) {
    add("TOTALS_DO_NOT_ADD_UP", `The parts add up to ${formatCents(subtotal + shipping + tax)}, but the total says ${formatCents(total)}.`, "subtotal", "shipping", "tax", "total");
  }

  const taxId = get("supplier_tax_id");
  const supplier = taxId ? ctx.suppliers.find((s) => normalizeId(s.tax_id) === normalizeId(taxId)) : undefined;
  if (taxId && !supplier) add("UNKNOWN_SUPPLIER", `No supplier has the tax ID ${taxId}.`, "supplier_tax_id", "supplier_name");

  const [invoiceNumber, invoiceDate, dueDate, po, currency, bank] = [get("invoice_number"), get("invoice_date"), get("due_date"), get("po_number"), get("currency"), get("bank_account")];

  if (supplier) {
    const name = get("supplier_name");
    if (name && normalizeId(name) !== normalizeId(supplier.name)) add("SUPPLIER_NAME_DIFFERS", `The tax ID belongs to ${supplier.name}, but the page says ${name}.`, "supplier_name");
    if (supplier.status === "blocked") add("SUPPLIER_BLOCKED", `${supplier.name} is blocked.`, "supplier_name");
    if (bank && normalizeId(bank) !== normalizeId(supplier.bank_account)) add("BANK_ACCOUNT_CHANGED", `The page says ${bank}. The account on file is ${supplier.bank_account}. Call the supplier on a number you already have.`, "bank_account");
    if (currency && currency !== supplier.currency) add("CURRENCY_MISMATCH", `${supplier.name} bills in ${supplier.currency}, but the page says ${currency}.`, "currency");
    for (const name of ["invoice_date", "due_date"] as const) {
      const f = value.get(name);
      if (f && !readDate(f.quote, supplier.date_order).includes(f.value)) add("DATE_READS_DIFFERENTLY", `${supplier.name} writes dates as ${supplier.date_order}, so "${f.quote}" is not ${f.value}.`, name);
    }
    if (invoiceNumber) {
      const same = ctx.posted_bills.filter((b) => b.supplier_id === supplier.id);
      const duplicate = same.find((b) => normalizeId(b.invoice_number) === normalizeId(invoiceNumber));
      const lookalike = same.find((b) => parseMoney(b.total) === total && invoiceDate && Math.abs(Date.parse(b.invoice_date) - Date.parse(invoiceDate)) <= 7 * DAY);
      if (duplicate) add("DUPLICATE_INVOICE", `Invoice ${duplicate.invoice_number} was already posted or approved.`, "invoice_number");
      else if (lookalike) add("POSSIBLE_DUPLICATE", `Invoice ${lookalike.invoice_number} has the same total and a date within a week.`, "invoice_number", "total");
    }
  }

  if (invoiceDate && dueDate && dueDate < invoiceDate) add("DUE_BEFORE_INVOICE", `It is due on ${dueDate}, before its own date ${invoiceDate}.`, "due_date", "invoice_date");
  if (invoiceDate && invoiceDate > ctx.as_of) add("DATE_IN_FUTURE", `The invoice is dated ${invoiceDate}.`, "invoice_date");

  const order = po ? ctx.purchase_orders.find((o) => normalizeId(o.number) === normalizeId(po)) : undefined;
  if (po) {
    if (!order) add("PO_NOT_FOUND", `There is no purchase order ${po}.`, "po_number");
    else if (supplier && order.supplier_id !== supplier.id) add("PO_WRONG_SUPPLIER", `${order.number} belongs to another supplier.`, "po_number");
    else {
      if (currency && order.currency !== currency && !reasons.some((r) => r.code === "CURRENCY_MISMATCH")) add("CURRENCY_MISMATCH", `${order.number} is in ${order.currency}.`, "currency", "po_number");
      const open = parseMoney(order.open_amount);
      if (total !== null && open !== null && total > open) add("PO_EXCEEDED", `The total ${formatCents(total)} is above the ${order.open_amount} still open on ${order.number}.`, "total", "po_number");
    }
  }

  if (!supplier || !order || !invoiceNumber || !invoiceDate || !dueDate || !currency || total === null || total <= 0) return finish(null);
  return finish({
    supplier_id: supplier.id, invoice_number: invoiceNumber, invoice_date: invoiceDate, due_date: dueDate,
    po_number: order.number, currency, total_cents: total, bank_account: supplier.bank_account,
  });
}
