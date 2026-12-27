# Load test results (local, mock mode)

Script: `npm run load-test -- [requests] [concurrency]`
(`scripts/load-test.ts` — boots API in-process, seeded demo, mixes
`GET /dashboard` and `POST /flows/simulate`, mock Meta, in-memory store.
No Postgres/Redis/Meta — this measures API + flow logic only, not staging.)

## Run 2026-12-26 (build VM, shared CPU)

| Requests | Concurrency | Errors | Elapsed | Req/s | p50 | p95 | p99 | Max |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 500 | 20 | 0 | 787 ms | 635 | 24 ms | 91 ms | 209 ms | 250 ms |

Notes:
- Flow simulate sends mock replies and schedules jobs, so this is heavier
  than a plain read endpoint.
- Re-run on staging (real Postgres/Redis/host) before quoting capacity to
  clients; Meta rate limits, not this API, are the expected bottleneck.
