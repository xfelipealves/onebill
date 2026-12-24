import { setTimeout as sleep } from "node:timers/promises";
import { type BillArgs, sameBill } from "../domain/bill.ts";
import { connect, type Sql } from "../db.ts";
import { number, required } from "../env.ts";
import { type Erp, erpClient } from "../mcp/client.ts";

export interface PosterOptions {
  name: string;
  /** After this long without an answer from a worker, another one may take the operation. */
  leaseMs: number;
  backoffMs: number;
  /** Lets an operation marked for the demo kill this process at the worst moment. */
  crashDemo?: boolean;
}

interface Claim {
  id: string;
  invoice_id: string;
  bill: BillArgs;
  grant_token: string;
  attempt: number;
  tries_left: number;
  crash_demo: boolean;
}

type Ending =
  | { state: "posted"; billId: string; detail: string }
  | { state: "refused" | "parked" | "unknown"; detail: string };

/** Takes one due operation. The claim is saved before anything is sent, so a crash always leaves a trace. */
async function claim(sql: Sql, options: PosterOptions): Promise<Claim | "parked" | undefined> {
  return sql.begin(async (tx) => {
    const [due] = await tx<{ id: string; invoice_id: string; state: string; attempt: number; tries_left: number }[]>`
      select id, invoice_id, state, attempt, tries_left from operations
      where (state in ('approved', 'unknown') and next_attempt_at <= now())
         or (state = 'posting' and lease_until < now())
      order by created_at limit 1
      for update skip locked`;
    if (!due) return undefined;
    if (due.tries_left <= 0) {
      const detail = "The poster stopped during the last try. The bill may exist.";
      await tx`update operations set state = 'parked', last_error = ${detail}, lease_until = null where id = ${due.id}`;
      await event(tx, due, "parked", options.name, detail);
      return "parked";
    }
    const [claimed] = await tx<Claim[]>`
      update operations
      set state = 'posting', attempt = attempt + 1, tries_left = tries_left - 1, lease_until = now() + ${options.leaseMs} * interval '1 millisecond'
      where id = ${due.id}
      returning id, invoice_id, bill, grant_token, attempt, tries_left, crash_demo`;
    if (!claimed) return undefined;
    if (due.state === "posting") await event(tx, claimed, "silent", options.name, `Attempt ${due.attempt} never reported back. The bill may exist.`);
    await event(tx, claimed, "attempt", options.name, `Attempt ${claimed.attempt} started.`);
    return claimed;
  });
}

const event = (sql: Pick<Sql, "unsafe">, op: Pick<Claim, "invoice_id">, kind: string, actor: string, detail: string) =>
  sql.unsafe("insert into events (invoice_id, kind, actor, detail) values ($1, $2, $3, $4)", [op.invoice_id, kind, actor, detail]);

/** Decides how one attempt ends. Any error it throws means the outcome is not known. */
async function attempt(op: Claim, erp: Erp, log: (kind: string, detail: string) => Promise<unknown>): Promise<Ending> {
  if (op.attempt > 1) {
    const [found] = await erp.findBills({ operation_id: op.id });
    if (found && sameBill(op.bill, found)) return { state: "posted", billId: found.id, detail: `Found bill ${found.id} from an earlier attempt. Nothing was sent again.` };
    if (found) return { state: "parked", detail: `Bill ${found.id} has this reference but different values.` };
    await log("lookup", "The ERP has no bill for this operation. Sending it again with the same reference.");
  }
  const result = await erp.postBill(op.id, op.bill, op.grant_token);
  if (result.outcome === "unknown") return { state: "unknown", detail: result.reason ?? "no answer" };
  // Nothing was sent. The grant may only have expired, so a person can approve the same bill again.
  if (result.outcome === "not_approved") return { state: "parked", detail: `The approval was not accepted: ${result.reason}.` };
  if (result.outcome === "refused" || !result.bill_id) return { state: "refused", detail: result.reason ?? "refused" };
  return { state: "posted", billId: result.bill_id, detail: result.outcome === "posted" ? `Bill ${result.bill_id} created.` : `Bill ${result.bill_id} was already there for this operation.` };
}

/** Works on one operation. Returns false when nothing was due. */
export async function postNext(sql: Sql, erp: Erp, options: PosterOptions): Promise<boolean> {
  const op = await claim(sql, options);
  if (!op) return false;
  if (op === "parked") return true;
  let ending: Ending;
  try {
    ending = await attempt(op, erp, (kind, detail) => event(sql, op, kind, options.name, detail));
  } catch (error) {
    ending = { state: "unknown", detail: error instanceof Error ? error.message : String(error) };
  }
  if (options.crashDemo && op.crash_demo && op.attempt === 1) process.kill(process.pid, "SIGKILL");
  if (ending.state === "unknown" && op.tries_left <= 0) ending = { state: "parked", detail: `Still unknown after the last try: ${ending.detail}` };

  const wait = options.backoffMs * 2 ** Math.min(op.attempt - 1, 6);
  await sql.begin(async (tx) => {
    const { count } = await tx`
      update operations
      set state = ${ending.state}, bill_id = ${ending.state === "posted" ? ending.billId : null}, last_error = ${ending.state === "posted" ? null : ending.detail},
          lease_until = null, next_attempt_at = now() + ${wait} * interval '1 millisecond'
      where id = ${op.id} and state = 'posting' and attempt = ${op.attempt}`;
    // Another worker took over while this one was slow. Its result stands.
    if (count === 1) await event(tx, op, ending.state, options.name, ending.detail);
  });
  return true;
}

if (import.meta.main) {
  const sql = connect(required("DATABASE_URL"));
  const erp = erpClient(required("MCP_URL"), required("MCP_POST_TOKEN"), number("MCP_TIMEOUT_MS", 3000));
  const options: PosterOptions = {
    name: `poster ${process.pid}`,
    leaseMs: number("LEASE_MS", 10_000),
    backoffMs: number("BACKOFF_MS", 500),
    crashDemo: process.env.ONEBILL_DEMO === "1",
  };
  let running = true;
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => (running = false));
  console.log("poster ready");
  while (running) {
    const worked = await postNext(sql, erp, options).catch((error: unknown) => (console.error(error), false));
    if (!worked) await sleep(number("POLL_MS", 200));
  }
  await sql.end();
  process.exit(0);
}
