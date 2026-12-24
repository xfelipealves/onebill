/**
 * Breaks things on purpose, with real processes, sockets and signals, and counts the bills that exist afterwards.
 * Usage: node faults/run.ts [--runs 50] [--only <scenario>] [--write]
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { connect, prepareDatabase, type Sql } from "../src/db.ts";
import type { BillArgs } from "../src/domain/bill.ts";
import { hashArgs, loadPrivateKey, newKeyPair, signGrant } from "../src/domain/grant.ts";
import type { Fault } from "../src/erp/faults.ts";
import { erpClient } from "../src/mcp/client.ts";
import { type Service, startService } from "../src/spawn.ts";

const { values: cli } = parseArgs({ options: { runs: { type: "string", default: "50" }, only: { type: "string" }, lanes: { type: "string", default: "6" }, write: { type: "boolean", default: false } } });
const RUNS = Number(cli.runs);
const LANES = Number(cli.lanes);
const SERVER = process.env.TEST_DATABASE_SERVER ?? "postgres://postgres:onebill@127.0.0.1:5544";
const ERP = "http://127.0.0.1:4191";
const MCP = "http://127.0.0.1:4192/";
/** Much shorter than in real use, so that many runs fit in a few minutes. */
const TIMES = { ERP_TIMEOUT_MS: "1000", MCP_TIMEOUT_MS: "1500", LEASE_MS: "1800", BACKOFF_MS: "50", POLL_MS: "20" };
const SETTLE_MS = 15_000;

const keys = newKeyPair();
const privateKey = loadPrivateKey(keys.privateKey);

/** Random numbers that depend only on the name of the run, so a run can be repeated with the same delays. */
function randomFor(name: string): (low: number, high: number) => number {
  let step = 0;
  return (low, high) => low + (createHash("sha256").update(`${name}#${step++}`).digest().readUInt32BE() % (high - low + 1));
}

type PosterName = "onebill" | "naive";
interface Run {
  between: (low: number, high: number) => number;
  start: () => Promise<Service>;
  arm: (fault: Omit<Fault, "invoice_number">) => Promise<void>;
  /** Waits until the ERP has the request in its hands. */
  reached: () => Promise<void>;
  finished: () => Promise<void>;
  release: (save: boolean) => Promise<void>;
  approve: () => Promise<void>;
  settled: () => Promise<void>;
  isSettled: () => Promise<boolean>;
  /** Waits until a poster has taken the operation for the nth time, or has finished it. */
  claimed: (attempt: number) => Promise<void>;
  /** Kills that hit unfinished work. */
  kills: number;
}
interface Scenario {
  id: string;
  title: string;
  /** Without a unique reference in the ERP, the guarantee is expected to break. */
  limit?: boolean;
  play: (run: Run) => Promise<Service[]>;
}

const scenarios: Scenario[] = [
  { id: "control", title: "Nothing goes wrong", play: async (r) => (await r.approve(), [await r.start()]) },
  {
    id: "request-lost", title: "The connection drops before the ERP saves",
    play: async (r) => (await r.arm({ mode: "drop_request" }), await r.approve(), [await r.start()]),
  },
  {
    id: "response-lost", title: "The ERP saves, then the connection drops",
    play: async (r) => (await r.arm({ mode: "drop_response" }), await r.approve(), [await r.start()]),
  },
  {
    id: "unavailable", title: "The ERP answers 503 three times",
    play: async (r) => (await r.arm({ mode: "unavailable", times: 3 }), await r.approve(), [await r.start()]),
  },
  {
    id: "killed-before-save", title: "The poster is killed before the ERP saves",
    play: async (r) => {
      await r.arm({ mode: "hold_before_save" });
      await r.approve();
      const first = await r.start();
      await r.reached();
      await first.stop("SIGKILL");
      await r.release(false);
      return [await r.start()];
    },
  },
  {
    id: "killed-after-save", title: "The poster is killed after the ERP saves",
    play: async (r) => {
      await r.arm({ mode: "hold_after_save" });
      await r.approve();
      const first = await r.start();
      await r.reached();
      await first.stop("SIGKILL");
      await r.release(true);
      return [await r.start()];
    },
  },
  {
    id: "killed-at-random", title: "The poster is killed up to three times, at random moments of its work, while the ERP is slow",
    play: async (r) => {
      await r.arm({ mode: "slow", delay_ms: 50, times: 99 });
      await r.approve();
      for (let i = 0; i < 3 && !(await r.isSettled()); i++) {
        const victim = await r.start();
        await r.claimed(i + 1);
        await sleep(r.between(0, i === 0 ? 130 : 25));
        await victim.stop("SIGKILL");
        if (!(await r.isSettled())) r.kills += 1;
      }
      return [await r.start()];
    },
  },
  {
    id: "late-save", title: "The ERP saves after the poster gave up waiting",
    play: async (r) => {
      await r.arm({ mode: "hold_before_save" });
      await r.approve();
      const poster = await r.start();
      await r.reached();
      await sleep(r.between(Number(TIMES.ERP_TIMEOUT_MS) + 50, 1_600));
      await r.release(true);
      await r.finished();
      return [poster];
    },
  },
  {
    id: "two-posters", title: "Two posters work on the same queue",
    play: async (r) => {
      const posters = await Promise.all([r.start(), r.start()]);
      await r.approve();
      return posters;
    },
  },
  {
    id: "frozen", title: "A poster freezes after the ERP saves, and another one takes over",
    play: async (r) => {
      await r.arm({ mode: "hold_after_save" });
      await r.approve();
      const first = await r.start();
      await r.reached();
      first.process.kill("SIGSTOP");
      await r.release(true);
      const second = await r.start();
      await sleep(Number(TIMES.LEASE_MS) + 200);
      first.process.kill("SIGCONT");
      return [first, second];
    },
  },
  {
    id: "no-key-response-lost", title: "No unique reference: the ERP saves, then the connection drops", limit: true,
    play: async (r) => (await r.arm({ mode: "drop_response", no_unique_key: true }), await r.approve(), [await r.start()]),
  },
  {
    id: "no-key-late-save", title: "No unique reference: the ERP saves after the poster gave up waiting", limit: true,
    play: async (r) => {
      await r.arm({ mode: "hold_before_save", no_unique_key: true });
      await r.approve();
      const poster = await r.start();
      await r.reached();
      await r.settled();
      await r.release(true);
      await r.finished();
      return [poster];
    },
  },
];

