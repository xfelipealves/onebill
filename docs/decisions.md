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

The unique key is what makes this safe. [The fault runs](../faults/RESULTS.md) show it: against an ERP that ignores
the reference, a late save still creates a second bill. Before connecting a real ERP, check how long it keeps the
reference and what it does with a repeated one.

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

## 7. An invoice is a supplier and a number, not a file

The same invoice can arrive twice as two different PDFs, and both can be approved before either is posted. The
database allows one operation per supplier and invoice number. Approvals run one at a time, so two invoices cannot
both use what is left on a purchase order. **Rejected:** relying on the duplicate rule alone. It asks the ERP, and the
ERP does not know about a bill that is still waiting.

## 8. Who approves cannot post, and who posts cannot approve

The approval API has the signing key and a read-only token. The poster has a token that can post and no key. The MCP
server has the ERP's API key, so it is the part to trust and to keep small. **Rejected:** one service with every
secret. It is simpler, but then a bug in the part that reads strangers' PDFs can also pay them.

## 9. One piece of text answers one question

`evals/wrong-reader.ts` breaks a perfect reading on purpose. The first run showed that a wrong invoice number passed
every check when it was some other code on the page. Now the same text cannot support two fields, and an amount or a
date cannot be an identifier. That took the misses from 168 to 34. The rest is left to the person, who sees the marker.

## 10. Every approval asks the rules again

The screen sends back a hash of what it showed: the bill and every reason. If anything changed since then, the approval
is refused and the person looks again. This matters most for a parked bill, because somebody may have typed it into the
ERP by hand in the meantime. **Rejected:** approving the hash of the bill alone. A note written for one warning would
then cover another one that nobody saw.

## 11. Code gives a second opinion on the document type

No quote proves that a page is an invoice, so a credit note that the model calls an invoice would pass the evidence
check. Code looks for the titles of other documents and sends those pages to a person. The list is in English. For
another language only the model's answer is left, so the list has to grow with the languages.

## 12. The screen shows where the problem is and what can be done

The right-hand side is a copy of an office form, and its colour is the answer: white can go, yellow can go with a reason,
pink cannot go. A line joins each value to its place on the page, and a stopped invoice opens with that line already on
the place that stopped it. The attempts of the poster all point to one box, "In the ERP", with the number of bills in it.
**Rejected:** a table with status badges. It shows what the system thinks, and the clerk still has to look for why.
