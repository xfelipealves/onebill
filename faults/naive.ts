/**
 * The poster most people write first. It is not a straw man: it locks its row, has a timeout and retries on
 * error. What it does not have is a reference that the ERP can recognise, or a look-up before the retry.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { connect } from "../src/db.ts";
import { number, required } from "../src/env.ts";

const sql = connect(required("DATABASE_URL"));
let running = true;
process.once("SIGTERM", () => (running = false));
console.log("naive ready");

while (running) {
  await sql.begin(async (tx) => {
    const [row] = await tx`select id, bill from operations where state = 'approved' and next_attempt_at <= now() order by created_at limit 1 for update skip locked`;
    if (!row) return;
    try {
      const response = await fetch(new URL("/bills", required("ERP_URL")), {
        method: "POST",
        headers: { "x-api-key": required("ERP_API_KEY"), "content-type": "application/json" },
        body: JSON.stringify({ bill: row.bill }),
        signal: AbortSignal.timeout(number("ERP_TIMEOUT_MS", 2000)),
      });
      if (!response.ok) throw new Error(`the ERP answered ${response.status}`);
      const { bill } = (await response.json()) as { bill: { id: string } };
      await tx`update operations set state = 'posted', bill_id = ${bill.id}, attempt = attempt + 1 where id = ${row.id}`;
    } catch {
      await tx`update operations set attempt = attempt + 1, next_attempt_at = now() + ${number("BACKOFF_MS", 500)} * interval '1 millisecond' where id = ${row.id}`;
    }
  });
  await sleep(number("POLL_MS", 200));
}
await sql.end();
process.exit(0);
