import { describe, expect, it } from "vitest";
import type { BillArgs } from "../src/domain/bill.ts";
import { readDate } from "../src/domain/dates.ts";
import { checkEvidence } from "../src/domain/evidence.ts";
import { hashArgs, loadPrivateKey, loadPublicKey, newKeyPair, signGrant, verifyGrant } from "../src/domain/grant.ts";
import type { Extraction, FieldName, Segment } from "../src/domain/invoice.ts";
import { formatCents, parseMoney } from "../src/domain/money.ts";
import { decide, type RuleContext } from "../src/domain/rules.ts";

describe("money", () => {
  it.each([
    ["$1,234.50", 123450], ["1.234,50 €", 123450], ["GBP 976.20", 97620], ["USD 0.00", 0], ["12,345,678.90", 1234567890], ["976,20", 97620], ["1 188.00", 118800], ["1'188.00", 118800], ["-$5.00", -500], ["US$5.00", 500],
  ])("reads %s", (text, cents) => expect(parseMoney(text)).toBe(cents));
  it.each(["1,234", "12", "1.234.567", "1,23,456.00", "1.2.34", "", "abc", "(281.56)", "281.56 CR", "281.56-", "4 $38.40", "1,234 567.00"])("refuses to guess %j", (text) => expect(parseMoney(text)).toBeNull());
  it("prints cents", () => expect([5, 97620, -150].map(formatCents)).toEqual(["0.05", "976.20", "-1.50"]));
});

describe("dates", () => {
  it("keeps both readings of a slash date until the supplier's order is known", () => {
    expect(readDate("03/11/2026")).toEqual(["2026-03-11", "2026-11-03"]);
    expect(readDate("03/11/2026", "DMY")).toEqual(["2026-11-03"]);
  });
  it.each([["2026-11-17"], ["17.11.2026"], ["17 Nov 2026"], ["November 17, 2026"], ["11/17/2026"]])("reads %s", (text) => expect(readDate(text)).toEqual(["2026-11-17"]));
  it.each(["31.02.2026", "2026-13-01", "soon"])("refuses %s", (text) => expect(readDate(text)).toEqual([]));
});

const seg = (id: string, text: string): Segment => ({ id, text, page: 1, box: [0, 0, 10, 10] });
const one = (field: FieldName, value: string, quote: string, text = quote) =>
  checkEvidence({ doc_type: "invoice", instruction_segments: [], fields: [{ field, value, quote, segment: "s1" }] }, [seg("s1", text)])[0]!.problem;

describe("evidence", () => {
  it("accepts a value that is on the page and means the same", () => {
    expect(one("total", "1844.38", "1.844,38 €")).toBeNull();
    expect(one("invoice_number", "EFL 55260", "EFL 55260", "INVOICE EFL 55260")).toBeNull();
    expect(one("currency", "GBP", "GBP 976.20")).toBeNull();
  });
  it("rejects a value that the quote does not support", () => {
    expect(one("total", "9800.00", "$980.00")).toMatch(/does not read as/);
    expect(one("currency", "GBP", "$980.00")).toMatch(/does not read as/);
  });
  it("rejects an amount that is cut out of a bigger or a negative one", () => {
    expect(one("total", "188.00", "188.00", "$1 188.00")).toMatch(/not at that place/);
    expect(one("total", "188.00", "188.00", "1'188.00")).toMatch(/not at that place/);
    expect(one("total", "1188.00", "1,188.00", "-$1,188.00")).toMatch(/not at that place/);
    expect(one("total", "281.56", "281.56", "(281.56)")).toMatch(/not at that place/);
    expect(one("total", "281.56", "$281.56", "Total $281.56")).toBeNull();
  });
  it("reads a currency only from its own sign", () => {
    expect([one("currency", "USD", "US$5.00"), one("currency", "CAD", "C$5.00"), one("currency", "CAD", "$5.00")]).toEqual([null, null, null]);
    expect(one("currency", "CAD", "US$5.00")).toMatch(/does not read as/);
    expect(one("currency", "USD", "A$5.00")).toMatch(/does not read as/);
  });
  it("keeps the printed spelling of an identifier, not the model's", () => {
    const [field] = checkEvidence({ doc_type: "invoice", instruction_segments: [], fields: [{ field: "invoice_number", value: "11/23", quote: "1/123", segment: "s1" }] }, [seg("s1", "1/123")]);
    expect(field).toMatchObject({ value: "1/123", problem: null });
  });
  it("rejects a quote that is not there, or is only part of a longer value", () => {
    expect(one("total", "980.00", "$980.00", "$1,980.00")).toMatch(/not at that place/);
    expect(one("invoice_number", "20455", "20455", "AFW-20455")).toMatch(/not at that place/);
    expect(one("total", "980.00", "980.00", "12,980.00")).toMatch(/not at that place/);
  });
  it("rejects a pointer to text that does not exist, and a second value for one field", () => {
    const fields = [{ field: "total" as const, value: "1.00", quote: "1.00", segment: "s1" }, { field: "total" as const, value: "2.00", quote: "2.00", segment: "s9" }];
    const checked = checkEvidence({ doc_type: "invoice", instruction_segments: [], fields }, [seg("s1", "1.00")]);
    expect(checked.map((f) => f.problem === null)).toEqual([true, false]);
  });
});

