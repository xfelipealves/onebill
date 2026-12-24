import { z } from "zod";
import { Bill } from "../domain/bill.ts";

export const FindBillResult = z.object({ bills: z.array(Bill) });

export const PostBillResult = z.object({
  /** `unknown` means the bill may or may not exist. */
  outcome: z.enum(["posted", "already_posted", "unknown", "refused"]),
  bill_id: z.string().nullable(),
  reason: z.string().nullable(),
});
export type PostBillResult = z.infer<typeof PostBillResult>;
