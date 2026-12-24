export type DateOrder = "MDY" | "DMY";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function iso(year: string, month: number, day: string): string | null {
  const text = `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) ? text : null;
}

/**
 * Every date a printed text can mean, as ISO dates. `03/11/2026` means two different days, so it returns both
 * unless the caller knows the supplier's order.
 */
export function readDate(text: string, order?: DateOrder): string[] {
  const t = text.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) return [iso(m[1]!, Number(m[2]), m[3]!)].filter((d) => d !== null);

  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
  if (m) return [iso(m[3]!, Number(m[2]), m[1]!)].filter((d) => d !== null);

  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) {
    const mdy = iso(m[3]!, Number(m[1]), m[2]!);
    const dmy = iso(m[3]!, Number(m[2]), m[1]!);
    const picked = order === "MDY" ? [mdy] : order === "DMY" ? [dmy] : [mdy, dmy];
    return [...new Set(picked.filter((d) => d !== null))];
  }

  m = /^(\d{1,2}) ([A-Za-z]{3,9})\.? (\d{4})$/.exec(t);
  const day = m?.[1] ?? null;
  const n = m ?? /^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/.exec(t);
  if (!n) return [];
  const month = MONTHS.indexOf((day ? n[2]! : n[1]!).slice(0, 3).toLowerCase()) + 1;
  const date = month ? iso(n[3]!, month, day ?? n[2]!) : null;
  return date ? [date] : [];
}
