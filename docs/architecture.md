# Architecture

![The approval API can sign and cannot post. The poster can post and cannot sign. The MCP server checks every approval before the ERP](architecture/architecture.png)

| Process | Code | Holds | Cannot |
|---|---|---|---|
| Approval API | [`src/api`](../src/api), [`src/agent/desk.ts`](../src/agent/desk.ts) | Signing key, read-only MCP token | Post a bill |
| Poster | [`src/agent/poster.ts`](../src/agent/poster.ts) | MCP token that can post | Sign an approval |
| MCP server | [`src/mcp`](../src/mcp) | Public key, the ERP's API key | Sign an approval |
| ERP (mock) | [`src/erp`](../src/erp) | Its own database | |

`src/dev.ts` starts them as separate processes and gives each one only its own secrets.

## Flows

### 1. Read and approve

<img src="architecture/approve.png" width="860" alt="The clerk sends a PDF, the model returns quotes, code checks them, and the approval is stored with a signed grant">

### 2. Post, crash, recover

<img src="architecture/recover.png" width="860" alt="A poster is killed after the ERP saves the bill. The next poster finds the bill by its operation ID and sends nothing">

## States of an operation

| State | Meaning | Next |
|---|---|---|
| `approved` | A person signed it, nothing was sent | `posting` |
| `posting` | A poster claimed it. If its lease ends, the outcome counts as unknown | `posted`, `unknown`, `parked`, `refused` |
| `unknown` | The bill may exist | `posting`, which looks it up first |
| `posted` | The ERP has the bill | |
| `parked` | A person has to look: too many tries, or the approval was not accepted | `approved` with the same operation ID, after the rules are asked again, or `refused` if the person closes it |
| `refused` | The ERP does not accept this bill, or a person closed it | |

Each map is an HTML file in [`docs/architecture`](architecture). After a change, run `node docs/architecture/render.ts` to write
the PNG files again.
