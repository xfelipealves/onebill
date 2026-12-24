import { z } from "zod";
import { Bill } from "../domain/bill.ts";

export const FindBillResult = z.object({ bills: z.array(Bill) });

export const PostBillResult = z.object({
  /**
   * `unknown`: the bill may or may not exist. `not_approved`: the grant is not good for this call, nothing was sent.
   * `refused`: the ERP does not accept this bill.
   */
  outcome: z.enum(["posted", "already_posted", "unknown", "not_approved", "refused"]),
  bill_id: z.string().nullable(),
  reason: z.string().nullable(),
});
export type PostBillResult = z.infer<typeof PostBillResult>;
