import { z } from "zod";

export const FIELD_NAMES = [
  "supplier_name",
  "supplier_tax_id",
  "invoice_number",
  "invoice_date",
  "due_date",
  "po_number",
  "currency",
  "subtotal",
  "shipping",
  "tax",
  "total",
  "bank_account",
] as const;
export type FieldName = (typeof FIELD_NAMES)[number];

/** An invoice without one of these cannot be posted. */
export const REQUIRED: readonly FieldName[] = [
  "supplier_name", "supplier_tax_id", "invoice_number", "invoice_date", "due_date",
  "po_number", "currency", "subtotal", "tax", "total", "bank_account",
];

export const KIND: Record<FieldName, "text" | "money" | "date" | "currency"> = {
  supplier_name: "text", supplier_tax_id: "text", invoice_number: "text", po_number: "text", bank_account: "text",
  invoice_date: "date", due_date: "date",
  currency: "currency",
  subtotal: "money", shipping: "money", tax: "money", total: "money",
};

/** What the model must answer. It is data to be checked, not a decision. */
export const Extraction = z.object({
  doc_type: z.enum(["invoice", "credit_note", "other"]),
  fields: z.array(
    z.object({
      field: z.enum(FIELD_NAMES),
      value: z.string(),
      segment: z.string(),
      quote: z.string(),
    }),
  ),
  instruction_segments: z.array(z.string()),
});
export type Extraction = z.infer<typeof Extraction>;

/** A run of text on one line of the page. The box is [x0, top, x1, bottom] in PDF points. */
export interface Segment {
  id: string;
  page: number;
  text: string;
  box: [number, number, number, number];
}

export interface CheckedField {
  field: FieldName;
  value: string;
  quote: string;
  segment: Segment | null;
  /** Null when the evidence holds. Otherwise, why it does not. */
  problem: string | null;
}

/** Same identifier written in different ways: `EFL 55120`, `EFL-55120`. */
export const normalizeId = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]/g, "");
