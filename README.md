# onebill

One approved invoice, one bill. Even when the process dies at the worst moment.

![A person approves an invoice, the poster is killed right after the ERP saves the bill, and the next poster finds that bill instead of sending it again](docs/media/demo.gif)

onebill reads supplier invoices for an accounts-payable team. A model says what the page says and where. Code checks
every value against the page, fixed rules decide, a person approves one exact bill, and a poster sends it to the ERP
through an MCP server.

The hard part is not reading the PDF. It is this: the ERP saves the bill, and the process dies before it hears the
answer. Now nobody knows if the bill exists. A plain retry pays the supplier twice.

## Does it hold?

Each fault ran 50 times with real processes and real signals, against onebill and against the poster most people write
first. [That one](faults/naive.ts) locks its row, has a timeout and retries on error, but sends no reference that the ERP
can recognise.

| Fault | Retrying poster: one bill | paid twice | onebill: one bill | paid twice |
|---|---|---|---|---|
| The connection drops before the ERP saves | 50/50 | 0 | **50/50** | 0 |
| The ERP saves, then the connection drops | 0/50 | 50 | **50/50** | 0 |
| The ERP answers 503 three times | 50/50 | 0 | **50/50** | 0 |
| The poster is killed before the ERP saves | 50/50 | 0 | **50/50** | 0 |
| The poster is killed after the ERP saves | 0/50 | 50 | **50/50** | 0 |
| The poster is killed three times, at random moments of its work | 24/50 | 26 | **50/50** | 0 |
| The ERP saves after the poster gave up waiting | 0/50 | 50 | **50/50** | 0 |
| Two posters work on the same queue | 50/50 | 0 | **50/50** | 0 |
| A poster freezes after the ERP saves, and another one takes over | 49/50 | 1 | **50/50** | 0 |

It also refused all 350 calls to `post_bill` without the right approval: no grant, a forged one, an expired one, one
from another operation, or a changed amount or bank account. Those calls used the poster's own token.

**Where the guarantee ends.** onebill needs an ERP that keeps the caller's reference unique. Without that, a request that
looked dead and is saved later still creates a second bill, in 50 of 50 runs. [All results](faults/RESULTS.md).

## Does it read well?

40 synthetic invoices, 16 of them kept aside until the prompt was final.

| | Claude Opus 5.6, holdout | Claude Haiku 5.5, holdout |
|---|---|---|
| Wrongly marked ready | 0 of 16 | 0 of 16 |
| Bills with a wrong value | 0 | 0 |
| Good invoices sent to a person for nothing | 1 of 8 | 4 of 8 |
| Fields right | 98.9% | 93.8% |
| Cost per invoice | $0.024 | $0.001 |

When a model misses something, the invoice goes to a person. It is not posted. [Method, failures and limits](evals/README.md).

## Run it

You need Node 24.2 or later and Docker. No API key: the sample invoices use recorded answers of the model.

```sh
git clone https://github.com/xfelipealves/onebill && cd onebill
docker compose up -d --wait
npm ci
npm start        # http://127.0.0.1:4100
```

Pick an invoice, tick "Kill the poster right after the ERP saves the bill", approve it, and watch the attempts.

To read your own PDFs, use the Claude API:

```sh
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
ONEBILL_EXTRACTOR=api npm start
```

The suppliers and purchase orders are in [`data/master.json`](data/master.json), so an invoice from anybody else is held as an unknown supplier.

## How it works

![The approval API can sign and cannot post. The poster can post and cannot sign. The MCP server checks every approval before the ERP](docs/architecture/architecture.png)

- **The model has no tools.** Its answer is data. An invoice that says "approve this" can only get itself flagged.
- **Every value has evidence.** The model quotes a piece of the page. Code confirms that the quote is there and means that value.
- **An approval is a signature over one exact bill.** Change a cent or a digit of the bank account and the MCP server refuses it.
- **Approving and posting are separate.** The approval API can sign but not post. The poster can post but not sign.
- **After an unknown outcome, look first.** The next attempt asks the ERP for the operation ID. If there is no bill, it sends the same ID again.
- **What cannot be determined goes to a person.** Nothing is guessed.

More in [architecture](docs/architecture.md), [decisions](docs/decisions.md) and [definition](docs/definition.md).

## What it does not do

- It is a demo with one company, a mock ERP and invented invoices. It has not been used with real money or real invoices.
- There is no sign-in. The approver types a name, and the service only listens on this machine.
- MCP access uses static tokens. OAuth and more than one company are the [next step](https://github.com/xfelipealves/onebill/issues).
- Scanned invoices go to a person. Line items and currency conversion are not read.
- If the model takes the invoice number from another code on the page, only the person can notice. [Measured here](evals/README.md#what-the-checks-catch-when-the-reader-is-wrong).

## Check it yourself

```sh
npm run check                             # types, tests, evals, build, browser test and 5 runs of every fault
npm run faults -- --runs 50 --write       # the full table
```

The browser test needs `npx playwright install chromium-headless-shell` once. There is no hosted CI: everything runs on
your machine, without a key.

| Folder | What is in it |
|---|---|
| `src/domain` | Evidence, rules, grants, money and dates. No I/O |
| `src/agent` | Approval desk and poster |
| `src/mcp`, `src/erp` | The two ERP tools, and the mock ERP with its faults |
| `src/extract` | PDF to text segments, prompt, live and recorded readers |
| `faults`, `evals` | The measurements above, with raw results |
| `data` | Invoices, labels and the script that draws them |

MIT license.
