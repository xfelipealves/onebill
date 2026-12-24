/**
 * Asks a model to read the invoices and keeps its answers.
 * Usage: node evals/record.ts --split dev --model claude-opus-5-6 [--via api|claude-cli] [--again]
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Extraction, type Segment } from "../src/domain/invoice.ts";
import { apiExtractor } from "../src/extract/api.ts";
import type { Extractor } from "../src/extract/extractor.ts";
import { EFFORT, outputSchema, PROMPT_VERSION, recordingKey, SYSTEM, userMessage } from "../src/extract/prompt.ts";
import { listPrice } from "../src/extract/prices.ts";
import type { Recording } from "../src/extract/replay.ts";
import { readSegments } from "../src/extract/segments.ts";

const { values: cli } = parseArgs({
  options: { split: { type: "string", default: "dev" }, model: { type: "string", default: "claude-opus-5-6" }, via: { type: "string", default: "api" }, again: { type: "boolean", default: false } },
});

/** Uses the signed-in Claude Code CLI instead of an API key: no tools, no settings, no project files. */
function cliExtractor(model: string): Extractor {
  const cwd = mkdtempSync(join(tmpdir(), "onebill-"));
  return async (segments: readonly Segment[]) => {
    const args = ["-p", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--tools", "",
      "--model", model, "--effort", EFFORT, "--system-prompt", SYSTEM, "--json-schema", JSON.stringify(outputSchema), "--output-format", "json"];
    const child = spawn("claude", args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.end(userMessage(segments));
    let [out, err] = ["", ""];
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    const code = await new Promise((resolve) => child.on("close", resolve));
    if (code !== 0) throw new Error(`claude ended with ${code}: ${err || out}`.slice(0, 500));
    const answer = JSON.parse(out);
    // The CLI also makes a small call of its own to Haiku. Any other model here would mean that somebody else answered.
    const others = Object.keys(answer.modelUsage).filter((m) => m !== model && m !== "claude-haiku-5-5");
    if (others.length || !answer.modelUsage[model]) throw new Error(`Another model answered: ${others}`);
    const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } = answer.usage;
    const cost_usd = listPrice(model, input_tokens + cache_creation_input_tokens + cache_read_input_tokens, output_tokens);
    return {
      extraction: Extraction.parse(answer.structured_output),
      reader: { source: "claude-cli", model, prompt_version: PROMPT_VERSION, cost_usd, duration_ms: answer.duration_ms },
    };
  };
}

const labels = JSON.parse(readFileSync(new URL("../data/labels.json", import.meta.url), "utf8")) as { id: string; split: string; file: string }[];
const extract = cli.via === "claude-cli" ? cliExtractor(cli.model) : apiExtractor(cli.model);
const folder = new URL(`./recordings/${cli.model}/`, import.meta.url);
mkdirSync(folder, { recursive: true });

const queue = labels.filter((l) => l.split === cli.split);
let cost = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let label = queue.shift(); label; label = queue.shift()) {
    const segments = await readSegments(readFileSync(new URL(`../data/${label.file}`, import.meta.url)));
    if (!segments.length) continue;
    const key = recordingKey(cli.model, segments);
    const file = new URL(`${label.id}.json`, folder);
    if (!cli.again && existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as Recording).key === key) continue;
    const { extraction, reader } = await extract(segments);
    const recording: Recording = { key, invoice: label.id, recorded_at: new Date().toISOString(), reader, extraction };
    writeFileSync(file, `${JSON.stringify(recording, null, 2)}\n`);
    cost += reader.cost_usd ?? 0;
    console.log(`${label.id} ${reader.duration_ms} ms $${reader.cost_usd?.toFixed(4)}`);
  }
}));
console.log(`${cli.model}, prompt ${PROMPT_VERSION}, $${cost.toFixed(2)}`);
