import { createHash, type KeyObject } from "node:crypto";
import { createServer } from "node:http";
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer, OAuthError, OAuthErrorCode, requireBearerAuth, requireScopes } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Bill, BillArgs } from "../domain/bill.ts";
import { loadPublicKey, verifyGrant } from "../domain/grant.ts";
import { number, required } from "../env.ts";
import { FindBillResult, PostBillResult } from "./schema.ts";

export interface McpOptions {
  erpUrl: string;
  erpApiKey: string;
  erpTimeoutMs: number;
  /** The server can check an approval. It cannot make one. */
  publicKey: KeyObject;
  tokens: { token: string; clientId: string; scopes: string[] }[];
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Why a call to the ERP has no result, in words for the person who reads the log on the screen. */
const trouble = (error: unknown): string => (error instanceof Error && error.name === "TimeoutError" ? "the ERP did not answer in time" : "the ERP gave no usable answer");

/** The only way to the ERP. It refuses to post a bill without a person's grant for that exact bill. */
export function buildMcp(options: McpOptions) {
  const erp = (path: string, init: RequestInit = {}) =>
    fetch(new URL(path, options.erpUrl), {
      ...init,
      headers: { "x-api-key": options.erpApiKey, "content-type": "application/json" },
      signal: AbortSignal.timeout(options.erpTimeoutMs),
    });

  async function postBill(operationId: string, bill: BillArgs, grant: string): Promise<PostBillResult> {
    const check = verifyGrant(grant, operationId, bill, options.publicKey);
    if (!check.ok) return { outcome: "not_approved", bill_id: null, reason: check.reason };
    try {
      const response = await erp("/bills", { method: "POST", body: JSON.stringify({ external_ref: operationId, bill }) });
      if (response.status === 201 || response.status === 200) {
        const saved = z.object({ bill: Bill }).parse(await response.json()).bill;
        return { outcome: response.status === 201 ? "posted" : "already_posted", bill_id: saved.id, reason: null };
      }
      if (response.status === 409 || response.status === 422) return { outcome: "refused", bill_id: null, reason: `the ERP answered ${response.status}` };
      return { outcome: "unknown", bill_id: null, reason: `the ERP answered ${response.status}` };
    } catch (error) {
      // The request may have been saved before the connection failed, so this is not a failure to post.
      return { outcome: "unknown", bill_id: null, reason: trouble(error) };
    }
  }

  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "onebill-erp", version: "0.1.0" });
    server.registerTool(
      "find_bill",
      {
        description: "Finds bills in the ERP by the operation that created them, or by supplier with an invoice number or a total. Use it before repeating a post whose outcome is unknown.",
        inputSchema: z
          .strictObject({ operation_id: z.string().optional(), supplier_id: z.string().optional(), invoice_number: z.string().optional(), total_cents: z.int().optional() })
          .refine((q) => q.operation_id || (q.supplier_id && (q.invoice_number || q.total_cents !== undefined)), "Give an operation_id, or a supplier_id with an invoice_number or a total_cents."),
        outputSchema: FindBillResult,
        annotations: { readOnlyHint: true },
        scopeChallenge: requireScopes("ap:read"),
      },
      async ({ operation_id, supplier_id, invoice_number, total_cents }) => {
        const query = new URLSearchParams();
        if (operation_id) query.set("external_ref", operation_id);
        if (supplier_id) query.set("supplier_id", supplier_id);
        if (invoice_number) query.set("invoice_number", invoice_number);
        if (total_cents !== undefined) query.set("total_cents", String(total_cents));
        const response = await erp(`/bills?${query}`).catch((error: unknown) => {
          throw new Error(trouble(error), { cause: error });
        });
        if (!response.ok) throw new Error(`the ERP answered ${response.status}`);
        const found = FindBillResult.parse(await response.json());
        return { structuredContent: found, content: [{ type: "text", text: JSON.stringify(found) }] };
      },
    );
    server.registerTool(
      "post_bill",
      {
        description: "Creates one bill in the ERP. Needs a grant signed for this operation and these exact arguments. The outcome `unknown` means the bill may exist.",
        inputSchema: z.strictObject({ operation_id: z.string().min(1), bill: BillArgs, grant: z.string() }),
        outputSchema: PostBillResult,
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
        scopeChallenge: requireScopes("ap:post"),
      },
      async ({ operation_id, bill, grant }) => {
        const result = await postBill(operation_id, bill, grant);
        return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
      },
    );
    return server;
  });

  // Static tokens, one per process. OAuth belongs to a later slice.
  const known = new Map(options.tokens.map(({ token, ...client }) => [sha256(token), client]));
  const gate = requireBearerAuth({
    verifier: {
      verifyAccessToken: async (token) => {
        const client = known.get(sha256(token));
        if (!client) throw new OAuthError(OAuthErrorCode.InvalidToken, "unknown token");
        return { token, ...client, expiresAt: Math.floor(Date.now() / 1000) + 60 };
      },
    },
  });

  const listener = toNodeHandler({
    fetch: async (request) => {
      const auth = await gate(request);
      return auth instanceof Response ? auth : handler.fetch(request, { authInfo: auth });
    },
  });
  const hostOk = localhostHostValidation();
  const originOk = localhostOriginValidation();
  return createServer((request, response) => {
    if (hostOk(request, response) && originOk(request, response)) void listener(request, response);
  });
}

if (import.meta.main) {
  const server = buildMcp({
    erpUrl: required("ERP_URL"),
    erpApiKey: required("ERP_API_KEY"),
    erpTimeoutMs: number("ERP_TIMEOUT_MS", 2000),
    publicKey: loadPublicKey(required("GRANT_PUBLIC_KEY")),
    tokens: [
      { token: required("MCP_READ_TOKEN"), clientId: "approval-api", scopes: ["ap:read"] },
      { token: required("MCP_POST_TOKEN"), clientId: "poster", scopes: ["ap:read", "ap:post"] },
    ],
  });
  server.listen(number("MCP_PORT", 4102), "127.0.0.1", () => console.log("mcp ready"));
}
