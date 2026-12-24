/** USD per million tokens, input and output. Checked on 2026-12-24. */
const PRICES: Record<string, [number, number]> = {
  "claude-opus-5-6": [4, 20],
  "claude-sonnet-5-6": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};

/** List price without cache discounts. Null for a model that is not in the table. */
export function listPrice(model: string, inputTokens: number, outputTokens: number): number | null {
  const price = PRICES[model];
  return price ? (inputTokens * price[0] + outputTokens * price[1]) / 1e6 : null;
}
