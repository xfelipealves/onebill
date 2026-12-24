/** Starts the whole system on this machine: databases, four processes with separate secrets, and the sample invoices. */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, prepareDatabase } from "./db.ts";
import type { PurchaseOrder } from "./domain/rules.ts";
import { newKeyPair } from "./domain/grant.ts";
import { parseMoney } from "./domain/money.ts";
import { startService, type Service } from "./spawn.ts";

const SERVER = process.env.DATABASE_SERVER ?? "postgres://postgres:onebill@127.0.0.1:5544";
const PORT = process.env.PORT ?? "4100";
const [ERP_PORT, MCP_PORT] = [String(Number(PORT) + 1), String(Number(PORT) + 2)];
const SAMPLES = (process.env.SAMPLES ?? "d01 d03 d05 d07 d11 d15 d16 d18 d23 d24 h15").split(" ").filter(Boolean);

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const DB = process.env.DATABASE_NAME ?? "onebill";
const urls = { agent: `${SERVER}/${DB}`, erp: `${SERVER}/${DB}_erp` };
if (process.argv.includes("--fresh")) {
  const admin = connect(`${SERVER}/postgres`);
  for (const name of [DB, `${DB}_erp`]) await admin`drop database if exists ${admin(name)} with (force)`;
  await admin.end();
}
await prepareDatabase(urls.agent, read("./agent/schema.sql"));
await prepareDatabase(urls.erp, read("./erp/schema.sql"));

const master = JSON.parse(read("../data/master.json")) as { purchase_orders: PurchaseOrder[]; posted_bills: { supplier_id: string; invoice_number: string; invoice_date: string; currency: string; total: string }[] };
const erpDb = connect(urls.erp);
const [seeded] = await erpDb`select 1 from bills limit 1`;
if (!seeded) await erpDb`insert into bills ${erpDb(master.posted_bills.map(({ total, ...bill }) => ({ ...bill, total_cents: parseMoney(total)! })))}`;
await erpDb.end();

// New secrets on every start. Each process gets only its own.
const secret = () => randomBytes(24).toString("base64url");
const keys = newKeyPair();
const [erpKey, readToken, postToken] = [secret(), secret(), secret()];
const ERP_URL = `http://127.0.0.1:${ERP_PORT}`;
const MCP_URL = `http://127.0.0.1:${MCP_PORT}/`;
const pass = (...names: string[]) => Object.fromEntries(names.flatMap((n) => (process.env[n] ? [[n, process.env[n]]] : [])));
const demo = { ONEBILL_DEMO: process.env.ONEBILL_DEMO ?? "1" };

const say = (name: string) => (line: string) => console.log(`${name}: ${line}`);
const services: Service[] = [
  await startService("./erp/server.ts", { ERP_DATABASE_URL: urls.erp, ERP_API_KEY: erpKey, ERP_PORT }, say("erp")),
  await startService("./mcp/server.ts", { ERP_URL, ERP_API_KEY: erpKey, GRANT_PUBLIC_KEY: keys.publicKey, MCP_READ_TOKEN: readToken, MCP_POST_TOKEN: postToken, MCP_PORT }, say("mcp")),
  await startService("./api/server.ts", { DATABASE_URL: urls.agent, MCP_URL, MCP_READ_TOKEN: readToken, GRANT_PRIVATE_KEY: keys.privateKey, API_PORT: PORT, ...demo, ...pass("ONEBILL_EXTRACTOR", "ONEBILL_MODEL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE") }, say("api")),
];

let stopping = false;
let poster: Service | undefined;
async function keepPosting(): Promise<void> {
  while (!stopping) {
    poster = await startService("./agent/poster.ts", { DATABASE_URL: urls.agent, MCP_URL, MCP_POST_TOKEN: postToken, LEASE_MS: "6000", ...demo }, say("poster"));
    const how = await poster.exited;
    if (!stopping) console.log(`poster: ended with ${how}, starting another one`);
  }
}
void keepPosting();

for (const id of SAMPLES) {
  const body = readFileSync(new URL(`../data/invoices/${id}.pdf`, import.meta.url));
  await fetch(`http://127.0.0.1:${PORT}/api/invoices?filename=${id}.pdf`, { method: "POST", headers: { "content-type": "application/pdf" }, body });
}
console.log(`\nonebill is running: http://127.0.0.1:${PORT}\n`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopping = true;
    void Promise.all([poster, ...services].map((s) => s?.stop())).then(() => process.exit(0));
  });
}
