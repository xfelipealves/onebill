import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { z } from "zod";
import { type Desk, openDesk, type StoredDecision } from "../agent/desk.ts";
import { connect, type Sql } from "../db.ts";
import type { Bill } from "../domain/bill.ts";
import { checkEvidence } from "../domain/evidence.ts";
import { loadPrivateKey } from "../domain/grant.ts";
import type { Extraction, Segment } from "../domain/invoice.ts";
import { number, required } from "../env.ts";
import type { Extractor, ReaderInfo } from "../extract/extractor.ts";
import { type Erp, erpClient } from "../mcp/client.ts";

const Id = z.uuid();
const Approve = z.strictObject({ seen: z.string(), approver: z.string().trim().min(1).max(80), note: z.string().max(500).optional(), crash_demo: z.boolean().optional() });
const Reject = z.strictObject({ approver: z.string().trim().min(1).max(80), note: z.string().trim().min(1).max(500) });
const LOCAL = new Set(["127.0.0.1", "localhost"]);

export interface InvoiceRow {
  id: string;
  filename: string;
  status: "reading" | "read" | "failed";
  error: string | null;
  decision: StoredDecision["decision"] | null;
  reasons: string[];
  /** Whether there is a bill that a person could approve. */
  approvable: boolean;
  supplier: string | null;
  invoice_number: string | null;
  due_date: string | null;
  total: string | null;
  currency: string | null;
  rejected_by: string | null;
  state: string | null;
  bill_id: string | null;
}
export interface InvoiceDetail {
  id: string;
  filename: string;
  status: InvoiceRow["status"];
  error: string | null;
  rejected_by: string | null;
  reader: ReaderInfo | null;
  decision: StoredDecision | null;
  fields: ReturnType<typeof checkEvidence>;
  instructions: Segment[];
  operation: { id: string; state: string; attempt: number; approver: string; note: string | null; bill_id: string | null; last_error: string | null } | null;
  events: { id: number; kind: string; actor: string; detail: string; at: string }[];
  /** What the ERP itself says, asked again for every view. Null when it does not answer. */
  erp_bills: Bill[] | null;
}