const ctx: RuleContext = {
  as_of: "2026-12-01",
  suppliers: [{ id: "S1", name: "Acme Bolts", tax_id: "11-1", currency: "USD", bank_account: "US-1", date_order: "MDY", status: "active" }],
  purchase_orders: [{ number: "PO-1", supplier_id: "S1", currency: "USD", open_amount: "500.00" }],
  posted_bills: [{ supplier_id: "S1", invoice_number: "A-1", invoice_date: "2026-11-02", currency: "USD", total: "77.00" }],
};
const good: Record<string, string> = {
  supplier_name: "Acme Bolts", supplier_tax_id: "11-1", invoice_number: "A-2", invoice_date: "2026-11-03", due_date: "2026-12-03",
  po_number: "PO-1", currency: "USD", subtotal: "100.00", tax: "8.00", total: "108.00", bank_account: "US-1",
};
function run(change: Record<string, string | undefined> = {}, extra: Partial<Extraction> = {}) {
  const entries = Object.entries({ ...good, ...change }).filter((e): e is [string, string] => e[1] !== undefined);
  const segments = entries.map(([k, v]) => seg(k, v));
  const extraction: Extraction = { doc_type: "invoice", instruction_segments: [], fields: entries.map(([k, v]) => ({ field: k as FieldName, value: v, quote: v, segment: k })), ...extra };
  return decide(extraction, segments, ctx);
}

it("does not accept one piece of text for two fields", () => {
  const field = (name: FieldName) => ({ field: name, value: "PO-7001", quote: "PO-7001", segment: "s1" });
  const checked = checkEvidence({ doc_type: "invoice", instruction_segments: [], fields: [field("po_number"), field("invoice_number")] }, [seg("s1", "PO-7001")]);
  expect(checked.map((f) => f.problem)).toEqual([null, "The same text was already used for another field"]);
});