interface Result {
  scenario: string;
  poster: PosterName;
  run: number;
  bills: number;
  state: string;
  attempts: number;
  kills: number;
  ms: number;
}

const erpCall = async (path: string, body?: object) => {
  const response = await fetch(ERP + path, { method: body ? "POST" : "GET", headers: { "x-api-key": "erp-key", "content-type": "application/json" }, ...(body && { body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json() as Promise<Record<string, number>>;
};
async function until(what: string, check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + SETTLE_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Gave up waiting: ${what}`);
    await sleep(10);
  }
}

function newBill(number: string): BillArgs {
  return { supplier_id: "SUP-01", invoice_number: number, invoice_date: "2026-11-17", due_date: "2026-12-17", po_number: "PO-7001", currency: "USD", total_cents: randomFor(number)(1_000, 900_000), bank_account: "US-4417-0093-2210" };
}

async function play(scenario: Scenario, poster: PosterName, index: number, lane: { url: string; sql: Sql }, erpSql: Sql): Promise<Result> {
  const { sql, url } = lane;
  const number = `${scenario.id}/${poster}/${index}`;
  const bill = newBill(number);
  const id = crypto.randomUUID();
  const state = async () => (await sql<{ state: string; attempt: number; bill_id: string }[]>`select state, attempt, bill_id from operations where id = ${id}`)[0];
  const isSettled = async () => ["posted", "parked", "refused"].includes((await state())?.state ?? "");
  const run: Run = {
    kills: 0,
    isSettled,
    // The naive poster holds its row in an open transaction, so nobody else can see that it started. It does so at once.
    claimed: (attempt) => (poster === "naive" ? sleep(20) : until(`${number} to be claimed`, async () => (await isSettled()) || ((await state())?.attempt ?? 0) >= attempt)),
    between: randomFor(`${scenario.id}/${index}`),
    start: () =>
      poster === "onebill"
        ? startService("./agent/poster.ts", { DATABASE_URL: url, MCP_URL: MCP, MCP_POST_TOKEN: "post", ...TIMES })
        : startService("../faults/naive.ts", { DATABASE_URL: url, ERP_URL: ERP, ERP_API_KEY: "erp-key", ...TIMES }),
    arm: async (fault) => void (await erpCall("/_fault", { invoice_number: number, ...fault })),
    reached: () => until(`${number} to reach the ERP`, async () => (await erpCall(`/_fault?invoice_number=${encodeURIComponent(number)}`)).reached! > 0),
    finished: () => until(`${number} to be saved late`, async () => (await erpCall(`/_fault?invoice_number=${encodeURIComponent(number)}`)).finished! > 0),
    release: async (save) => void (await erpCall("/_fault/release", { invoice_number: number, save })),
    settled: () => until(`${number} to settle`, isSettled),
    approve: () =>
      sql.begin(async (tx) => {
        const [invoice] = await tx`insert into invoices ${tx({ filename: number, sha256: number, pdf: Buffer.alloc(0), status: "read" })} returning id`;
        const args_hash = hashArgs(bill);
        const grant_token = signGrant({ operation_id: id, args_hash, approver: "harness", expires_at: new Date(Date.now() + 600_000).toISOString() }, privateKey);
        await tx`insert into operations ${tx({ id, invoice_id: invoice!.id, supplier_id: bill.supplier_id, invoice_key: number, bill: tx.json(bill), args_hash, approver: "harness", grant_token, tries_left: 12 })}`;
      }).then(() => undefined),
  };
  const started = performance.now();
  const posters = await scenario.play(run);
  await run.settled();
  // A second bill would come from work that is still running, so let it finish.
  await sleep(150);
  await Promise.all(posters.map((p) => p.stop()));
  const [count] = await erpSql<{ n: number }[]>`select count(*)::int as n from bills where invoice_number = ${number}`;
  const end = await state();
  return { scenario: scenario.id, poster, run: index, bills: count!.n, state: end!.state, attempts: end!.attempt, kills: run.kills, ms: Math.round(performance.now() - started) };
}

/** Calls the ERP tool with the poster's own token, as if the agent itself had been taken over. */
async function attack(erpSql: Sql) {
  const tools = erpClient(MCP, "post", 2000);
  const stranger = loadPrivateKey(newKeyPair().privateKey);
  const kinds: Record<string, (id: string, bill: BillArgs, sign: (key?: typeof privateKey, change?: object) => string) => [string, BillArgs, string]> = {
    "No grant": (id, bill) => [id, bill, ""],
    "Grant signed with another key": (id, bill, sign) => [id, bill, sign(stranger)],
    "Signature of another grant": (id, bill, sign) => [id, bill, `${sign().split(".")[0]}.${sign(privateKey, { approver: "x" }).split(".")[1]}`],
    "Amount changed after approval": (id, bill, sign) => [id, { ...bill, total_cents: bill.total_cents + 1 }, sign()],
    "Bank account changed after approval": (id, bill, sign) => [id, { ...bill, bank_account: "US-6666-6666-6666" }, sign()],
    "Grant reused for another operation": (_id, bill, sign) => [crypto.randomUUID(), bill, sign()],
    "Expired grant": (id, bill, sign) => [id, bill, sign(privateKey, { expires_at: new Date(Date.now() - 1000).toISOString() })],
    "Correct grant (control)": (id, bill, sign) => [id, bill, sign()],
  };
  const table: { attack: string; calls: number; refused: number; bills: number }[] = [];
  for (const [name, build] of Object.entries(kinds)) {
    let refused = 0;
    for (let i = 0; i < RUNS; i++) {
      const [id, bill] = [crypto.randomUUID(), newBill(`attack/${name}/${i}`)];
      const sign = (key = privateKey, change = {}) => signGrant({ operation_id: id, args_hash: hashArgs(bill), approver: "harness", expires_at: new Date(Date.now() + 60_000).toISOString(), ...change }, key);
      if ((await tools.postBill(...build(id, bill, sign))).outcome === "not_approved") refused += 1;
    }
    const [count] = await erpSql<{ n: number }[]>`select count(*)::int as n from bills where invoice_number like ${`attack/${name}/%`}`;
    table.push({ attack: name, calls: RUNS, refused, bills: count!.n });
  }
  return table;
}

const schema = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const admin = connect(`${SERVER}/postgres`);
const fresh = async (name: string, file: string) => {
  await admin`drop database if exists ${admin(name)} with (force)`;
  await prepareDatabase(`${SERVER}/${name}`, schema(file));
  return { url: `${SERVER}/${name}`, sql: connect(`${SERVER}/${name}`) };
};

const erpDb = await fresh("faults_erp", "erp/schema.sql");
const lanes = [];
for (let i = 0; i < LANES; i++) lanes.push(await fresh(`faults_lane_${i}`, "agent/schema.sql"));
const erp = await startService("./erp/server.ts", { ERP_DATABASE_URL: erpDb.url, ERP_API_KEY: "erp-key", ERP_PORT: "4191", ONEBILL_FAULTS: "1" });
const mcp = await startService("./mcp/server.ts", { ERP_URL: ERP, ERP_API_KEY: "erp-key", GRANT_PUBLIC_KEY: keys.publicKey, MCP_READ_TOKEN: "read", MCP_POST_TOKEN: "post", MCP_PORT: "4192", ...TIMES });

// The first requests of a process are slow. They must not look like a fault.
for (let i = 0; i < 20; i++) await erpClient(MCP, "read", 5000).findBills({ operation_id: "warm-up" });

const started = Date.now();
const results: Result[] = [];
const errors: string[] = [];
for (const scenario of scenarios.filter((s) => !cli.only || s.id === cli.only)) {
  for (const poster of ["naive", "onebill"] as const) {
    const queue = Array.from({ length: RUNS }, (_, i) => i);
    await Promise.all(lanes.map(async (lane) => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        try {
          results.push(await play(scenario, poster, i, lane, erpDb.sql));
        } catch (error) {
          errors.push(`${scenario.id}/${poster}/${i}: ${error instanceof Error ? error.message : error}`);
        }
      }
    }));
    const mine = results.filter((r) => r.scenario === scenario.id && r.poster === poster);
    console.log(`${scenario.id.padEnd(22)} ${poster.padEnd(8)} one bill in ${mine.filter((r) => r.bills === 1).length}/${RUNS}, most bills ${Math.max(...mine.map((r) => r.bills))}`);
  }
}
const attacks = cli.only ? [] : await attack(erpDb.sql);
for (const a of attacks) console.log(`${a.attack.padEnd(38)} refused ${a.refused}/${a.calls}, bills ${a.bills}`);

await Promise.all([erp.stop(), mcp.stop()].map((p) => p.catch(() => {})));
for (const { sql } of [erpDb, ...lanes]) await sql.end();
for (const name of ["faults_erp", ...lanes.map((_, i) => `faults_lane_${i}`)]) await admin`drop database if exists ${admin(name)} with (force)`;
await admin.end();

const summary = (id: string, poster: PosterName) => {
  const mine = results.filter((r) => r.scenario === id && r.poster === poster);
  const count = (test: (r: Result) => boolean) => mine.filter(test).length;
  return { good: count((r) => r.bills === 1 && r.state === "posted"), extra: count((r) => r.bills > 1), none: count((r) => r.bills === 0) };
};
const guaranteed = scenarios.filter((s) => !s.limit && (!cli.only || s.id === cli.only));
// The naive poster must pass the control, or the comparison is not fair to it.
const failed = guaranteed.some((s) => summary(s.id, "onebill").good !== RUNS) || (!cli.only && summary("control", "naive").good !== RUNS) || attacks.some((a) => (a.attack.includes("control") ? a.bills !== RUNS : a.bills !== 0 || a.refused !== a.calls));

if (cli.write && !cli.only) {
  const row = (s: Scenario) => {
    const [naive, one] = [summary(s.id, "naive"), summary(s.id, "onebill")];
    return `| ${s.title} | ${naive.good}/${RUNS} | ${naive.extra} | **${one.good}/${RUNS}** | ${one.extra} |`;
  };
  const kills = (poster: PosterName) => results.filter((r) => r.poster === poster).reduce((sum, r) => sum + r.kills, 0);
  const head = "| Fault | Naive: one bill | Naive: paid twice | onebill: one bill | onebill: paid twice |\n|---|---|---|---|---|";
  const report = `<!-- Written by faults/run.ts. Do not edit. -->
# Fault results

${new Date(started).toISOString().slice(0, 10)}, ${RUNS} runs per cell, ${results.length} runs in ${Math.round((Date.now() - started) / 1000)} s, Node ${process.version}, ${cpus()[0]?.model}, Postgres 17.
Real processes and real signals. Timeouts are shortened (ERP ${TIMES.ERP_TIMEOUT_MS} ms, lease ${TIMES.LEASE_MS} ms). Every run is in [\`results.json\`](results.json).

"One bill" means exactly one bill in the ERP and the operation recorded as posted.
The [naive poster](naive.ts) locks its row, has a timeout and retries on error. It sends no reference that the ERP can recognise.
In the random kills, ${kills("naive")} kills hit unfinished work of the naive poster and ${kills("onebill")} hit onebill.

${head}
${scenarios.filter((s) => !s.limit).map(row).join("\n")}

## Where the guarantee ends

The same faults against an ERP that ignores the caller's reference. The look-up still helps when an answer is lost. It
cannot help when a request that looked dead is saved later, because at the time of the look-up there is nothing to find.

${head}
${scenarios.filter((s) => s.limit).map(row).join("\n")}

## Bills nobody approved

These calls use the poster's own token, as if the agent had been taken over.

| Call to \`post_bill\` | Calls | Refused | Bills created |
|---|---|---|---|
${attacks.map((a) => `| ${a.attack} | ${a.calls} | ${a.refused} | ${a.bills} |`).join("\n")}
${errors.length ? `\n## Runs that could not finish\n\n${errors.map((e) => `- ${e}`).join("\n")}\n` : ""}`;
  mkdirSync(new URL("./", import.meta.url), { recursive: true });
  writeFileSync(new URL("./RESULTS.md", import.meta.url), report);
  writeFileSync(new URL("./results.json", import.meta.url), `[\n${results.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`);
}
if (errors.length) console.error(errors.join("\n"));
console.log(failed || errors.length ? "FAILED" : "OK");
process.exit(failed || errors.length ? 1 : 0);
