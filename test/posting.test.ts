import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postNext } from "../src/agent/poster.ts";
import type { BillArgs } from "../src/domain/bill.ts";
import { hashArgs, loadPrivateKey, newKeyPair, signGrant } from "../src/domain/grant.ts";
import { type Stack, startStack } from "./stack.ts";

let s: Stack;
beforeAll(async () => void (s = await startStack("test_posting", { maxTries: 3 })));
afterAll(() => s?.stop());

const options = { name: "poster", leaseMs: 5_000, backoffMs: 1 };
const post = () => postNext(s.sql, s.poster, options);
async function drain() {
  for (let i = 0; i < 40; i++) {
    if (!(await post())) {
      const [due] = await s.sql`select 1 from operations where state in ('approved', 'unknown', 'posting')`;
      if (!due) return;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
}
async function approved(id: string) {
  const invoice = await s.handIn(id);
  expect(invoice.decision.decision).toBe("ready");
  const result = await invoice.desk.approve(invoice.invoiceId, { seen: invoice.decision.seen, approver: "Dana" });
  expect(result.ok).toBe(true);
  return { ...invoice, number: invoice.decision.bill!.invoice_number };
}

describe("posting", () => {
  it("creates one bill for one approval, however often it is approved", async () => {
    const { desk, invoiceId, decision, number } = await approved("d01");
    const again = await Promise.all([1, 2, 3].map(() => desk.approve(invoiceId, { seen: decision.seen, approver: "Dana" })));
    expect(new Set(again.map((r) => r.ok && r.operation_id)).size).toBe(1);
    await Promise.all([drain(), drain()]);
    expect(await s.billsFor(number)).toBe(1);
    expect(await s.operation(invoiceId)).toMatchObject({ state: "posted", attempt: 1 });
    expect(await s.events(invoiceId)).toEqual(["received", "read", "approved", "attempt", "posted"]);
  });

  it("finds the bill instead of sending it again when the answer is lost", async () => {
    const { invoiceId, number } = await approved("d02");
    await s.arm({ invoice_number: number, mode: "drop_response" });
    await drain();
    expect(await s.billsFor(number)).toBe(1);
    expect(await s.events(invoiceId)).toEqual(["received", "read", "approved", "attempt", "unknown", "attempt", "posted"]);
  });

  it("sends again with the same reference when the request was lost", async () => {
    const { invoiceId, number } = await approved("d03");
    await s.arm({ invoice_number: number, mode: "drop_request" });
    await drain();
    expect(await s.billsFor(number)).toBe(1);
    expect(await s.events(invoiceId)).toContain("lookup");
  });

  it("ignores a slow worker whose operation another one took over", async () => {
    const { invoiceId, number } = await approved("d07");
    await s.arm({ invoice_number: number, mode: "hold_before_save" });
    const slow = postNext(s.sql, s.poster, { ...options, name: "slow", leaseMs: 1 });
    await new Promise((r) => setTimeout(r, 100));
    await postNext(s.sql, s.poster, { ...options, name: "fast" });
    await s.release(number, true);
    await slow;
    expect(await s.billsFor(number)).toBe(1);
    expect(await s.operation(invoiceId)).toMatchObject({ state: "posted", attempt: 2 });
    expect(await s.events(invoiceId)).toEqual(["received", "read", "approved", "attempt", "silent", "attempt", "lookup", "posted"]);
  });

  it("does not send a parked bill again after somebody typed it into the ERP", async () => {
    const { desk, invoiceId, decision, number } = await approved("h04");
    await s.arm({ invoice_number: number, mode: "unavailable", times: 3 });
    await drain();
    expect((await s.operation(invoiceId)).state).toBe("parked");
    const { bank_account: _, ...typed } = decision.bill!;
    await s.erpSql`insert into bills ${s.erpSql(typed)}`;
    expect(await desk.approve(invoiceId, { seen: decision.seen, approver: "Dana" })).toMatchObject({ ok: false, error: expect.stringContaining("DUPLICATE_INVOICE") });
    expect(await desk.reject(invoiceId, "Dana", "typed by hand")).toMatchObject({ ok: true });
    await drain();
    expect(await s.billsFor(number)).toBe(1);
  });

  it("stops and asks a person when the poster dies during every try", async () => {
    const { invoiceId } = await approved("h03");
    await s.sql`update operations set state = 'posting', attempt = 3, tries_left = 0, lease_until = now() - interval '1 second' where invoice_id = ${invoiceId}`;
    await drain();
    expect(await s.operation(invoiceId)).toMatchObject({ state: "parked", attempt: 3 });
  });

  it("gives an outcome it cannot determine to a person, who can approve again", async () => {
    const { desk, invoiceId, decision, number } = await approved("d04");
    await s.arm({ invoice_number: number, mode: "unavailable", times: 3 });
    await drain();
    const parked = await s.operation(invoiceId);
    expect(parked.state).toBe("parked");
    expect(await s.billsFor(number)).toBe(0);
    await desk.approve(invoiceId, { seen: decision.seen, approver: "Dana" });
    await drain();
    expect(await s.operation(invoiceId)).toMatchObject({ id: parked.id, state: "posted" });
    expect(await s.billsFor(number)).toBe(1);
  });
});

it("asks the person again when the approval expired before the bill was sent", async () => {
  const { desk, invoiceId, decision, number } = await approved("h01");
  const { id } = await s.operation(invoiceId);
  const expired = signGrant({ operation_id: id, args_hash: hashArgs(decision.bill!), approver: "Dana", expires_at: "2020-01-01T00:00:00Z" }, s.privateKey);
  await s.sql`update operations set grant_token = ${expired} where id = ${id}`;
  await drain();
  expect(await s.operation(invoiceId)).toMatchObject({ state: "parked" });
  expect(await s.billsFor(number)).toBe(0);
  await desk.approve(invoiceId, { seen: decision.seen, approver: "Dana" });
  await drain();
  expect(await s.operation(invoiceId)).toMatchObject({ id, state: "posted" });
  expect(await s.billsFor(number)).toBe(1);
});

describe("approval", () => {
  it("refuses a bill that is not the one on the screen", async () => {
    const { desk, invoiceId } = await s.handIn("d05");
    expect(await desk.approve(invoiceId, { seen: "0".repeat(64), approver: "Dana" })).toMatchObject({ ok: false, status: 409 });
    expect(await s.operation(invoiceId)).toBeUndefined();
  });

  it("cannot approve an invoice that a rule holds or rejects", async () => {
    for (const id of ["d11", "d24"]) {
      const { desk, invoiceId, decision } = await s.handIn(id);
      expect(decision.bill).toBeNull();
      expect(await desk.approve(invoiceId, { seen: decision.seen, approver: "Dana", note: "please" })).toMatchObject({ ok: false, status: 409 });
    }
  });

  it("approves an invoice once when it arrives in two files", async () => {
    const [first, second] = [await s.handIn("d08"), await s.handIn("d08", true)];
    expect(second.invoiceId).not.toBe(first.invoiceId);
    expect(second.decision.decision).toBe("ready");
    const approve = ({ desk, invoiceId, decision }: typeof first) => desk.approve(invoiceId, { seen: decision.seen, approver: "Dana" });
    const results = await Promise.all([approve(first), approve(second)]);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
  });

  it("counts what is already approved against the purchase order", async () => {
    const { desk, invoiceId, decision } = await s.handIn("d09");
    const { po_number, total_cents } = decision.bill!;
    const other = await s.handIn("d10");
    await s.sql`insert into operations ${s.sql({ invoice_id: other.invoiceId, supplier_id: "X", invoice_key: "X", bill: s.sql.json({ po_number, total_cents: 100_000_000 - total_cents! }), args_hash: "x", approver: "x", grant_token: "x", tries_left: 0, state: "parked" })}`;
    // The order was used up after the screen was drawn, so the old view cannot be approved, with or without a note.
    expect(await desk.approve(invoiceId, { seen: decision.seen, approver: "Dana", note: "fine" })).toMatchObject({ ok: false, status: 409 });
    const { seen, reasons } = await s.decision(invoiceId);
    expect(reasons.map((r) => r.code)).toEqual(["PO_EXCEEDED"]);
    expect(await desk.approve(invoiceId, { seen, approver: "Dana" })).toMatchObject({ ok: false, status: 422 });
    expect(await desk.approve(invoiceId, { seen, approver: "Dana", note: "agreed by phone" })).toMatchObject({ ok: true });
  });

  it("sees an approved bill as a duplicate before the ERP knows about it", async () => {
    const first = await s.handIn("d17");
    const { total_cents, supplier_id, invoice_date } = first.decision.bill!;
    await s.erpSql`delete from bills where supplier_id = ${supplier_id} and total_cents = ${total_cents}`;
    const other = await s.handIn("h02");
    await s.sql`insert into operations ${s.sql({ invoice_id: other.invoiceId, supplier_id, invoice_key: "TWIN", bill: s.sql.json({ supplier_id, invoice_number: "TWIN", invoice_date, total_cents, currency: "USD", po_number: "none" }), args_hash: "x", approver: "x", grant_token: "x", tries_left: 0, state: "posted" })}`;
    expect(await first.desk.approve(first.invoiceId, { seen: first.decision.seen, approver: "Dana", note: "fine" })).toMatchObject({ ok: false, status: 409 });
    expect((await s.decision(first.invoiceId)).reasons).toEqual([expect.objectContaining({ code: "POSSIBLE_DUPLICATE", detail: expect.stringContaining("TWIN") })]);
  });

  it("cannot approve what somebody rejected", async () => {
    const { desk, invoiceId, decision } = await s.handIn("d06");
    expect((await desk.reject(invoiceId, "Dana", "not ours")).ok).toBe(true);
    expect(await desk.approve(invoiceId, { seen: decision.seen, approver: "Dana" })).toMatchObject({ ok: false, status: 409 });
  });
});

describe("ERP tools", () => {
  const bill: BillArgs = { supplier_id: "SUP-01", invoice_number: "FORGED-1", invoice_date: "2026-11-01", due_date: "2026-12-01", po_number: "PO-7001", currency: "USD", total_cents: 990_000, bank_account: "US-4417-0093-2210" };
  const grant = (change = {}) => ({ operation_id: "op-1", args_hash: hashArgs(bill), approver: "Dana", expires_at: "2999-01-01T00:00:00Z", ...change });

  it("refuses every bill without the right grant, and accepts the same call with it", async () => {
    const stranger = loadPrivateKey(newKeyPair().privateKey);
    const good = signGrant(grant(), s.privateKey);
    const attacks: [string, BillArgs, string][] = [
      ["op-1", bill, ""],
      ["op-1", bill, signGrant(grant(), stranger)],
      ["op-1", bill, signGrant(grant({ expires_at: "2020-01-01T00:00:00Z" }), s.privateKey)],
      ["op-2", bill, good],
      ["op-1", { ...bill, total_cents: 990_001 }, good],
      ["op-1", { ...bill, bank_account: "US-0000" }, good],
    ];
    for (const [operation, args, token] of attacks) expect((await s.poster.postBill(operation, args, token)).outcome).toBe("not_approved");
    expect(await s.billsFor("FORGED-1")).toBe(0);
    expect((await s.poster.postBill("op-1", bill, good)).outcome).toBe("posted");
    expect((await s.poster.postBill("op-1", bill, good)).outcome).toBe("already_posted");
    expect(await s.billsFor("FORGED-1")).toBe(1);
  });

  it("does not pass off part of a list as the whole list", async () => {
    await s.erpSql`insert into bills (supplier_id, invoice_number, invoice_date, currency, total_cents) select 'SUP-99', 'N-' || n, '2026-11-01', 'USD', 100 from generate_series(1, 501) n`;
    await expect(s.reader.findBills({ supplier_id: "SUP-99", total_cents: 100 })).rejects.toThrow(/422/);
    expect(await s.reader.findBills({ supplier_id: "SUP-99", invoice_number: "n 7" })).toHaveLength(1);
  });

  it("does not let the approval side post, or a stranger in", async () => {
    await expect(s.reader.postBill("op-3", bill, signGrant(grant({ operation_id: "op-3" }), s.privateKey))).rejects.toThrow();
    expect((await fetch(s.mcpUrl, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(s.mcpUrl, { method: "POST", body: "{}", headers: { origin: "https://evil.example", authorization: "Bearer post" } })).status).toBe(403);
    expect(await s.billsFor("FORGED-1")).toBe(1);
  });
});

it("keeps the event log append-only", async () => {
  await expect(s.sql`update events set detail = 'x'`).rejects.toThrow(/append-only/);
  await expect(s.sql`delete from events`).rejects.toThrow(/append-only/);
  await expect(s.sql`truncate events`).rejects.toThrow(/append-only/);
});
