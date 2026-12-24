import { afterAll, beforeAll, expect, it } from "vitest";
import { openDesk } from "../src/agent/desk.ts";
import { buildApi, type InvoiceDetail } from "../src/api/server.ts";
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
  expect((await approve({ args_hash: "x", approver: "Dana" })).statusCode).toBe(409);
  expect((await approve({ args_hash: invoice.decision!.args_hash, approver: "  " })).statusCode).toBe(400);
  // Asking for a crash does nothing outside the demo.
  expect((await approve({ args_hash: invoice.decision!.args_hash, approver: "Dana", crash_demo: true })).statusCode).toBe(200);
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
