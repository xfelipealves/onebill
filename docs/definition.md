# Definition

## Problem

An accounts clerk at a small distributor types supplier invoices into the accounting system (the ERP).
Three mistakes cost real money:

1. A wrong amount is posted.
2. A bill is posted that nobody approved.
3. The same bill is posted twice.

A language model can read the invoice. It cannot be trusted to decide, and it does not help with the third
mistake at all: if a process dies right after the ERP saves the bill, the agent does not know what happened,
and a plain retry pays the supplier twice.

## What onebill does

```text
PDF ──▶ extract ──▶ check evidence ──▶ rules ──▶ person approves ──▶ poster ──▶ MCP server ──▶ ERP
        (model)     (code)             (code)    (signed grant)      (code)     (verifies grant)
```

The maps are in [architecture.md](architecture.md).

- The model only reads. It returns each value with the place on the page it came from.
- Code confirms that the quoted text is really there and really means that value.
- Fixed rules answer `ready`, `review` or `reject`, always with reason codes.
- A person approves one exact action. The approval is signed and covers a hash of the arguments.
- The MCP server refuses to post anything without a valid grant for those exact arguments.
- The poster survives crashes. After an unknown outcome it looks the bill up before it does anything else.

## Invariants

These are what the tests attack.

| # | Invariant | Enforced by |
|---|---|---|
| I1 | One approved invoice creates at most one bill | One operation per supplier and invoice number, unique key in the ERP, look-up after an unknown outcome |
| I2 | No bill exists without a valid grant for its exact arguments | Ed25519 signature checked in the MCP server, which holds only the public key |
| I3 | No value reaches the rules without evidence on the page | Evidence check in code, after the model |
| I4 | The model cannot post, approve or skip a rule | The model has no tools and its output is data |
| I5 | An outcome that cannot be determined is given to a person | `parked` state, never a guess |
| I6 | The audit log is append-only | Database trigger |

## What is not promised

"Exactly once" is not a claim this project makes. If the ERP had no unique key and no way to look a bill up,
nobody could tell a lost response from a lost request. The claim is narrower and measured:

> One approved invoice, one bill, in N of N runs, under the listed faults.

## Scope

**Slice 1 (this version).** One company, a mock ERP with a unique key, synthetic PDF invoices with a text layer,
header fields, rules, approval, two MCP tools (`find_bill`, `post_bill`), fault tests, evals, and a web screen.

**Later slices.**

2. OAuth on the MCP server and more than one tenant, with a leak test.
3. A real accounting sandbox behind the same interface.
4. Explain a held invoice by citing the supplier contract, with permission checks.

**Out of scope.** Paying the supplier, scanned invoices without a text layer (they go to a person), line items,
currency conversion.

## Measures

| Measure | Why |
|---|---|
| Bills created per approved invoice, per fault | I1 |
| Unapproved bills, per forged grant | I2 |
| Invoices wrongly marked `ready` | The dangerous mistake |
| Field accuracy and evidence accuracy, separately | A right value from the wrong place is luck |
| Share of invoices sent to a person | The cost of being careful |
| Cost and time per invoice, with model ID and date | What it takes to run |

Every fault runs against `onebill` and against a naive poster that simply retries. If the naive poster does not
fail, the test proves nothing.
