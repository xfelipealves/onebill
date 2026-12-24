/** Money is an integer number of cents. Floats never hold an amount. */
export type Cents = number;

/**
 * Reads one printed amount: `$1,234.50`, `1.234,50 €`, `GBP 976.20`.
 * The last separator with two digits after it is the decimal one. Anything else is null, never a guess.
 */
export function parseMoney(text: string): Cents | null {
  const digits = text.replace(/[^\d.,-]/g, "");
  const match = /^(-?)(\d{1,3}(?:([.,])\d{3})*|\d+)([.,])(\d{2})$/.exec(digits);
  if (!match) return null;
  const [, sign, whole = "", thousands, decimal, cents = ""] = match;
  if (thousands && thousands === decimal) return null;
  const value = Number(whole.replace(/[.,]/g, "")) * 100 + Number(cents);
  return Number.isSafeInteger(value) ? (sign ? -value : value) : null;
}

export function formatCents(cents: Cents): string {
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
