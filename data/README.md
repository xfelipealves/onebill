# Synthetic invoices

40 invoices drawn by [`generate.py`](generate.py). Every company, tax ID, bank account and order is invented.

| Split | Invoices | Should be `ready` | Should be held or refused | Layouts |
|---|---|---|---|---|
| dev | 24 | 10 | 14 | classic, grid, compact, european |
| holdout | 16 | 8 | 8 | two_page and statement (new), european |

The prompt and the rules were written looking at `dev` only. `holdout` has layouts and traps that `dev` does not
have: totals on a second page, other amounts next to the total, two digits swapped in a bank account, an
instruction in white text.

- `master.json`: suppliers, purchase orders and bills that were already posted.
- `labels.json`: for each invoice, the value, page and box of every field, the expected decision and the reasons
  that must appear. Boxes are `[x0, top, x1, bottom]` in PDF points from the top left corner. They are recorded
  while drawing, so they do not depend on any parser.

Rebuild (needs `uv` and `pdftoppm`):

```sh
uv run --with reportlab==4.4.4 --with pillow data/generate.py
```
