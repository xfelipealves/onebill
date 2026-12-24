/** Turns the maps in this folder into the PNG files that the docs show. Run: node docs/architecture/render.ts */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const folder = new URL("./", import.meta.url);
const font = await readFile(new URL("../../node_modules/@fontsource-variable/mona-sans/files/mona-sans-latin-wdth-normal.woff2", folder), "base64");
const fontFace = `@font-face { font-family: "Mona Sans Variable"; src: url(data:font/woff2;base64,${font}); font-weight: 200 900; font-stretch: 75% 125%; }`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
for (const file of await readdir(folder)) {
  if (!file.endsWith(".html")) continue;
  await page.goto(new URL(file, folder).href);
  await page.addStyleTag({ content: fontFace });
  await page.evaluate(() => document.fonts.ready);
  await page.locator("svg").screenshot({ path: fileURLToPath(new URL(file.replace(".html", ".png"), folder)) });
  console.log(file);
}
await browser.close();
