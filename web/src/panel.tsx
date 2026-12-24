import { type FormEvent, useState } from "react";
import { type InvoiceDetail, send } from "./api.ts";
import { FIELD_LABEL, money, REASON_TITLE, statusOf } from "./words.ts";

interface Props {
  invoice: InvoiceDetail;
  demo: boolean;
  active: string | null;
  onActive: (key: string | null) => void;
  onChange: () => void;
}

export function Panel({ invoice, demo, active, onActive, onChange }: Props) {
  const { decision, operation } = invoice;
  return (
    <aside className="panel" aria-label="Decision">
      <Verdict invoice={invoice} />
      {!!decision?.reasons.length && (!operation || operation.state === "parked") && !invoice.rejected_by && (
        <ul className="reasons">
          {decision.reasons.map((reason) => (
            <li key={reason.code + reason.detail} data-severity={reason.severity}>
              <strong>{REASON_TITLE[reason.code] ?? reason.code}</strong>
              <span>{reason.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {operation && <Books invoice={invoice} />}
      <Action invoice={invoice} demo={demo} onChange={onChange} />
      {!!invoice.fields.length && (
        <section>
          <h3>What the page says</h3>
          <table>
            <tbody>
              {invoice.fields.map(({ field, value, quote, problem }) => (
                <tr key={field} data-active={active === field || undefined} data-problem={!!problem || undefined} onMouseEnter={() => onActive(field)} onMouseLeave={() => onActive(null)}>
                  <th scope="row">{FIELD_LABEL[field]}</th>
                  <td title={problem ?? `Printed as "${quote}"`}>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {invoice.reader && (
            <p className="fine">
              Read by {invoice.reader.model}{invoice.reader.source === "recording" && " (recorded answer)"}. Code checked each value against the page.
            </p>
          )}
        </section>
      )}
    </aside>
  );
}

function Verdict({ invoice }: { invoice: InvoiceDetail }) {
  const { decision, operation, rejected_by, status, error } = invoice;
  const { tone } = statusOf({ status, rejected_by, state: operation?.state ?? null, decision: decision?.decision ?? null });
  const [title, detail] = ((): [string, string] => {
    if (rejected_by && operation) return ["Closed", `By ${rejected_by}. onebill will not send it again.`];
    if (rejected_by) return ["Rejected", `By ${rejected_by}. Nothing was posted.`];
    if (operation?.state === "posted") return [`Posted as bill ${operation.bill_id}`, `Approved by ${operation.approver}.`];
    if (operation?.state === "parked") return ["Stopped, needs you", operation.last_error ?? ""];
    if (operation?.state === "refused") return ["The ERP refused this bill", operation.last_error ?? ""];
    if (operation?.state === "unknown") return ["Did it post? Checking", operation.last_error ?? ""];
    if (operation) return ["Posting", `Approved by ${operation.approver}.`];
    if (status === "reading") return ["Reading", "This takes a few seconds."];
    if (status === "failed") return ["Not read", error ?? ""];
    if (decision?.decision === "ready") return ["Ready to approve", "Every rule passed."];
    if (decision?.decision === "review") return ["Needs a person", decision.bill ? "You can approve it if you say why it is fine." : "It cannot be posted as it is."];
    return ["Do not pay", "The rules refuse this document."];
  })();
  return (
    <div className={`verdict verdict-${tone}`} role="status">
      <h2>{title}</h2>
      <p>{detail}</p>
    </div>
  );
}

/** What happened after the approval, and what the ERP itself says. */
function Books({ invoice }: { invoice: InvoiceDetail }) {
  const bills = invoice.erp_bills;
  return (
    <section>
      <div className="count" data-bad={(bills && bills.length > 1) || undefined}>
        <b>{bills?.length ?? "?"}</b>
        <span>{bills === null ? "The ERP is not answering" : `${bills.length === 1 ? "bill" : "bills"} in the ERP for this invoice`}</span>
      </div>
      <ol className="log">
        {invoice.events.map((e) => (
          <li key={e.id} data-kind={e.kind}>
            <time dateTime={e.at}>{new Date(e.at).toLocaleTimeString("en-GB")}</time>
            <span>{sentence(e)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function sentence({ kind, actor, detail }: InvoiceDetail["events"][number]): string {
  switch (kind) {
    case "received":
      return `Received ${detail}.`;
    case "read":
      return `Read by ${actor}.`;
    case "approved":
      return `Approved by ${actor}.${detail && ` ${detail}`}`;
    case "unknown":
      return `No clear answer: ${detail}.`;
    default:
      return detail;
  }
}

function Action({ invoice, demo, onChange }: Pick<Props, "invoice" | "demo" | "onChange">) {
  const [approver, setApprover] = useState("");
  const [note, setNote] = useState("");
  const [crash, setCrash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { decision, operation, status, rejected_by, id } = invoice;
  const again = operation?.state === "parked";
  if (rejected_by || (operation && !again)) return null;
  if (status === "failed") return <button type="button" className="quiet" onClick={() => void send(`/api/invoices/${id}/read`, {}).then(onChange)}>Read again</button>;
  if (status !== "read" || !decision) return null;

  const bill = decision.bill;
  const needsNote = decision.decision === "review";
  const act = async (path: string, body: object) => {
    setBusy(true);
    setError(null);
    try {
      await send(`/api/invoices/${id}/${path}`, body);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
    onChange();
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const kind = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    if (kind === "reject") return void act("reject", { approver, note });
    void act("approve", { approver, seen: decision.seen, ...(note && { note }), ...(crash && { crash_demo: true }) });
  };
  return (
    <form className="action" onSubmit={submit}>
      {bill && (
        <p className="order">
          Create one bill of <b>{money(bill.total_cents, bill.currency)}</b> for invoice {bill.invoice_number}, due {bill.due_date}, to account <b>{bill.bank_account}</b>.
        </p>
      )}
      <label>
        Your name
        <input required maxLength={80} value={approver} onChange={(e) => setApprover(e.target.value)} autoComplete="name" />
      </label>
      <label>
        {needsNote && bill ? "Why it is fine, or why you reject it" : "Note"}
        <textarea rows={2} maxLength={500} required={needsNote || !bill} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {demo && bill && !again && (
        <label className="switch">
          <input type="checkbox" checked={crash} onChange={(e) => setCrash(e.target.checked)} />
          <span>Kill the poster right after the ERP saves the bill</span>
        </label>
      )}
      <div className="buttons">
        {bill && <button type="submit" value="approve" className="primary" disabled={busy}>{again ? "Approve again" : `Approve ${money(bill.total_cents, bill.currency)}`}</button>}
        <button type="submit" value="reject" className="quiet" disabled={busy} onClick={(e) => { if (!note.trim()) { e.preventDefault(); setError("Say why in the note."); } }}>{again ? "Close" : "Reject"}</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}
