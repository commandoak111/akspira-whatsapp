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

## Run 2026-12-29 (Team D, shared build VM, parallel teams running)

Script now also reports status counts, mean, and per-endpoint latency.

| Requests | Concurrency | Errors | Elapsed | Req/s | mean | p50 | p95 | p99 | Max |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 500 | 20 | 0 | 2,149 ms | 233 | 85 ms | 84 ms | 175 ms | 420 ms | 500 ms |
| 500 | 20 | 0 | 835 ms | 599 | 33 ms | 28 ms | 46 ms | 204 ms | 228 ms |
| 1,000 | 50 | 0 | 1,656 ms | 604 | 81 ms | 56 ms | 237 ms | 707 ms | 740 ms |

Notes:
- All responses HTTP 200 in every run; zero errors at concurrency 50.
- The 233 req/s run coincided with other teams' test suites on the same
  VM (load average ~2.0); the immediate rerun at 599 req/s matches the
  2026-12-26 baseline (635 req/s). Treat absolute numbers as
  environment-bound, not capacity claims.
- Per-endpoint (500/20 rerun): `GET /dashboard` mean 31 ms p95 44 ms;
  `POST /flows/simulate` mean 35 ms p95 117 ms (flow + mock send is the
  heavier path, as before).
- Still mock/in-process: no Postgres write-through, Redis, Meta, or
  Render CPU limits. Re-run against staging before quoting capacity;
  the expected real bottleneck remains Meta rate limits + the
  single-writer Postgres persister, not request handling.
