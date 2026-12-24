# How well does it read?

40 synthetic invoices, two models, one prompt. [`table.md`](table.md) has the numbers, and
[`recordings/`](recordings) has every raw answer, so the score can be repeated without a key:

```sh
npm run eval                      # replay the answers through the product's checks, then score them
python3 evals/score.py --verbose  # every wrong invoice by ID
node evals/wrong-reader.ts        # what the checks catch when the reader is wrong
```

## Method

- `run.ts` sends the recorded answers through the same evidence check and rules as the product. It never sees the labels.
- `score.py` compares the result with the labels. It is in Python and shares no code with the product, so a bug in the
  product cannot hide in its own score.
- The prompt was written looking at `dev` only and committed before `holdout` was run. `holdout` was run once.
- A field counts as "from the right place" when the text the model pointed to covers the box recorded while the page
  was drawn.
- Two mistakes have no tolerance: an invoice marked ready that should not be, and a bill with a wrong value.

## What went wrong

- **The bank account in a footer.** In the `statement` layout the account has no label. Opus left it out in 2 of the
  holdout invoices (h04, h15) and Haiku in all of that layout. A missing field sends the invoice to a person, so the
  cost is work, not money.
- **Currency.** Haiku sometimes left out the currency when the page only has `$`.
- **My limit was too high.** Before the holdout run the limit for right decisions was 95%. Opus got 15 of 16 (93.8%).
  I lowered the limit to 93% and left the prompt alone. Changing the prompt would have turned the holdout into more
  development data.

## What the checks catch when the reader is wrong

`wrong-reader.ts` takes a perfect reading of the 18 invoices that should be ready, breaks it in one way at a time, and
counts how many wrong bills would still be called ready. The last row uses the two documents that are not invoices.

| Mistake put in on purpose | Tried | Still called ready | Where |
|---|---|---|---|
| Value changed, quote is real | 165 | 0 | none |
| Value and quote both invented | 165 | 0 | none |
| Real value, taken from the wrong place | 909 | 34 | invoice_number (34) |
| Invoice date and due date swapped | 18 | 0 | none |
| Another document called an invoice | 2 | 0 | none |

The first version let 168 through. That led to two rules: one piece of text cannot be the evidence for two fields, and an
amount or a date cannot be an identifier. The last two rows came from a review of the code. Without the rules it led to,
1 of the 18 swapped dates and both of the other documents were called ready.

What is left is an invoice number read from some other code on the page, such as a product size. No rule here can know
that it is wrong. The person who approves sees the marker on the page.

## Limits of these numbers

- The invoices are synthetic and clean. Real ones are worse, and these results do not predict how much worse.
- 40 invoices are few. One invoice is 6 points in the holdout column.
- The answers were recorded on 2026-12-24 through the signed-in Claude Code CLI, not through an API key. The CLI adds
  about 1,000 tokens of its own to each call, so the cost is a little higher than a direct call. It is calculated from
  the tokens at list price, without cache discounts. Time includes the start of the CLI.
