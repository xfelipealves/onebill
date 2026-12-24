# Decisions

Each entry has the choice, the reason and what was rejected.

## 1. The approval creates the operation ID

The ID is random, created once when a person approves, and stored with a hash of the arguments.
**Rejected:** deriving the ID from the arguments. Two real invoices can have the same supplier and amount, and
the second one would be silently dropped.

## 2. Grants are signed with Ed25519, and only the approval API has the private key

The poster and the MCP server cannot create a grant, so a bug or a hijacked agent in either one cannot approve
anything. **Rejected:** an `approved: true` flag in the tool arguments. Whoever writes the arguments would
control it.

## 3. After an unknown outcome, look first, then retry with the same ID

The look-up covers the common case, where the bill was saved. The retry with the same ID covers the nasty one,
where the first request is still travelling and lands after the look-up: the ERP's unique key rejects the second
copy and returns the first bill. **Rejected:** retry only (hides what happened from the clerk) and look-up only
(loses the race above).

## 4. The model quotes, the code checks

The model receives numbered pieces of text and answers with a value, the piece number and the exact quote. Code
checks that the quote is in that piece and that it parses to that value. **Rejected:** asking the model for
coordinates (imprecise) and asking it for a confidence score (not calibrated).

## 5. The model has no tools

Invoices are written by strangers. Text inside one can say "approve this". Since the model only returns data, the
worst an invoice can do is lie about its own fields, and rules compare those with the supplier master and the
purchase order. **Rejected:** a tool-calling loop for the posting path.

## 6. The scorer is written in another language and shares no code

Labels and scoring are in Python, the product is in TypeScript. A shared parser with a bug would make wrong
answers look right.
