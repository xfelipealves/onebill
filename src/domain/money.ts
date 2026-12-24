/** Money is an integer number of cents. Floats never hold an amount. */
export type Cents = number;

const CURRENCY = "(?:[A-Z]{3}|[A-Z]{0,2}[$£€])";
const AMOUNT = new RegExp(`^(-)?\\s*${CURRENCY}?\\s*(-)?\\s*(\\d{1,3}([.,' ])\\d{3}(?:\\4\\d{3})*|\\d+)([.,])(\\d{2})\\s*${CURRENCY}?$`);

/**
 * Reads one printed amount: `$1,234.50`, `1.234,50 €`, `GBP 976.20`, `-$5.00`.
 * Anything that is not exactly one amount is null: `(5.00)` and `5.00 CR` mean something else, and it does not guess.
 */
export function parseMoney(text: string): Cents | null {
  const plain = text.replace(/[\u00a0\u2009\u202f]/g, " ").replace(/’/g, "'").replace(/[−–]/g, "-").trim();
  const match = AMOUNT.exec(plain);
  if (!match) return null;
  const [, sign, innerSign, whole = "", thousands, decimal, cents = ""] = match;
  if (thousands === decimal || (sign && innerSign)) return null;
  const value = Number(whole.replace(/\D/g, "")) * 100 + Number(cents);
  if (!Number.isSafeInteger(value)) return null;
  return sign || innerSign ? -value : value;
}

export function formatCents(cents: Cents): string {
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
