import type { InvoiceDetail } from "./api.ts";

export interface Attempt {
  number: number;
  /** What the first step was. Every attempt after the first one looks before it sends. */
  looked: "not needed" | "waiting" | "nothing there" | "found it";
  sent: boolean;
  ended: "running" | "silent" | "unclear" | "posted" | "stopped" | "refused";
}

/** Turns the log of an operation into its attempts. A step that is not in the log is not assumed. */
export function attemptsOf(events: readonly Pick<InvoiceDetail["events"][number], "kind">[]): Attempt[] {
  const attempts: Attempt[] = [];
  const ENDINGS: Record<string, Attempt["ended"]> = { silent: "silent", unknown: "unclear", posted: "posted", parked: "stopped", refused: "refused" };
  for (const { kind } of events) {
    const last = attempts.at(-1);
    if (kind === "attempt") attempts.push({ number: attempts.length + 1, looked: last ? "waiting" : "not needed", sent: !last, ended: "running" });
    if (!last) continue;
    if (kind === "lookup") Object.assign(last, { looked: "nothing there", sent: true });
    if (kind === "posted" && !last.sent) last.looked = "found it";
    if (ENDINGS[kind]) last.ended = ENDINGS[kind];
  }
  return attempts;
}

export const FIRST_STEP: Record<Attempt["looked"], string> = {
  "not needed": "Sent the bill",
  waiting: "Looks first",
  "nothing there": "Looked, then sent it",
  "found it": "Looked first",
};

export function outcomeOf({ ended, looked }: Attempt): string {
  if (ended === "posted") return looked === "found it" ? "It was there. Sent nothing." : "The ERP confirmed it.";
  return { running: "Waiting for the ERP", silent: "Died before the answer", unclear: "No clear answer", stopped: "Stopped. A person decides.", refused: "The ERP refused it" }[ended];
}
