import { useEffect, useRef } from "react";
import type { Pointer } from "./app.tsx";

const RADIUS = 8;

/** A pen line from the value on the page to the place in the panel that uses it. */
export function Thread({ pointer, tone }: { pointer: Pointer | null; tone: "seen" | "problem" }) {
  const svg = useRef<SVGSVGElement>(null);
  const [key, from] = [pointer?.key, pointer?.from];
  useEffect(() => {
    if (!key || !svg.current) return;
    const [line, end] = [svg.current.querySelector("path")!, svg.current.querySelector("circle")!];
    const find = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    let frame = 0;
    let last = "";
    // Both ends move when either side scrolls, so the line is measured again on every frame while it is shown.
    const draw = () => {
      const [mark, target] = [find(`.mark[data-key="${CSS.escape(key)}"]`), find(`[data-${from}="${CSS.escape(key)}"]`)];
      const [page, list] = [find(".pages"), find(".copy-body")];
      let d = "";
      if (mark && target && page && list && page.right <= list.left && target.width) {
        const [y1, y2] = [mark.bottom + 1.5, target.top + Math.min(target.height / 2, 14)];
        const shown = mark.top >= page.top && mark.bottom <= page.bottom && y2 >= list.top && y2 <= list.bottom;
        const turn = list.left - 18;
        const r = Math.min(RADIUS, Math.abs(y2 - y1) / 2);
        const way = Math.sign(y2 - y1) || 1;
        if (shown) d = `M${mark.left} ${y1}H${turn - r}Q${turn} ${y1} ${turn} ${y1 + way * r}V${y2 - way * r}Q${turn} ${y2} ${turn + r} ${y2}H${target.left - 9}`;
        end.setAttribute("cx", String(target.left - 9));
        end.setAttribute("cy", String(y2));
      }
      if (d !== last) {
        line.setAttribute("d", d);
        svg.current!.dataset.shown = String(d !== "");
        last = d;
      }
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [key, from]);
  return (
    <svg ref={svg} className={`thread thread-${tone}`} data-on={!!pointer || undefined} aria-hidden>
      <path pathLength={1} key={`${key}-${from}`} />
      <circle r={3.5} />
    </svg>
  );
}
