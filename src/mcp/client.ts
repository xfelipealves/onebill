import { Client, SdkError, SdkErrorCode, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Bill, BillArgs } from "../domain/bill.ts";
import { FindBillResult, PostBillResult } from "./schema.ts";

export interface Erp {
  findBills(query: { operation_id: string } | { supplier_id: string; invoice_number: string } | { supplier_id: string; total_cents: number }): Promise<Bill[]>;
  postBill(operationId: string, bill: BillArgs, grant: string): Promise<PostBillResult>;
}

/** A person reads this message on the screen. What really happened stays in `cause`. */
const plain = (error: unknown) =>
  new Error(error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout ? "The ERP tools did not answer in time." : "The ERP tools gave no usable answer.", { cause: error });

/** Calls the ERP tools. Any error here means the outcome is not known. */
export function erpClient(url: string, token: string, timeoutMs: number): Erp {
  let connected: Promise<Client> | undefined;
  const connect = () => {
    connected ??= (async () => {
      const client = new Client({ name: "onebill", version: "0.1.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
      await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }), { timeout: timeoutMs });
      return client;
    })().catch((error: unknown) => {
      connected = undefined;
      throw error;
    });
    return connected;
  };
  async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
    const result = await connect().then((client) => client.callTool({ name, arguments: args }, { timeout: timeoutMs })).catch((error: unknown) => {
      throw plain(error);
    });
    if (result.isError) throw new Error(result.content.map((part) => (part.type === "text" ? part.text : "")).join(" ").trim() || `${name} failed.`);
    return result.structuredContent;
  }
  return {
    findBills: async (query) => FindBillResult.parse(await call("find_bill", query)).bills,
    postBill: async (operation_id, bill, grant) => PostBillResult.parse(await call("post_bill", { operation_id, bill, grant })),
  };
}
