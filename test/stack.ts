import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { openDesk, type StoredDecision } from "../src/agent/desk.ts";
import { connect, prepareDatabase } from "../src/db.ts";
import { loadPrivateKey, loadPublicKey, newKeyPair } from "../src/domain/grant.ts";
import type { Fault } from "../src/erp/faults.ts";
import { buildErp } from "../src/erp/server.ts";
import { erpClient } from "../src/mcp/client.ts";
import { buildMcp } from "../src/mcp/server.ts";
import { type Label, labels, master, pdfOf, perfectExtractor } from "./perfect-reader.ts";

const server = process.env.TEST_DATABASE_SERVER ?? "postgres://postgres:onebill@127.0.0.1:5544";
const schema = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

/** The whole system in one process, on two fresh databases. */
export async function startStack(name: string, options: { grantTtlMs?: number; maxTries?: number } = {}) {
  const urls = { agent: `${server}/${name}_agent`, erp: `${server}/${name}_erp` };
  const admin = connect(`${server}/postgres`);
  for (const db of [`${name}_agent`, `${name}_erp`]) await admin`drop database if exists ${admin(db)} with (force)`;
  await prepareDatabase(urls.agent, schema("agent/schema.sql"));
  await prepareDatabase(urls.erp, schema("erp/schema.sql"));

  const [sql, erpSql] = [connect(urls.agent), connect(urls.erp)];
  const keys = newKeyPair();
  const erpApp = buildErp(erpSql, { apiKey: "erp-key", faults: true });
  const erpUrl = await erpApp.listen({ host: "127.0.0.1", port: 0 });
  const mcp = buildMcp({
    erpUrl, erpApiKey: "erp-key", erpTimeoutMs: 400, publicKey: loadPublicKey(keys.publicKey),
    tokens: [{ token: "read", clientId: "approval-api", scopes: ["ap:read"] }, { token: "post", clientId: "poster", scopes: ["ap:read", "ap:post"] }],
  });
  await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
  const mcpUrl = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/`;
  const reader = erpClient(mcpUrl, "read", 2000);
  const poster = erpClient(mcpUrl, "post", 2000);
  const privateKey = loadPrivateKey(keys.privateKey);

  const deskFor = (label: Label) => openDesk({ sql, erp: reader, extract: perfectExtractor(label), master, privateKey, grantTtlMs: options.grantTtlMs ?? 60_000, maxTries: options.maxTries ?? 5 });

  /** Hands in one invoice of the dataset and reads it. A copy is another file with the same invoice in it. */
  async function handIn(id: string, copy = false) {
    const label = labels.find((l) => l.id === id)!;
    const desk = deskFor(label);
    const { id: invoiceId } = await desk.receive(label.file, copy ? Buffer.concat([pdfOf(label), Buffer.from("\n% copy\n")]) : pdfOf(label));
    await desk.read(invoiceId);
    const [row] = await sql<{ decision: StoredDecision; status: string; error: string | null }[]>`select decision, status, error from invoices where id = ${invoiceId}`;
    return { desk, invoiceId, ...row! };
  }
  const arm = (fault: Fault) => erpApp.inject({ method: "POST", url: "/_fault", headers: { "x-api-key": "erp-key" }, payload: fault });

  return {
    sql, erpSql, reader, poster, mcpUrl, privateKey, handIn, arm,
    release: (invoice_number: string, save: boolean) => erpApp.inject({ method: "POST", url: "/_fault/release", headers: { "x-api-key": "erp-key" }, payload: { invoice_number, save } }),
    billsFor: async (invoiceNumber: string): Promise<number> => (await erpSql`select 1 from bills where invoice_number = ${invoiceNumber}`).length,
    operation: async (invoiceId: string) => (await sql<{ id: string; state: string; attempt: number; bill_id: string | null; last_error: string | null; grant_token: string }[]>`select * from operations where invoice_id = ${invoiceId}`)[0]!,
    decision: async (invoiceId: string) => (await sql<{ decision: StoredDecision }[]>`select decision from invoices where id = ${invoiceId}`)[0]!.decision,
    events: async (invoiceId: string) => (await sql<{ kind: string }[]>`select kind from events where invoice_id = ${invoiceId} order by id`).map((e) => e.kind),
    async stop() {
      mcp.closeAllConnections();
      mcp.close();
      await erpApp.close();
      await Promise.all([sql.end(), erpSql.end()]);
      for (const db of [`${name}_agent`, `${name}_erp`]) await admin`drop database if exists ${admin(db)} with (force)`;
      await admin.end();
    },
  };
}
export type Stack = Awaited<ReturnType<typeof startStack>>;
