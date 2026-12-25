import { CheckIcon, LightningIcon, WarningIcon } from "@phosphor-icons/react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { type InvoiceDetail, send } from "./api.ts";
import type { Pointer } from "./app.tsx";
import { Passage } from "./passage.tsx";
import { StateIcon } from "./state-icon.tsx";
import { asSentence, FIELD_GROUPS, FIELD_LABEL, grouped, money, placeOf, REASON_TITLE, statusOf, type Tone } from "./words.ts";

interface Props {
  invoice: InvoiceDetail;
  demo: boolean;
  pointer: Pointer | null;
  onPoint: (pointer: Pointer | null) => void;
  onChange: () => void;
}

/** One copy of the form. White can go, canary needs a reason, pink stays here. */
const COPY: Record<Tone, "white" | "canary" | "pink"> = { good: "white", busy: "white", done: "white", shut: "white", wait: "canary", held: "pink" };

export function Panel({ invoice, demo, pointer, onPoint, onChange }: Props) {
  const { decision, operation, rejected_by, status } = invoice;
  const { tone } = statusOf({ status, rejected_by, state: operation?.state ?? null, decision: decision?.decision ?? null, approvable: !!decision?.bill });
  const open = !rejected_by && (!operation || operation.state === "parked");
  return (
    <aside className="copy" data-copy={COPY[tone]} aria-label="Decision">
      <div className="copy-body">
        <Verdict invoice={invoice} tone={tone} />
        {!!decision?.reasons.length && open && (
          <ul className="reasons">
            {decision.reasons.map((reason) => {
              const place = placeOf(reason, invoice);
              return (
                <li key={reason.code + reason.detail} data-reason={place} onMouseEnter={() => place && onPoint({ key: place, from: "reason" })} onMouseLeave={() => onPoint(null)}>
                  <strong>{REASON_TITLE[reason.code] ?? reason.code}</strong>
                  <span>{reason.detail}</span>
                </li>
              );
            })}
          </ul>
        )}
        {operation && <Passage invoice={invoice} />}
        <Fields invoice={invoice} pointer={pointer} onPoint={onPoint} />
        <Log invoice={invoice} />
      </div>
      <Stub invoice={invoice} demo={demo} onChange={onChange} />
    </aside>
  );
}

function Verdict({ invoice, tone }: { invoice: InvoiceDetail; tone: Tone }) {
  const { decision, operation, rejected_by, status, error } = invoice;
  const [title, detail] = ((): [string, string] => {
    if (rejected_by && operation) return ["Closed", `By ${rejected_by}. onebill will not send it again.`];
    if (rejected_by) return ["Rejected", `By ${rejected_by}. Nothing was posted.`];
    if (operation?.state === "posted") return [`Posted as bill ${operation.bill_id}`, `Approved by ${operation.approver}.`];
    if (operation?.state === "parked") return ["Stopped, needs you", asSentence(operation.last_error ?? "")];
    if (operation?.state === "refused") return ["The ERP refused this bill", asSentence(operation.last_error ?? "")];
    if (operation?.state === "unknown") return ["Did it post? Checking", asSentence(operation.last_error ?? "")];
    if (operation) return ["Posting", `Approved by ${operation.approver}.`];
    if (status === "reading") return ["Reading", "This takes a few seconds."];
    if (status === "failed") return ["Not read", asSentence(error ?? "")];
    if (decision?.decision === "ready") return ["Ready to approve", "Every rule passed."];
    if (decision?.decision === "review") return ["Needs a person", decision.bill ? "You can approve it if you say why it is fine." : "It cannot be posted as it is."];
    return ["Do not pay", "The rules refuse this document."];
  })();
  return (
    <div className="verdict" role="status">
      <StateIcon tone={tone} />
      <h2>{title}</h2>
      <p>{detail}</p>
    </div>
  );
}

