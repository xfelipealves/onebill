import { timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import Fastify, { type FastifyReply } from "fastify";
import { type Bill, BillArgs, sameBill } from "../domain/bill.ts";
import { connect, type Sql } from "../db.ts";
import { number, required } from "../env.ts";
import { type Fault, Faults } from "./faults.ts";

const MOST_BILLS = 500;

/**
 * A stand-in for an accounting system. It does two useful things and no more: it keeps the caller's
 * reference unique, and it can look a bill up by that reference. It does not stop two bills with the
 * same invoice number, so a careless client can create duplicates.
 */
export function buildErp(sql: Sql, options: { apiKey: string; faults?: boolean }) {
  const app = Fastify();
  const faults = new Faults();
  const key = Buffer.from(options.apiKey);

  app.addHook("onRequest", async (request, reply) => {
    const given = Buffer.from(String(request.headers["x-api-key"] ?? ""));
    if (given.length !== key.length || !timingSafeEqual(given, key)) await reply.code(401).send({ error: "bad API key" });
  });

  const columns = sql`id::text, external_ref, supplier_id, invoice_number, invoice_date, due_date, po_number, currency, total_cents, bank_account`;

  async function save(ref: string | null, args: BillArgs): Promise<{ status: 200 | 201 | 409; bill: Bill }> {
    const unique_ref = faults.hasUniqueKey(args.invoice_number) ? ref : null;
    const [created] = await sql<Bill[]>`
      insert into bills ${sql({ external_ref: ref, unique_ref, ...args })}
      on conflict (unique_ref) do nothing returning ${columns}`;
    if (created) return { status: 201, bill: created };
    const [existing] = await sql<Bill[]>`select ${columns} from bills where unique_ref = ${ref}`;
    if (!existing) throw new Error(`Reference ${ref} conflicts with a bill that is not there.`);
    return { status: sameBill(args, existing) ? 200 : 409, bill: existing };
  }

  app.post<{ Body: { external_ref?: string; bill: unknown } }>("/bills", async (request, reply) => {
    const parsed = BillArgs.safeParse(request.body?.bill);
    if (!parsed.success) return reply.code(422).send({ error: "invalid bill" });
    const args = parsed.data;
    const ref = request.body.external_ref ?? null;
    const fault = faults.take(args.invoice_number);

    if (fault?.mode === "unavailable") return reply.code(503).send({ error: "maintenance" });
    if (fault?.mode === "drop_request") return hangUp(reply);
    if (fault?.mode === "hold_before_save") {
      fault.reached += 1;
      if (!(await fault.released)) return hangUp(reply);
    }
    if (fault?.mode === "slow") await sleep(fault.delay_ms);
    const { status, bill } = await save(ref, args);
    if (fault?.mode === "slow") await sleep(fault.delay_ms);
    if (fault) fault.finished += 1;
    if (fault?.mode === "drop_response") return hangUp(reply);
    if (fault?.mode === "hold_after_save") {
      fault.reached += 1;
      await fault.released;
    }
    return reply.code(status).send(status === 409 ? { error: "this reference belongs to a different bill" } : { bill });
  });

  /** Invoice numbers match whatever their spaces, dashes and case. */
  app.get<{ Querystring: { external_ref?: string; supplier_id?: string; invoice_number?: string; total_cents?: string } }>("/bills", async (request, reply) => {
    const { external_ref = null, supplier_id = null, invoice_number = null, total_cents = null } = request.query;
    const bills = await sql<Bill[]>`
      select ${columns} from bills
      where (${external_ref}::text is null or external_ref = ${external_ref})
        and (${supplier_id}::text is null or supplier_id = ${supplier_id})
        and (${invoice_number}::text is null or regexp_replace(upper(invoice_number), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(${invoice_number}), '[^A-Z0-9]', '', 'g'))
        and (${total_cents}::bigint is null or total_cents = ${total_cents}::bigint)
      order by id desc limit ${MOST_BILLS + 1}`;
    // Part of a list looks the same as a whole one, and a duplicate could be in the missing part.
    return bills.length > MOST_BILLS ? reply.code(422).send({ error: "too many bills match" }) : { bills };
  });

  if (options.faults) {
    app.post<{ Body: Fault }>("/_fault", async (request) => (faults.arm(request.body), { ok: true }));
    app.get<{ Querystring: { invoice_number: string } }>("/_fault", async (request) => faults.progress(request.query.invoice_number));
    app.post<{ Body: { invoice_number: string; save: boolean } }>("/_fault/release", async (request) => (faults.release(request.body.invoice_number, request.body.save), { ok: true }));
  }
  return app;
}

function hangUp(reply: FastifyReply): FastifyReply {
  reply.hijack();
  reply.raw.destroy();
  return reply;
}

if (import.meta.main) {
  const app = buildErp(connect(required("ERP_DATABASE_URL")), { apiKey: required("ERP_API_KEY"), faults: process.env.ONEBILL_FAULTS === "1" });
  await app.listen({ host: "127.0.0.1", port: number("ERP_PORT", 4101) });
  console.log("erp ready");
}
