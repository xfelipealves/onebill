import { ArrowLeftIcon, ArrowSquareOutIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { type DragEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { call, type InvoiceDetail, type InvoiceRow, usePolled } from "./api.ts";
import { Panel } from "./panel.tsx";
import { type Mark, Sheet } from "./sheet.tsx";
import { Thread } from "./thread.tsx";
import { StateIcon } from "./state-icon.tsx";
import { FIELD_LABEL, GROUPS, grouped, noteOf, placeOf, statusOf } from "./words.ts";

/** What the reader points at, and from where: a line of the list, or the reason that stopped the invoice. */
export interface Pointer {
  key: string;
  from: "row" | "reason";
}

const onHash = (changed: () => void) => {
  addEventListener("hashchange", changed);
  return () => removeEventListener("hashchange", changed);
};
const useHash = () => useSyncExternalStore(onHash, () => location.hash.slice(1));

export function App() {
  const list = usePolled<{ demo: boolean; invoices: InvoiceRow[] }>("/api/invoices");
  const hash = useHash();
  const [pointed, setPointed] = useState<Pointer | null>(null);
  const [dropping, setDropping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = useMemo(() => {
    const invoices = list.data?.invoices ?? [];
    return GROUPS.map(({ title, tones }) => ({ title, rows: invoices.filter((row) => tones.includes(statusOf(row).tone)) })).filter((g) => g.rows.length);
  }, [list.data]);
  const rows = groups.flatMap((g) => g.rows);
  const row = rows.find((r) => r.id === hash) ?? rows[0];
  const detail = usePolled<InvoiceDetail>(row ? `/api/invoices/${row.id}` : null);
  const invoice = detail.data;
  const marks = useMemo(() => marksOf(invoice), [invoice]);
  // A stopped invoice opens with the thread already on the place that stopped it.
  const suspect = useMemo(() => suspectOf(invoice, marks), [invoice, marks]);
  const pointer = pointed ?? suspect;

  async function add(files: Iterable<File>) {
    setError(null);
    for (const file of files) {
      try {
        const { id } = await call<{ id: string }>(`/api/invoices?filename=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": "application/pdf" }, body: file });
        list.refresh();
        location.hash = id;
      } catch (e) {
        setError(`${file.name}: ${(e as Error).message}`);
      }
    }
  }
  const drag = (over: boolean) => (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDropping(over);
  };

  return (
    <div
      className="desk" data-view={hash ? "invoice" : "list"} data-dropping={dropping || undefined}
      onDragOver={drag(true)} onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
      onDrop={(e) => { drag(false)(e); void add(e.dataTransfer.files); }}
    >
      <div className="queue">
        <header className="brand">
          <h1>onebill</h1>
          <p>One approved invoice, one bill.</p>
        </header>
        {list.offline && <p className="notice" role="status">The service is not answering. Trying again.</p>}
        <Queue groups={groups} chosen={row?.id ?? null} />
        <AddPdf onAdd={add} error={error} />
      </div>

      <main className="sheet" aria-label="Invoice">
        {row ? (
          <>
            <div className="sheet-head">
              <a className="back" href="#"><ArrowLeftIcon aria-hidden /> All invoices</a>
              <h2>{row.supplier ?? row.filename}</h2>
              <p>{row.invoice_number ?? "No number"}</p>
              <a className="open" href={`/api/invoices/${row.id}/pdf`} target="_blank" rel="noreferrer">Open the PDF <ArrowSquareOutIcon aria-hidden /></a>
            </div>
            <Sheet url={`/api/invoices/${row.id}/pdf`} marks={marks} active={pointer?.key ?? null} onActive={(key) => setPointed(key ? { key, from: "row" } : null)} />
          </>
        ) : list.data && (
          <div className="empty">
            <h2>No invoices yet</h2>
            <p>Drop a PDF anywhere on this page. onebill reads it, checks each value against the page, and asks you before it posts anything.</p>
          </div>
        )}
      </main>

      {invoice ? <Panel key={invoice.id} invoice={invoice} demo={list.data?.demo ?? false} pointer={pointer} onPoint={setPointed} onChange={() => { detail.refresh(); list.refresh(); }} /> : row || !list.data ? <PanelSkeleton /> : <aside className="copy" />}
      <Thread pointer={pointer} tone={marks.find((m) => m.key === pointer?.key)?.tone ?? "seen"} />
      {dropping && <p className="drop" role="status">Drop the PDF to add it</p>}
    </div>
  );
}

const suspectOf = (invoice: InvoiceDetail | null, marks: Mark[]): Pointer | null => {
  if (!invoice?.decision || invoice.rejected_by || (invoice.operation && invoice.operation.state !== "parked")) return null;
  const key = invoice.decision.reasons.map((reason) => placeOf(reason, invoice)).find((place) => marks.some((m) => m.key === place));
  return key ? { key, from: "reason" } : null;
};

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

function Queue({ groups, chosen }: { groups: { title: string; rows: InvoiceRow[] }[]; chosen: string | null }) {
  const nav = useRef<HTMLElement>(null);
  const place = groups.flatMap((g) => g.rows).findIndex((row) => row.id === chosen);
  // An approved invoice moves down the list. It stays in sight.
  useEffect(() => {
    // New browsers return a promise here, and React would take a returned value for a clean-up function.
    nav.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [place]);
  /** Up and down move through the list, as in a mail program. */
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const links = [...event.currentTarget.querySelectorAll("a")];
    const next = links[links.indexOf(document.activeElement as HTMLAnchorElement) + step];
    if (!next) return;
    event.preventDefault();
    next.focus();
    next.click();
  };
  return (
    <nav ref={nav} aria-label="Invoices" onKeyDown={move}>
      {groups.map(({ title, rows }) => (
        <section key={title}>
          <h2>{title} <span>{rows.length}</span></h2>
          <ul>
            {rows.map((row) => (
              <li key={row.id}>
                <a href={`#${row.id}`} aria-current={row.id === chosen || undefined}>
                  <StateIcon tone={statusOf(row).tone} />
                  <span className="line">
                    <span className="who">{row.supplier ?? row.filename}</span>
                    <span className="amount">{row.total && grouped(row.total)} <small>{row.currency}</small></span>
                  </span>
                  <span className="line">
                    <span className="which">{row.invoice_number ?? "No number"}</span>
                    <span className="why">{noteOf(row)}</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

function AddPdf({ onAdd, error }: { onAdd: (files: Iterable<File>) => Promise<void>; error: string | null }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="add">
      <input ref={input} type="file" accept="application/pdf" multiple hidden onChange={(e) => { void onAdd([...(e.target.files ?? [])]); e.target.value = ""; }} />
      <button type="button" className="quiet" onClick={() => input.current?.click()}><UploadSimpleIcon aria-hidden /> Add a PDF</button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

const PanelSkeleton = () => (
  <aside className="copy skeleton" aria-hidden>
    <div className="copy-body">
      {[60, 40, 100, 100, 100, 100, 100].map((width, i) => <i key={i} style={{ width: `${width}%` }} />)}
    </div>
  </aside>
);
