import { useMemo, useRef, useState } from "react";
import { call, type InvoiceDetail, type InvoiceRow, usePolled } from "./api.ts";
import { Panel } from "./panel.tsx";
import { type Mark, Sheet } from "./sheet.tsx";
import { FIELD_LABEL, statusOf } from "./words.ts";

export function App() {
  const list = usePolled<{ demo: boolean; invoices: InvoiceRow[] }>("/api/invoices");
  const [chosen, setChosen] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const invoices = list.data?.invoices ?? [];
  const id = chosen ?? invoices[0]?.id ?? null;
  const detail = usePolled<InvoiceDetail>(id && `/api/invoices/${id}`);
  const marks = useMemo(() => marksOf(detail.data), [detail.data]);

  return (
    <div className="desk">
      <header className="bar">
        <h1>onebill</h1>
        <p>One approved invoice, one bill.</p>
        {list.offline && <p className="offline" role="status">The service is not answering. Trying again.</p>}
      </header>
      <Queue invoices={invoices} chosen={id} onChoose={(next) => { setChosen(next); setActive(null); }} />
      <main className="sheet" aria-label="Invoice">
        {id ? <Sheet url={`/api/invoices/${id}/pdf`} marks={marks} active={active} onActive={setActive} /> : <p className="empty">Add a PDF invoice to begin.</p>}
      </main>
      {detail.data ? <Panel key={detail.data.id} invoice={detail.data} demo={list.data?.demo ?? false} active={active} onActive={setActive} onChange={detail.refresh} /> : <aside className="panel" />}
    </div>
  );
}

function marksOf(invoice: InvoiceDetail | null): Mark[] {
  if (!invoice) return [];
  const suspect = new Set(invoice.decision?.reasons.flatMap((r) => r.fields));
  const byPlace = new Map<string, Mark>();
  for (const { field, segment, problem } of invoice.fields) {
    // The currency is read from an amount that has its own mark.
    if (!segment || field === "currency") continue;
    byPlace.set(field, { key: field, label: FIELD_LABEL[field] ?? field, page: segment.page, box: segment.box, tone: problem || suspect.has(field) ? "problem" : "seen" });
  }
  for (const s of invoice.instructions) byPlace.set(s.id, { key: s.id, label: "Text that gives orders", page: s.page, box: s.box, tone: "problem" });
  return [...byPlace.values()];
}

function Queue({ invoices, chosen, onChoose }: { invoices: InvoiceRow[]; chosen: string | null; onChoose: (id: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  async function add(files: FileList | null) {
    setError(null);
    for (const file of files ?? []) {
      try {
        const { id } = await call<{ id: string }>(`/api/invoices?filename=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": "application/pdf" }, body: file });
        onChoose(id);
      } catch (e) {
        setError(`${file.name}: ${(e as Error).message}`);
      }
    }
  }
  return (
    <nav className="queue" aria-label="Invoices">
      <ul>
        {invoices.map((row) => {
          const status = statusOf(row);
          return (
            <li key={row.id}>
              <button type="button" aria-current={row.id === chosen || undefined} onClick={() => onChoose(row.id)}>
                <span className="who">{row.supplier ?? row.filename}</span>
                <span className="amount">{row.total ?? ""} <small>{row.currency}</small></span>
                <span className="which">{row.invoice_number ?? "Nothing could be read"}</span>
                <span className={`chip chip-${status.tone}`}>{status.text}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <input ref={input} type="file" accept="application/pdf" multiple hidden onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
      <button type="button" className="quiet" onClick={() => input.current?.click()}>Add a PDF</button>
      {error && <p className="error" role="alert">{error}</p>}
    </nav>
  );
}
