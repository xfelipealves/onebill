import type { InvoiceDetail } from "./api.ts";
import { attemptsOf, FIRST_STEP, outcomeOf } from "./story.ts";

const SHOWN = 3;

/** Every attempt on the left, and on the right the only thing that matters: how many bills the ERP has. */
export function Passage({ invoice }: { invoice: InvoiceDetail }) {
  const attempts = attemptsOf(invoice.events);
  const { operation, erp_bills: bills } = invoice;
  if (!attempts.length || !operation) return null;
  const earlier = attempts.length - SHOWN;
  const ended = operation.state;
  const node = bills === null ? { mark: "?", text: "ERP not answering", kind: "unsure" }
    : bills.length > 1 ? { mark: String(bills.length), text: "bills", kind: "wrong" }
    : bills.length === 1 ? { mark: "1", text: "bill", kind: "there" }
    : ended === "refused" || (ended === "parked" && !attempts.some((a) => a.ended === "silent" || a.ended === "unclear")) ? { mark: "0", text: "bills", kind: "none" }
    : { mark: "?", text: "maybe a bill", kind: "unsure" };
  return (
    <section className="passage" aria-label="What happened after the approval">
      <ol>
        {earlier > 0 && <li className="earlier">{earlier} earlier {earlier === 1 ? "attempt" : "attempts"}</li>}
        {attempts.slice(-SHOWN).map((attempt) => (
          <li key={attempt.number} data-ended={attempt.ended} data-sent={attempt.sent || undefined}>
            <b>Attempt {attempt.number}</b>
            <span className="step"><span>{FIRST_STEP[attempt.looked]}</span><i aria-hidden /></span>
            <span className="outcome">{outcomeOf(attempt)}</span>
          </li>
        ))}
      </ol>
      <p className="count" data-kind={node.kind}>
        <span className="where">In the ERP</span>
        <b>{node.mark}</b>
        <span>{node.text}</span>
      </p>
    </section>
  );
}
