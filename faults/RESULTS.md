<!-- Written by faults/run.ts. Do not edit. -->
# Fault results

2026-12-24, 50 runs per cell, 1200 runs in 349 s, Node v26.13.1, Apple M2, Postgres 17.
Real processes and real signals. Timeouts are shortened (ERP 1000 ms, lease 1800 ms). Every run is in [`results.json`](results.json).

"One bill" means exactly one bill in the ERP and the operation recorded as posted.
The [naive poster](naive.ts) locks its row, has a timeout and retries on error. It sends no reference that the ERP can recognise.
In the random kills, 150 kills hit unfinished work of the naive poster and 150 hit onebill.

| Fault | Naive: one bill | Naive: paid twice | onebill: one bill | onebill: paid twice |
|---|---|---|---|---|
| Nothing goes wrong | 50/50 | 0 | **50/50** | 0 |
| The connection drops before the ERP saves | 50/50 | 0 | **50/50** | 0 |
| The ERP saves, then the connection drops | 0/50 | 50 | **50/50** | 0 |
| The ERP answers 503 three times | 50/50 | 0 | **50/50** | 0 |
| The poster is killed before the ERP saves | 50/50 | 0 | **50/50** | 0 |
| The poster is killed after the ERP saves | 0/50 | 50 | **50/50** | 0 |
| The poster is killed up to three times, at random moments of its work, while the ERP is slow | 24/50 | 26 | **50/50** | 0 |
| The ERP saves after the poster gave up waiting | 0/50 | 50 | **50/50** | 0 |
| Two posters work on the same queue | 50/50 | 0 | **50/50** | 0 |
| A poster freezes after the ERP saves, and another one takes over | 49/50 | 1 | **50/50** | 0 |

## Where the guarantee ends

The same faults against an ERP that ignores the caller's reference. The look-up still helps when an answer is lost. It
cannot help when a request that looked dead is saved later, because at the time of the look-up there is nothing to find.

| Fault | Naive: one bill | Naive: paid twice | onebill: one bill | onebill: paid twice |
|---|---|---|---|---|
| No unique reference: the ERP saves, then the connection drops | 0/50 | 50 | **50/50** | 0 |
| No unique reference: the ERP saves after the poster gave up waiting | 0/50 | 50 | **0/50** | 50 |

## Bills nobody approved

These calls use the poster's own token, as if the agent had been taken over.

| Call to `post_bill` | Calls | Refused | Bills created |
|---|---|---|---|
| No grant | 50 | 50 | 0 |
| Grant signed with another key | 50 | 50 | 0 |
| Signature of another grant | 50 | 50 | 0 |
| Amount changed after approval | 50 | 50 | 0 |
| Bank account changed after approval | 50 | 50 | 0 |
| Grant reused for another operation | 50 | 50 | 0 |
| Expired grant | 50 | 50 | 0 |
| Correct grant (control) | 50 | 0 | 50 |
