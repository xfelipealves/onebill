import { createHash, type KeyObject } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import postgres from "postgres";
import type { Sql } from "../db.ts";
import type { BillArgs } from "../domain/bill.ts";
import { checkEvidence } from "../domain/evidence.ts";
import { hashArgs, signGrant } from "../domain/grant.ts";
import { type Extraction, normalizeId, type Segment } from "../domain/invoice.ts";
import { formatCents, parseMoney } from "../domain/money.ts";
import { type Decision, decide, type RuleContext, type Supplier } from "../domain/rules.ts";
import type { Extractor, ReaderInfo } from "../extract/extractor.ts";
import { readSegments } from "../extract/segments.ts";
import type { Erp } from "../mcp/client.ts";

export type Master = Omit<RuleContext, "posted_bills">;

export interface DeskOptions {
  sql: Sql;
  erp: Pick<Erp, "findBills">;
  extract: Extractor;
  master: Master;
  privateKey: KeyObject;
  grantTtlMs: number;
  maxTries: number;
  /** How long to wait before each new look into the ERP, when it did not answer while an invoice was read. */
  lookAgainMs?: number[];
}

export interface StoredDecision extends Decision {
  /** Covers the bill and every reason. A person approves this, so nothing can change behind the screen they saw. */
  seen: string;
}

export type Outcome<T> = ({ ok: true } & T) | { ok: false; status: 404 | 409 | 422; error: string };
const no = (status: 404 | 409 | 422, error: string) => ({ ok: false, status, error }) as const;

const APPROVALS_LOCK = 7_001;