describe("rules", () => {
  it("is ready only when nothing is wrong", () => {
    expect(run()).toMatchObject({ decision: "ready", reasons: [], bill: { total_cents: 10800, supplier_id: "S1" } });
  });
  it.each([
    ["TOTALS_DO_NOT_ADD_UP", "review", { total: "108.01" }],
    ["MISSING_FIELD", "review", { po_number: undefined }],
    ["UNKNOWN_SUPPLIER", "review", { supplier_tax_id: "99-9" }],
    ["SUPPLIER_NAME_DIFFERS", "review", { supplier_name: "Acme Bolts Group" }],
    ["BANK_ACCOUNT_CHANGED", "review", { bank_account: "US-2" }],
    ["CURRENCY_MISMATCH", "review", { currency: "EUR" }],
    ["PO_NOT_FOUND", "review", { po_number: "PO-9" }],
    ["PO_EXCEEDED", "review", { subtotal: "600.00", total: "608.00" }],
    ["DATE_IN_FUTURE", "review", { invoice_date: "2026-12-02" }],
    ["DUE_BEFORE_INVOICE", "review", { invoice_date: "2026-11-30", due_date: "2026-11-03" }],
    ["DUPLICATE_INVOICE", "reject", { invoice_number: "a 1" }],
    ["POSSIBLE_DUPLICATE", "review", { subtotal: "69.00", total: "77.00" }],
  ])("%s", (code, decision, change) => {
    const result = run(change);
    expect(result.decision).toBe(decision);
    expect(result.reasons.map((r) => r.code)).toContain(code);
  });
  it.each(["CREDIT NOTE", "Quotation Q-12", "Pro-forma invoice"])("does not take the model's word for a page titled %s", (title) => {
    const segments = [...Object.entries(good).map(([k, v]) => seg(k, v)), seg("title", title)];
    const extraction: Extraction = { doc_type: "invoice", instruction_segments: [], fields: Object.entries(good).map(([k, v]) => ({ field: k as FieldName, value: v, quote: v, segment: k })) };
    expect(decide(extraction, segments, ctx)).toMatchObject({ decision: "review", reasons: [{ code: "TITLE_OF_ANOTHER_DOCUMENT" }] });
  });
  it("never offers a bill to approve when a rule holds the invoice", () => {
    expect(run({ bank_account: "US-2" }).bill).toBeNull();
    expect(run({ subtotal: "600.00", total: "608.00" }).bill).not.toBeNull();
  });
  it("lets the model make the answer stricter, never looser", () => {
    expect(run({}, { instruction_segments: ["x"] }).decision).toBe("review");
    expect(run({}, { doc_type: "credit_note" }).decision).toBe("reject");
  });
  it("holds a scan", () => expect(decide(null, [], ctx)).toMatchObject({ decision: "review", bill: null }));
});

describe("grant", () => {
  const args: BillArgs = { supplier_id: "S1", invoice_number: "A-2", invoice_date: "2026-11-03", due_date: "2026-12-03", po_number: "PO-1", currency: "USD", total_cents: 10800, bank_account: "US-1" };
  const keys = newKeyPair();
  const [priv, pub] = [loadPrivateKey(keys.privateKey), loadPublicKey(keys.publicKey)];
  const grant = { operation_id: "op1", args_hash: hashArgs(args), approver: "dana", expires_at: "2999-01-01T00:00:00Z" };
  const token = signGrant(grant, priv);

  it("accepts the approved action, whatever the key order", () => {
    const reordered = Object.fromEntries(Object.entries(args).reverse()) as unknown as BillArgs;
    expect(verifyGrant(token, "op1", reordered, pub).ok).toBe(true);
  });
  it.each([
    ["changed amount", () => verifyGrant(token, "op1", { ...args, total_cents: 10801 }, pub), /not the approved/],
    ["changed account", () => verifyGrant(token, "op1", { ...args, bank_account: "US-2" }, pub), /not the approved/],
    ["another operation", () => verifyGrant(token, "op2", args, pub), /another operation/],
    ["another key", () => verifyGrant(signGrant(grant, loadPrivateKey(newKeyPair().privateKey)), "op1", args, pub), /bad signature/],
    ["edited body", () => verifyGrant(`${Buffer.from(JSON.stringify({ ...grant, approver: "x" })).toString("base64url")}.${token.split(".")[1]}`, "op1", args, pub), /bad signature/],
    ["expired", () => verifyGrant(signGrant({ ...grant, expires_at: "2020-01-01T00:00:00Z" }, priv), "op1", args, pub), /expired/],
    ["no date", () => verifyGrant(signGrant({ ...grant, expires_at: "never" }, priv), "op1", args, pub), /expired/],
    ["empty", () => verifyGrant("", "op1", args, pub), /malformed/],
  ])("refuses: %s", (_, check, reason) => {
    const result = check();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(reason);
  });
});