function Fields({ invoice, pointer, onPoint }: Pick<Props, "invoice" | "pointer" | "onPoint">) {
  const suspect = new Set(invoice.decision?.reasons.flatMap((r) => r.fields));
  if (!invoice.fields.length) return null;
  const show = (field: string) => document.querySelector(`.mark[data-key="${CSS.escape(field)}"]`)?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  return (
    <section className="fields">
      <h3>What the page says</h3>
      {FIELD_GROUPS.map((group) => {
        const fields = invoice.fields.filter(({ field }) => group.includes(field));
        return !!fields.length && (
          <ul key={group[0]}>
            {fields.map(({ field, value, quote, problem }) => {
              const doubt = !!problem || suspect.has(field);
              const point = () => onPoint({ key: field, from: "row" });
              return (
                <li key={field}>
                  <button
                    type="button" data-row={field} data-active={(pointer?.from === "row" && pointer.key === field) || undefined} data-doubt={doubt || undefined} title={problem ?? `Printed as "${quote}"`}
                    onMouseEnter={point} onMouseLeave={() => onPoint(null)} onFocus={point} onBlur={() => onPoint(null)} onClick={() => show(field)}
                  >
                    {doubt ? <WarningIcon weight="fill" aria-label="In doubt" /> : <CheckIcon weight="bold" aria-label="Found on the page" />}
                    <span className="label">{FIELD_LABEL[field]}</span>
                    <span className="value">{grouped(value)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        );
      })}
      {invoice.reader && (
        <p className="fine">
          Read by {invoice.reader.model}{invoice.reader.source === "recording" && " (recorded answer)"}. Code checked each value against the page.
        </p>
      )}
    </section>
  );
}

function Log({ invoice }: { invoice: InvoiceDetail }) {
  if (!invoice.operation && !invoice.rejected_by) return null;
  return (
    <section>
      <h3>Every step</h3>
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
    case "rejected":
      return `Rejected by ${actor}. ${detail}`;
    case "unknown":
      return `No clear answer. ${asSentence(detail)}`;
    case "read_failed":
      return `Could not read it. ${asSentence(detail)}`;
    default:
      return detail;
  }
}

const NAME = "onebill.approver";

/** The part a person signs and tears off. */
function Stub({ invoice, demo, onChange }: Pick<Props, "invoice" | "demo" | "onChange">) {
  const [approver, setApprover] = useState(() => localStorage.getItem(NAME) ?? "");
  const [note, setNote] = useState("");
  const [asked, setAsked] = useState(false);
  const [crash, setCrash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const noteBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (asked) noteBox.current?.focus();
  }, [asked]);
  const { decision, operation, status, rejected_by, id } = invoice;
  const again = operation?.state === "parked";
  if (rejected_by || (operation && !again)) return null;
  if (status === "failed") return <div className="stub"><button type="button" className="primary" onClick={() => void send(`/api/invoices/${id}/read`, {}).then(onChange)}>Read again</button></div>;
  if (status !== "read" || !decision) return null;

  const bill = decision.bill;
  const needsNote = decision.decision !== "ready" || !bill;
  const act = async (path: string, body: object) => {
    setBusy(true);
    setError(null);
    try {
      await send(`/api/invoices/${id}/${path}`, body);
      localStorage.setItem(NAME, approver);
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
  const askWhy = () => {
    setError("Say why in the note.");
    setAsked(true);
    noteBox.current?.focus();
  };
  return (
    <form className="stub" onSubmit={submit}>
      {bill && (
        <p className="order">
          Creates one bill of <b>{money(bill.total_cents, bill.currency)}</b>, due <span className="account">{bill.due_date}</span>, to account <b className="account">{bill.bank_account}</b>.
        </p>
      )}
      <label>
        Your name
        <input required maxLength={80} value={approver} onChange={(e) => setApprover(e.target.value)} autoComplete="name" />
      </label>
      {needsNote || asked ? (
        <label>
          {needsNote && bill ? "Why it is fine, or why you reject it" : "Note"}
          <textarea ref={noteBox} rows={2} maxLength={500} required={needsNote} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      ) : (
        <button type="button" className="text" onClick={() => setAsked(true)}>Add a note</button>
      )}
      {demo && bill && !again && (
        <label className="switch">
          <input type="checkbox" checked={crash} onChange={(e) => setCrash(e.target.checked)} />
          <span>Kill the poster right after the ERP saves the bill</span>
          <LightningIcon weight="fill" aria-hidden />
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="buttons">
        {bill && <button type="submit" value="approve" className="primary" disabled={busy}>{again ? "Approve again" : `Approve ${money(bill.total_cents, bill.currency)}`}</button>}
        <button type="submit" value="reject" className={bill ? "quiet" : "primary"} disabled={busy} onClick={(e) => { if (!note.trim()) { e.preventDefault(); askWhy(); } }}>{again ? "Close" : "Reject"}</button>
      </div>
    </form>
  );
}