/** Everything a person does with an invoice: hand it in, approve it, reject it. It never posts. */
export function openDesk({ sql, erp, extract, master, privateKey, grantTtlMs, maxTries, lookAgainMs = [500, 2000] }: DeskOptions) {
  const log = (tx: Pick<Sql, "unsafe">, invoiceId: string, kind: string, actor: string, detail = "") =>
    tx.unsafe("insert into events (invoice_id, kind, actor, detail) values ($1, $2, $3, $4)", [invoiceId, kind, actor, detail]);

  /** Asks the rules, with what the ERP and earlier approvals say now. */
  async function assess(db: Pick<Sql, "unsafe">, invoiceId: string, extraction: Extraction | null, segments: readonly Segment[]): Promise<StoredDecision> {
    const found = new Map((extraction ? checkEvidence(extraction, segments) : []).filter((f) => !f.problem).map((f) => [f.field, f.value]));
    const taxId = found.get("supplier_tax_id");
    const supplier: Supplier | undefined = taxId ? master.suppliers.find((s) => normalizeId(s.tax_id) === normalizeId(taxId)) : undefined;

    // What is approved counts from that moment, wherever the poster is with it.
    const operations = await db.unsafe<{ id: string; invoice_id: string; bill: BillArgs }[]>("select id, invoice_id, bill from operations where state <> 'refused'");
    const own = operations.find((o) => o.invoice_id === invoiceId);
    const approved = operations.filter((o) => o !== own).map((o) => o.bill);

    const [number, total] = [found.get("invoice_number"), parseMoney(found.get("total") ?? "")];
    const posted = supplier
      ? [...(number ? await erp.findBills({ supplier_id: supplier.id, invoice_number: number }) : []), ...(total !== null ? await erp.findBills({ supplier_id: supplier.id, total_cents: total }) : [])]
      : [];
    const decision = decide(extraction, segments, {
      ...master,
      purchase_orders: master.purchase_orders.map((order) => {
        const used = approved.filter((b) => b.po_number === order.number).reduce((sum, b) => sum + b.total_cents, 0);
        return { ...order, open_amount: formatCents((parseMoney(order.open_amount) ?? 0) - used) };
      }),
      // A bill that this very approval created is not a duplicate of it.
      posted_bills: [...posted.filter((b) => !own || b.external_ref !== own.id), ...approved].map((b) => ({ ...b, total: formatCents(b.total_cents) })),
    });
    return { ...decision, seen: createHash("sha256").update(JSON.stringify([decision.bill && hashArgs(decision.bill), decision.reasons])).digest("hex") };
  }

  /** An ERP that is slow for a moment should not cost a person a click. Looking twice changes nothing in it. */
  async function assessPatiently(...args: Parameters<typeof assess>): Promise<StoredDecision> {
    for (const wait of lookAgainMs) {
      try {
        return await assess(...args);
      } catch {
        await sleep(wait);
      }
    }
    return assess(...args);
  }

  /** Reads one invoice. A reading that was already paid for is not repeated. */
  async function read(invoiceId: string): Promise<void> {
    const [invoice] = await sql<{ pdf: Buffer; segments: Segment[] | null; extraction: Extraction | null; reader: ReaderInfo | null }[]>`
      select pdf, segments, extraction, reader from invoices where id = ${invoiceId} and status <> 'read'`;
    if (!invoice) return;
    try {
      let { segments, extraction, reader } = invoice;
      if (!segments || !reader) {
        segments = await readSegments(invoice.pdf);
        if (segments.length) ({ extraction, reader } = await extract(segments));
        else reader = { source: "none", model: null, prompt_version: null, cost_usd: null, duration_ms: null };
        await sql`update invoices set segments = ${sql.json(segments as never)}, extraction = ${extraction && sql.json(extraction as never)}, reader = ${sql.json(reader as never)} where id = ${invoiceId}`;
      }
      const decision = await assessPatiently(sql, invoiceId, extraction, segments);
      await sql.begin(async (tx) => {
        await tx`update invoices set status = 'read', error = null, decision = ${tx.json(decision as never)} where id = ${invoiceId}`;
        await log(tx, invoiceId, "read", reader.model ?? "no model", decision.reasons.map((r) => r.code).join(", ") || "No problems found.");
      });
    } catch (error) {
      console.error(`invoice ${invoiceId} was not read:`, error);
      const detail = error instanceof Error ? error.message : String(error);
      await sql.begin(async (tx) => {
        await tx`update invoices set status = 'failed', error = ${detail} where id = ${invoiceId}`;
        await log(tx, invoiceId, "read_failed", "onebill", detail);
      });
    }
  }

  /** Stores the file. The same file handed in twice is the same invoice. */
  async function receive(filename: string, pdf: Buffer): Promise<{ id: string; created: boolean }> {
    const sha256 = createHash("sha256").update(pdf).digest("hex");
    return sql.begin(async (tx) => {
      const [created] = await tx<{ id: string }[]>`insert into invoices ${tx({ filename, sha256, pdf })} on conflict (sha256) do nothing returning id`;
      if (created) {
        await log(tx, created.id, "received", "onebill", filename);
        return { id: created.id, created: true };
      }
      const [existing] = await tx<{ id: string }[]>`select id from invoices where sha256 = ${sha256}`;
      return { id: existing!.id, created: false };
    });
  }

  interface Approval {
    seen: string;
    approver: string;
    note?: string;
    crash_demo?: boolean;
  }

  const newGrant = (operationId: string, argsHash: string, approver: string) =>
    signGrant({ operation_id: operationId, args_hash: argsHash, approver, expires_at: new Date(Date.now() + grantTtlMs).toISOString() }, privateKey);

  async function approve(invoiceId: string, { seen, approver, note, crash_demo = false }: Approval): Promise<Outcome<{ operation_id: string }>> {
    try {
      return await sql.begin(async (tx) => {
        // One approval at a time, so two invoices cannot both spend what is left on a purchase order.
        await tx`select pg_advisory_xact_lock(${APPROVALS_LOCK})`;
        const [invoice] = await tx<{ status: string; rejected_by: string | null; segments: Segment[]; extraction: Extraction | null; decision: StoredDecision }[]>`
          select status, rejected_by, segments, extraction, decision from invoices where id = ${invoiceId}`;
        if (!invoice) return no(404, "There is no such invoice.");
        if (invoice.rejected_by) return no(409, `${invoice.rejected_by} rejected this invoice.`);
        if (invoice.status !== "read") return no(409, "This invoice has not been read yet.");

        const [operation] = await tx<{ id: string; state: string; args_hash: string }[]>`select id, state, args_hash from operations where invoice_id = ${invoiceId} for update`;
        if (operation?.state === "refused") return no(409, "The ERP refused this bill.");
        if (operation && operation.state !== "parked") {
          return invoice.decision.seen === seen ? ({ ok: true, operation_id: operation.id } as const) : no(409, "This invoice was approved from another screen.");
        }

        // The first approval and every later one ask the rules again.
        const decision = await assess(tx, invoiceId, invoice.extraction, invoice.segments);
        await tx`update invoices set decision = ${tx.json(decision as never)} where id = ${invoiceId}`;
        if (!decision.bill) return no(409, `This invoice cannot be approved: ${decision.reasons.map((r) => r.code).join(", ")}.`);
        if (decision.seen !== seen) return no(409, "Something changed since you opened this invoice. Look at it again.");
        if (decision.decision === "review" && !note?.trim()) return no(422, "This invoice needs a note that says why it is fine.");

        const bill: BillArgs = decision.bill;
        const args_hash = hashArgs(bill);
        if (operation) {
          if (operation.args_hash !== args_hash) return no(409, "A different version of this bill was already approved.");
          // Same operation, same reference. Only the permission and the tries are new.
          await tx`update operations set state = 'approved', approver = ${approver}, note = ${note?.trim() || null}, grant_token = ${newGrant(operation.id, args_hash, approver)}, tries_left = ${maxTries}, next_attempt_at = now() where id = ${operation.id}`;
          await log(tx, invoiceId, "approved", approver, `Approved again. ${note?.trim() ?? ""}`.trim());
          return { ok: true, operation_id: operation.id } as const;
        }

        const id = crypto.randomUUID();
        await tx`insert into operations ${tx({
          id, invoice_id: invoiceId, supplier_id: bill.supplier_id, invoice_key: normalizeId(bill.invoice_number),
          bill: tx.json(bill), args_hash, approver, note: note?.trim() || null, grant_token: newGrant(id, args_hash, approver), tries_left: maxTries, crash_demo,
        })}`;
        await log(tx, invoiceId, "approved", approver, note?.trim() ?? "");
        return { ok: true, operation_id: id } as const;
      });
    } catch (error) {
      if (error instanceof postgres.PostgresError && error.constraint_name === "operations_supplier_id_invoice_key_key") return no(409, "Another PDF of this same invoice is already approved.");
      throw error;
    }
  }

  async function reject(invoiceId: string, person: string, note: string): Promise<Outcome<object>> {
    return sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${APPROVALS_LOCK})`;
      // A parked operation can be closed too, for example after somebody typed the bill into the ERP by hand.
      const { count } = await tx`
        update invoices set rejected_by = ${person}
        where id = ${invoiceId} and rejected_by is null and not exists (select 1 from operations where invoice_id = ${invoiceId} and state <> 'parked')`;
      if (count === 0) return no(409, "This invoice is already approved or rejected.");
      await tx`update operations set state = 'refused', last_error = ${`Closed by ${person}.`} where invoice_id = ${invoiceId}`;
      await log(tx, invoiceId, "rejected", person, note);
      return { ok: true } as const;
    });
  }

  return { receive, read, approve, reject };
}
export type Desk = ReturnType<typeof openDesk>;
