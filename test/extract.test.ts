import Anthropic from "@anthropic-ai/sdk";
import { expect, it } from "vitest";
import type { Segment } from "../src/domain/invoice.ts";
import { apiExtractor } from "../src/extract/api.ts";
import { replayExtractor } from "../src/extract/replay.ts";
import { readSegments } from "../src/extract/segments.ts";
import { labels, pdfOf } from "./perfect-reader.ts";

const segments: Segment[] = [{ id: "p1s01", page: 1, text: "Total $5.00", box: [0, 0, 50, 10] }];
const answer = { doc_type: "invoice", fields: [{ field: "total", value: "5.00", segment: "p1s01", quote: "$5.00" }], instruction_segments: [] };

/** The real SDK with a fake network. */
function sdk(reply: object) {
  const sent: { url: string; body: Record<string, any>; beta: string | null }[] = [];
  const client = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (url, init) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body)), beta: new Headers(init?.headers).get("anthropic-beta") });
      return Response.json({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: "text", text: JSON.stringify(answer) }], ...reply });
    },
  });
  return { client, sent };
}

it("asks for the schema, without tools, and prices the answer", async () => {
  const { client, sent } = sdk({});
  const { extraction, reader } = await apiExtractor("claude-opus-5-6", client)(segments);
  expect(extraction).toEqual(answer);
  expect(reader).toMatchObject({ source: "api", model: "claude-opus-5-6", cost_usd: 0.006 });
  expect(sent[0]!.body).toMatchObject({ model: "claude-opus-5-6", fallbacks: "default", output_config: { effort: "medium", format: { type: "json_schema" } }, messages: [{ role: "user", content: "p1s01 x=0 y=0 Total $5.00" }] });
  expect(sent[0]!.body.tools).toBeUndefined();
  expect(sent[0]!.beta).toContain("server-side-fallback");
});

it.each([
  ["a refusal", { stop_reason: "refusal", content: [] }],
  ["an answer that was cut off", { stop_reason: "max_tokens", content: [{ type: "text", text: '{"doc_type":"inv' }] }],
])("does not use %s", async (_, reply) => {
  await expect(apiExtractor("claude-opus-5-6", sdk(reply).client)(segments)).rejects.toThrow();
});

it("does not put the raw answer of the API on the screen", async () => {
  const client = new Anthropic({ apiKey: "test", maxRetries: 0, fetch: async () => Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 }) });
  await expect(apiExtractor("claude-opus-5-6", client)(segments)).rejects.toThrow(/^The Claude API answered 401\.$/);
});

it("replays an answer only for the same page, prompt and model", async () => {
  const replay = replayExtractor("claude-opus-5-6", new URL("../evals/recordings/claude-opus-5-6/", import.meta.url));
  const page = await readSegments(pdfOf(labels[0]!));
  expect((await replay(page)).reader.source).toBe("recording");
  await expect(replay(page.map((s, i) => (i ? s : { ...s, text: `${s.text}!` })))).rejects.toThrow(/no recording/);
});
