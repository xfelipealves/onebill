import { expect, test } from "vitest";
import { attemptsOf, outcomeOf } from "../web/src/story.ts";
import { asSentence } from "../web/src/words.ts";

const story = (...kinds: string[]) => attemptsOf(["received", "read", "approved", ...kinds].map((kind) => ({ kind })));

test("nothing was tried before a poster takes the bill", () => {
  expect(story()).toEqual([]);
});

test("one attempt that the ERP confirms", () => {
  expect(story("attempt", "posted")).toEqual([{ number: 1, looked: "not needed", sent: true, ended: "posted" }]);
});

test("the poster dies, and the next one finds the bill and sends nothing", () => {
  const [first, second] = story("attempt", "silent", "attempt", "posted");
  expect(first).toEqual({ number: 1, looked: "not needed", sent: true, ended: "silent" });
  expect(second).toEqual({ number: 2, looked: "found it", sent: false, ended: "posted" });
  expect(outcomeOf(second!)).toBe("It was there. Sent nothing.");
});

test("the look-up finds nothing, so the bill is sent again", () => {
  expect(story("attempt", "unknown", "attempt", "lookup", "posted")[1]).toEqual({ number: 2, looked: "nothing there", sent: true, ended: "posted" });
});

test("an attempt whose look-up fails did not send anything", () => {
  expect(story("attempt", "unknown", "attempt", "unknown")[1]).toEqual({ number: 2, looked: "waiting", sent: false, ended: "unclear" });
});

test("approving again after a stop continues the count", () => {
  expect(story("attempt", "parked", "approved", "attempt").map((a) => [a.number, a.ended])).toEqual([[1, "stopped"], [2, "running"]]);
});

test("a message of the system reads as one sentence", () => {
  expect(asSentence("the ERP answered 503")).toBe("The ERP answered 503.");
  expect(asSentence("The bill may exist.")).toBe("The bill may exist.");
  expect(asSentence("")).toBe("");
});
