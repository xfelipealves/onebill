# Architecture

![The parts of onebill and who talks to whom](architecture/v1.png)

| Process | Code | Holds | Cannot |
|---|---|---|---|
| Approval API | [`src/api`](../src/api), [`src/agent/desk.ts`](../src/agent/desk.ts) | Signing key, read-only MCP token | Post a bill |
| Poster | [`src/agent/poster.ts`](../src/agent/poster.ts) | MCP token that can post | Sign an approval |
| MCP server | [`src/mcp`](../src/mcp) | Public key, the ERP's API key | Sign an approval |
| ERP (mock) | [`src/erp`](../src/erp) | Its own database | |

`src/dev.ts` starts them as separate processes and gives each one only its own secrets.

## Flows

### 1. Read and approve

<img src="architecture/flows/1-approve.png" width="760" alt="The clerk sends a PDF, the model returns quotes, code checks them, and the approval is stored with a signed grant">

### 2. Post, crash, recover

<img src="architecture/flows/2-recover.png" width="760" alt="A poster is killed after the ERP saves the bill. The next poster finds the bill by its operation ID and sends nothing">

## States of an operation

| State | Meaning | Next |
|---|---|---|
| `approved` | A person signed it, nothing was sent | `posting` |
| `posting` | A poster claimed it. If its lease ends, the outcome counts as unknown | `posted`, `unknown`, `parked`, `refused` |
| `unknown` | The bill may exist | `posting`, which looks it up first |
| `posted` | The ERP has the bill | |
| `parked` | A person has to look: too many tries, or the approval was not accepted | `approved` with the same operation ID, after the rules are asked again, or `refused` if the person closes it |
| `refused` | The ERP does not accept this bill, or a person closed it | |

The maps are drawn by `docs/architecture/draw.py` and `draw_flows.py`. To rebuild them, run `docs/architecture/render.sh`
with `CHROME` set to a Chrome binary.
