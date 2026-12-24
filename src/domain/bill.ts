import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The exact action a person approves. */
export const BillArgs = z.strictObject({
  supplier_id: z.string().min(1),
  invoice_number: z.string().min(1),
  invoice_date: isoDate,
  due_date: isoDate,
  po_number: z.string().min(1),
  currency: z.string().length(3),
  total_cents: z.int().positive(),
  bank_account: z.string().min(1),
});
export type BillArgs = z.infer<typeof BillArgs>;

/** A bill as the ERP stores it. Bills that were typed in by hand have no reference and may miss details. */
export const Bill = z.object({
  id: z.string(),
  external_ref: z.string().nullable(),
  supplier_id: z.string(),
  invoice_number: z.string(),
  invoice_date: isoDate,
  due_date: isoDate.nullable(),
  po_number: z.string().nullable(),
  currency: z.string(),
  total_cents: z.int(),
  bank_account: z.string().nullable(),
});
export type Bill = z.infer<typeof Bill>;

export const sameBill = (args: BillArgs, bill: Bill): boolean =>
  (Object.keys(BillArgs.shape) as (keyof BillArgs)[]).every((key) => args[key] === bill[key]);
