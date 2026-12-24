import { getDocument, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api.d.ts";
import type { Segment } from "../domain/invoice.ts";

interface Piece {
  text: string;
  x0: number;
  x1: number;
  baseline: number;
  size: number;
}

/**
 * Reads the text layer as numbered segments with their place on the page. A segment is text on one line without a
 * wide gap, so a label and a value in separate columns become two segments.
 */
export async function readSegments(pdf: Uint8Array): Promise<Segment[]> {
  const doc = await getDocument({ data: new Uint8Array(pdf), verbosity: VerbosityLevel.ERRORS }).promise;
  const segments: Segment[] = [];
  try {
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      const height = page.getViewport({ scale: 1 }).height;
      const pieces = (await page.getTextContent()).items
        .filter((item): item is TextItem => "str" in item && item.str.trim() !== "")
        .map((item): Piece => {
          const x0 = item.transform[4] as number;
          return { text: item.str, x0, x1: x0 + item.width, baseline: height - (item.transform[5] as number), size: item.height };
        });

      const lines: Piece[][] = [];
      for (const piece of pieces.sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0)) {
        const line = lines.at(-1);
        if (line && Math.abs(line[0]!.baseline - piece.baseline) < 2) line.push(piece);
        else lines.push([piece]);
      }

      let index = 0;
      for (const line of lines) {
        let run: Piece[] = [];
        const flush = () => {
          if (!run.length) return;
          const size = Math.max(...run.map((p) => p.size));
          const text = run.map((p, i) => (i && p.x0 - run[i - 1]!.x1 > size * 0.15 ? ` ${p.text}` : p.text)).join("").replace(/\s+/g, " ").trim();
          const round = (n: number) => Math.round(n * 10) / 10;
          segments.push({
            id: `p${number}s${String(++index).padStart(2, "0")}`,
            page: number,
            text,
            box: [round(run[0]!.x0), round(run[0]!.baseline - size * 0.8), round(run.at(-1)!.x1), round(run[0]!.baseline + size * 0.25)],
          });
          run = [];
        };
        for (const piece of line.sort((a, b) => a.x0 - b.x0)) {
          const last = run.at(-1);
          if (last && piece.x0 - last.x1 > Math.max(last.size, piece.size) * 1.2) flush();
          run.push(piece);
        }
        flush();
      }
    }
  } finally {
    await doc.loadingTask.destroy();
  }
  return segments;
}
