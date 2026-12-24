/**
 * Uses the real screen in a real browser, with every process running, and kills the poster on the way.
 * Usage: node e2e/run.ts [--record]   (--record also writes the video frames and pictures for the README)
 */
import { strict as assert } from "node:assert";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";

const record = process.argv.includes("--record");
const root = fileURLToPath(new URL("../", import.meta.url));
const media = `${root}docs/media/`;
const url = "http://127.0.0.1:4300";
if (!existsSync(`${root}dist/index.html`)) throw new Error("Build the screen first: npm run build");
if (record) mkdirSync(media, { recursive: true });

async function startApp(): Promise<ChildProcess> {
  const app = spawn(process.execPath, ["src/dev.ts", "--fresh"], { cwd: root, env: { ...process.env, PORT: "4300", DATABASE_NAME: "onebill_e2e", ONEBILL_EXTRACTOR: "replay" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    createInterface({ input: app.stdout! }).on("line", (line) => line.includes("onebill is running") && resolve());
    app.once("exit", (code) => reject(new Error(`the app ended with ${code}`)));
  });
  return app;
}

const pause = (page: Page, ms: number) => (record ? page.waitForTimeout(ms) : Promise.resolve());
const labels = JSON.parse(readFileSync(`${root}data/labels.json`, "utf8")) as { id: string; fields: { invoice_number: { value: string } } }[];
const open = (page: Page, id: string) => page.getByRole("navigation").getByRole("link").filter({ hasText: labels.find((l) => l.id === id)!.fields.invoice_number.value }).click();
const verdict = (page: Page) => page.locator(".verdict h2");

const browser = await chromium.launch().catch(() => {
  throw new Error("Playwright has no browser yet: npx playwright install chromium-headless-shell");
});
const app = await startApp();
try {
  const size = { width: 1360, height: 800 };
  const context = await browser.newContext({ viewport: size, ...(record && { recordVideo: { dir: `${root}.data/video`, size } }) });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(url);

  // 1. A good invoice. The poster is killed right after the ERP saves the bill.
  await open(page, "d01");
  await verdict(page).filter({ hasText: "Ready to approve" }).waitFor();
  await page.locator(".mark").first().waitFor();
  await pause(page, 1200);
  for (const field of ["Invoice number", "Total", "Pay to account"]) {
    await page.locator(`.mark[title="${field}"]`).hover();
    await page.locator(".fields button[data-active]", { hasText: field }).waitFor();
    await page.locator('.thread[data-shown="true"]').waitFor();
    if (record && field === "Total") await page.screenshot({ path: `${media}ready.png` });
    await pause(page, 900);
  }
  await page.getByLabel("Your name").pressSequentially("Dana Reyes", { delay: record ? 60 : 0 });
  await page.getByLabel(/Kill the poster/).check();
  await pause(page, 900);
  await page.getByRole("button", { name: /^Approve/ }).click();
  await verdict(page).filter({ hasText: /Posted as bill/ }).waitFor({ timeout: 30_000 });
  const log = await page.locator(".log").innerText();
  assert.match(log, /Attempt 1 never reported back/);
  assert.match(log, /Found bill \d+ from an earlier attempt\. Nothing was sent again/);
  assert.equal(await page.locator(".count b").innerText(), "1");
  assert.match(await page.locator(".passage").innerText(), /Attempt 1\s+Sent the bill\s+Died before the answer\s+Attempt 2\s+Looked first\s+It was there\. Sent nothing\./);
  await pause(page, 3000);
  if (record) await page.screenshot({ path: `${media}recovered.png` });

  // 2. A changed bank account cannot be approved at all.
  await open(page, "d15");
  await page.locator(".reasons", { hasText: "Bank account changed" }).waitFor();
  await page.locator('.mark[title="Pay to account"][data-active]').waitFor();
  assert.equal(await page.getByRole("button", { name: /^Approve/ }).count(), 0);
  await pause(page, 2500);
  if (record) await page.screenshot({ path: `${media}held.png` });
  await context.close();

  // 3. Above the purchase order: only with a reason.
  const other = await browser.newPage({ viewport: { width: 390, height: 844 } });
  other.on("pageerror", (e) => problems.push(e.message));
  await other.goto(url);
  await open(other, "d18");
  await other.locator(".reasons", { hasText: "Above the purchase order" }).waitFor();
  await other.getByLabel("Your name").fill("Dana Reyes");
  await other.getByRole("button", { name: /^Approve/ }).click();
  assert.equal(await other.locator("textarea:invalid").count(), 1);
  await other.getByLabel(/Why it is fine/).fill("Agreed by phone with the buyer.");
  await other.getByRole("button", { name: /^Approve/ }).click();
  await verdict(other).filter({ hasText: /Posted as bill/ }).waitFor({ timeout: 30_000 });
  assert.ok(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page scrolls sideways on a phone");

  // 4. Somebody rejects one, and it stays rejected.
  await other.getByRole("link", { name: "All invoices" }).click();
  await open(other, "d16");
  await verdict(other).filter({ hasText: "Do not pay" }).waitFor();
  await other.getByLabel("Your name").fill("Dana Reyes");
  await other.getByLabel("Note").fill("We already paid this one.");
  await other.getByRole("button", { name: "Reject" }).click();
  await verdict(other).filter({ hasText: "Rejected" }).waitFor();

  assert.deepEqual(problems, []);
  console.log("e2e: ok");
} finally {
  await browser.close();
  app.kill("SIGTERM");
}
