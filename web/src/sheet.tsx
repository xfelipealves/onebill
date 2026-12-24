import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";

GlobalWorkerOptions.workerSrc = workerUrl;

export interface Mark {
  key: string;
  label: string;
  page: number;
  box: [number, number, number, number];
  tone: "seen" | "problem";
}

/** The page as the supplier printed it, with a marker over every place a value came from. */
export function Sheet({ url, marks, active, onActive }: { url: string; marks: Mark[]; active: string | null; onActive: (key: string | null) => void }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setDoc(null);
    setFailed(false);
    const task = getDocument({ url });
    let current = true;
    task.promise.then((d) => current && setDoc(d), () => current && setFailed(true));
    return () => {
      current = false;
      void task.destroy();
    };
  }, [url]);

  return (
    <div className="pages" data-pointing={!!active || undefined} tabIndex={0} role="group" aria-label="Pages">
      {failed ? <p className="empty">This PDF could not be shown.</p>
        : !doc ? <div className="paper paper-blank" />
        : Array.from({ length: doc.numPages }, (_, i) => (
            <Page key={`${url}#${i}`} doc={doc} number={i + 1} marks={marks.filter((m) => m.page === i + 1)} active={active} onActive={onActive} />
          ))}
    </div>
  );
}

function Page({ doc, number, marks, active, onActive }: { doc: PDFDocumentProxy; number: number; marks: Mark[]; active: string | null; onActive: (key: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    let cancel = () => {};
    let current = true;
    void doc.getPage(number).then((page) => {
      if (!current || !canvas.current) return;
      const natural = page.getViewport({ scale: 1 });
      setSize({ width: natural.width, height: natural.height });
      // Drawn once at twice the largest width it is shown at, and scaled down by CSS.
      const viewport = page.getViewport({ scale: 1500 / natural.width });
      canvas.current.width = viewport.width;
      canvas.current.height = viewport.height;
      const drawing = page.render({ canvas: canvas.current, viewport });
      cancel = () => drawing.cancel();
      drawing.promise.catch(() => {});
    }, () => {}); // The document was closed while the page was on its way.
    return () => {
      current = false;
      cancel();
    };
  }, [doc, number]);

  const percent = (value: number, whole: number) => `${(100 * value) / whole}%`;
  return (
    <div className="paper" style={size ? { aspectRatio: `${size.width} / ${size.height}` } : undefined}>
      <canvas ref={canvas} role="img" aria-label={`Page ${number} of the invoice`} />
      {size && marks.map(({ key, label, box: [x0, y0, x1, y1], tone }) => (
        <span
          key={key} data-key={key} title={label} className={`mark mark-${tone}`} data-active={active === key || undefined}
          onMouseEnter={() => onActive(key)} onMouseLeave={() => onActive(null)}
          style={{ left: percent(x0 - 3, size.width), top: percent(y0 - 2, size.height), width: percent(x1 - x0 + 6, size.width), height: percent(y1 - y0 + 4, size.height) }}
        />
      ))}
    </div>
  );
}