export function buildApi({ sql, desk, erp, demo = false, webRoot }: { sql: Sql; desk: Desk; erp: Pick<Erp, "findBills">; demo?: boolean; webRoot?: string }) {
  const app = Fastify({ bodyLimit: 10 * 1024 * 1024 });

  // There is no sign-in in this version, so only pages served from this machine may call it.
  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (!LOCAL.has(request.hostname.split(":")[0]!) || (origin && new URL(origin).host !== request.headers.host)) await reply.code(403).send({ error: "This service only answers to its own page." });
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) return reply.code(400).send({ error: z.prettifyError(error) });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) console.error(error);
    return reply.code(status).send({ error: status >= 500 ? "Something went wrong. The log has the details." : (error as Error).message });
  });
  app.addContentTypeParser("application/pdf", { parseAs: "buffer" }, (_request, body, done) => done(null, body));

  app.get("/api/invoices", async () => ({
    demo,
    invoices: await sql<InvoiceRow[]>`
      select i.id, i.filename, i.status, i.error, i.rejected_by, i.decision->>'decision' as decision,
             coalesce(jsonb_path_query_array(i.decision, '$.reasons[*].code'), '[]') as reasons,
             coalesce(jsonb_typeof(i.decision->'bill') = 'object', false) as approvable,
             f.supplier, f.invoice_number, f.due_date, f.total, f.currency, o.state, o.bill_id
      from invoices i
      left join operations o on o.invoice_id = i.id
      left join lateral (
        select max(value) filter (where field = 'supplier_name') as supplier, max(value) filter (where field = 'invoice_number') as invoice_number,
               max(value) filter (where field = 'due_date') as due_date,
               max(value) filter (where field = 'total') as total, max(value) filter (where field = 'currency') as currency
        from jsonb_to_recordset(coalesce(i.extraction->'fields', '[]')) as x(field text, value text)
      ) f on true
      order by i.created_at, i.filename`,
  }));

  app.get<{ Params: { id: string } }>("/api/invoices/:id", async (request, reply) => {
    const id = Id.parse(request.params.id);
    const [invoice] = await sql<(Pick<InvoiceDetail, "id" | "filename" | "status" | "error" | "rejected_by" | "reader" | "decision"> & { segments: Segment[] | null; extraction: Extraction | null })[]>`
      select id, filename, status, error, rejected_by, reader, decision, segments, extraction from invoices where id = ${id}`;
    if (!invoice) return reply.code(404).send({ error: "There is no such invoice." });
    const { segments, extraction, ...rest } = invoice;
    const fields = extraction ? checkEvidence(extraction, segments ?? []) : [];
    const [operation = null] = await sql<NonNullable<InvoiceDetail["operation"]>[]>`select id, state, attempt, approver, note, bill_id, last_error from operations where invoice_id = ${id}`;
    const events = await sql<InvoiceDetail["events"]>`select id, kind, actor, detail, at from events where invoice_id = ${id} order by id`;
    // By invoice number and not by operation, so a bill that somebody typed in by hand shows up too.
    const bill = invoice.decision?.bill;
    const erp_bills = operation && bill ? await erp.findBills({ supplier_id: bill.supplier_id, invoice_number: bill.invoice_number }).catch(() => null) : [];
    const detail: InvoiceDetail = { ...rest, fields, instructions: (segments ?? []).filter((s) => extraction?.instruction_segments.includes(s.id)), operation, events: [...events], erp_bills };
    return detail;
  });

  app.get<{ Params: { id: string } }>("/api/invoices/:id/pdf", async (request, reply) => {
    const [row] = await sql<{ pdf: Buffer }[]>`select pdf from invoices where id = ${Id.parse(request.params.id)}`;
    if (!row) return reply.code(404).send({ error: "There is no such invoice." });
    return reply.type("application/pdf").header("content-security-policy", "sandbox").send(row.pdf);
  });

  app.post<{ Querystring: { filename?: string }; Body: Buffer }>("/api/invoices", async (request, reply) => {
    if (!Buffer.isBuffer(request.body) || !request.body.subarray(0, 1024).includes("%PDF-")) return reply.code(415).send({ error: "This is not a PDF." });
    const { id, created } = await desk.receive((request.query.filename ?? "invoice.pdf").slice(0, 200), request.body);
    if (created) void desk.read(id);
    return reply.code(created ? 202 : 200).send({ id, created });
  });

  app.post<{ Params: { id: string } }>("/api/invoices/:id/read", async (request) => (await desk.read(Id.parse(request.params.id)), { ok: true }));

  app.post<{ Params: { id: string } }>("/api/invoices/:id/approve", async (request, reply) => {
    const { crash_demo, ...body } = Approve.parse(request.body);
    const result = await desk.approve(Id.parse(request.params.id), { ...body, crash_demo: demo && crash_demo });
    return result.ok ? result : reply.code(result.status).send(result);
  });

  app.post<{ Params: { id: string } }>("/api/invoices/:id/reject", async (request, reply) => {
    const { approver, note } = Reject.parse(request.body);
    const result = await desk.reject(Id.parse(request.params.id), approver, note);
    return result.ok ? result : reply.code(result.status).send(result);
  });

  if (webRoot && existsSync(webRoot)) void app.register(fastifyStatic, { root: webRoot });
  return app;
}

/** Recordings by default. A live model only when somebody asks for it. */
async function chooseExtractor(): Promise<Extractor> {
  const model = process.env.ONEBILL_MODEL ?? "claude-opus-5-6";
  const { replayExtractor } = await import("../extract/replay.ts");
  const replay = replayExtractor(model, new URL(`../../evals/recordings/${model}/`, import.meta.url));
  if (process.env.ONEBILL_EXTRACTOR !== "api") return replay;
  const { apiExtractor } = await import("../extract/api.ts");
  const live = apiExtractor(model);
  return (segments) => replay(segments).catch(() => live(segments));
}

if (import.meta.main) {
  const sql = connect(required("DATABASE_URL"));
  const erp = erpClient(required("MCP_URL"), required("MCP_READ_TOKEN"), number("MCP_TIMEOUT_MS", 3000));
  const desk = openDesk({
    sql, erp,
    extract: await chooseExtractor(),
    master: JSON.parse(readFileSync(new URL("../../data/master.json", import.meta.url), "utf8")),
    privateKey: loadPrivateKey(required("GRANT_PRIVATE_KEY")),
    grantTtlMs: number("GRANT_TTL_MS", 15 * 60_000),
    maxTries: number("MAX_TRIES", 8),
  });
  const app = buildApi({ sql, desk, erp, demo: process.env.ONEBILL_DEMO === "1", webRoot: fileURLToPath(new URL("../../dist", import.meta.url)) });
  await app.listen({ host: "127.0.0.1", port: number("API_PORT", 4100) });
  console.log("api ready");
  // Finish what a restart interrupted.
  for (const { id } of await sql<{ id: string }[]>`select id from invoices where status = 'reading'`) void desk.read(id);
}
