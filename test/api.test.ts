import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { openDesk } from "../src/agent/desk.ts";
import { buildApi, type InvoiceDetail } from "../src/api/server.ts";
import { loadPublicKey, newKeyPair } from "../src/domain/grant.ts";
import { type Erp, erpClient } from "../src/mcp/client.ts";
import { buildMcp } from "../src/mcp/server.ts";
import { labels, master, pdfOf, perfectExtractor } from "./perfect-reader.ts";
import { type Stack, startStack } from "./stack.ts";

let s: Stack;
let app: ReturnType<typeof buildApi>;
const label = labels.find((l) => l.id === "d01")!;

beforeAll(async () => {
  s = await startStack("test_api");
  const desk = openDesk({ sql: s.sql, erp: s.reader, extract: perfectExtractor(label), master, privateKey: s.privateKey, grantTtlMs: 60_000, maxTries: 3 });
  app = buildApi({ sql: s.sql, desk, erp: s.reader });
});
afterAll(async () => {
  await app?.close();
  await s?.stop();
});

const upload = (body: Buffer) => app.inject({ method: "POST", url: "/api/invoices?filename=a.pdf", headers: { "content-type": "application/pdf" }, payload: body });
const detail = async (id: string) => (await app.inject(`/api/invoices/${id}`)).json() as InvoiceDetail;

it("takes a PDF once, shows where each value is, and approves what was on the screen", async () => {
  const { id, created } = (await upload(pdfOf(label))).json() as { id: string; created: boolean };
  expect(created).toBe(true);
  expect((await upload(pdfOf(label))).json()).toEqual({ id, created: false });
  await expect.poll(async () => (await detail(id)).status).toBe("read");

  const invoice = await detail(id);
  expect(invoice.fields.find((f) => f.field === "total")).toMatchObject({ value: "281.56", problem: null, segment: { page: 1 } });
  const approve = (body: object) => app.inject({ method: "POST", url: `/api/invoices/${id}/approve`, payload: body });
  expect((await approve({ seen: "x", approver: "Dana" })).statusCode).toBe(409);
  expect((await approve({ seen: invoice.decision!.seen, approver: "  " })).statusCode).toBe(400);
  // Asking for a crash does nothing outside the demo.
  expect((await approve({ seen: invoice.decision!.seen, approver: "Dana", crash_demo: true })).statusCode).toBe(200);
  const [operation] = await s.sql`select crash_demo from operations where invoice_id = ${id}`;
  expect(operation).toEqual({ crash_demo: false });
  expect((await detail(id)).operation).toMatchObject({ state: "approved", approver: "Dana" });
  expect(JSON.stringify(await detail(id))).not.toContain("grant_token");
});

it("refuses files that are not PDFs and pages that are not its own", async () => {
  expect((await upload(Buffer.from("hello"))).statusCode).toBe(415);
  expect((await app.inject({ url: "/api/invoices", headers: { origin: "https://evil.example" } })).statusCode).toBe(403);
  expect((await app.inject({ url: "/api/invoices", headers: { host: "evil.example" } })).statusCode).toBe(403);
  expect((await app.inject("/api/invoices")).statusCode).toBe(200);
});

/** Reads one invoice with an ERP that fails the first few times. */
async function readWith(id: string, failures: number) {
  let calls = 0;
  const erp: Pick<Erp, "findBills"> = { findBills: async (query) => (calls++ < failures ? Promise.reject(new Error("The ERP tools did not answer in time.")) : s.reader.findBills(query)) };
  const other = labels.find((l) => l.id === id)!;
  const desk = openDesk({ sql: s.sql, erp, extract: perfectExtractor(other), master, privateKey: s.privateKey, grantTtlMs: 60_000, maxTries: 3, lookAgainMs: [1, 1] });
  const { id: invoiceId } = await desk.receive(other.file, pdfOf(other));
  await desk.read(invoiceId);
  return { desk, invoiceId };
}

it("looks again when the ERP is slow for a moment", async () => {
  const { invoiceId } = await readWith("d02", 2);
  expect(await detail(invoiceId)).toMatchObject({ status: "read", decision: { decision: "ready" } });
});

it("says in plain words that it could not read, and can try again", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const { desk, invoiceId } = await readWith("d03", 3);
  expect(quiet).toHaveBeenCalledOnce();
  quiet.mockRestore();
  expect(await detail(invoiceId)).toMatchObject({ status: "failed", decision: null, error: "The ERP tools did not answer in time." });
  await desk.read(invoiceId);
  expect(await detail(invoiceId)).toMatchObject({ status: "read", error: null });
});

it("never shows the raw error of a tool", async () => {
  const mcp = buildMcp({ erpUrl: "http://127.0.0.1:1", erpApiKey: "x", erpTimeoutMs: 200, publicKey: loadPublicKey(newKeyPair().publicKey), tokens: [{ token: "read", clientId: "test", scopes: ["ap:read"] }] });
  await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/`;
  const look = (token: string) => erpClient(url, token, 2000).findBills({ operation_id: "op" });
  await expect(look("read")).rejects.toThrow(/^the ERP gave no usable answer$/);
  await expect(look("stranger")).rejects.toThrow(/^The ERP tools gave no usable answer\.$/);
  mcp.closeAllConnections();
  mcp.close();
});
