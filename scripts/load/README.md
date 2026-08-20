# Load & concurrency scripts

Four standalone scripts (docs/roadmap.md §H) that exercise the real, running app over a real network stack — not testcontainers, not an in-process Nest app. Each seeds whatever fixtures it needs directly against Postgres (bypassing the OTP flow — see `db.ts`/`jwt.ts`) and drives the live HTTP API.

## Setup

```bash
docker compose up -d           # postgres + redis
docker compose --profile full up -d --build   # + the api itself, OR:
yarn build && yarn migration:run && yarn start   # run the api directly
```

Confirm the API answers before running any script:

```bash
curl http://localhost:3000/api/v1/health
```

## Running

From `backend/`, each script is a standalone `ts-node` entry point:

```bash
yarn load:hold-race         # scripts/load/hold-race.load.ts
yarn load:availability      # scripts/load/availability-sustained.load.ts
yarn load:otp               # scripts/load/otp-under-load.load.ts
yarn load:wallet-race       # scripts/load/wallet-debit-race.load.ts
```

`load:wallet-race` is the money one. It seeds a single client wallet with
1,000,000 Rial and fires 40 concurrent 100,000 Rial debits at it, each on its
own Postgres connection. Exactly 10 must succeed, the wallet must land on
exactly 0, and the global posting sum must stay 0. Anything else — a negative
balance, an eleventh success, an unbalanced ledger — is a money-correctness
incident, not a performance result. It talks to Postgres directly rather than
over HTTP, because the guarantee under test lives in the SQL (a compare-and-set
UPDATE), not in the API layer.

Environment overrides (all optional, sensible defaults for a local compose stack):

| Variable | Default | Purpose |
| --- | --- | --- |
| `LOAD_BASE_URL` | `http://localhost:3000` | Where the running API is reachable |
| `DATABASE_URL` | `postgresql://vaghty:vaghty@localhost:5432/vaghty` | Direct fixture seeding |
| `JWT_ACCESS_SECRET` | *(required for `hold-race`)* | Must match the running API's own secret — mints client tokens directly, skipping OTP |
| `LOAD_DURATION_SECONDS` | `30` | `availability-sustained` run length |
| `LOAD_CONNECTIONS` | `10` | `availability-sustained` concurrent connections |
| `THROTTLE_OTP_PER_PHONE_PER_HOUR` / `THROTTLE_OTP_PER_IP_PER_HOUR` | `5` / `20` | Must match the running API's own config, so `otp-under-load` asserts against the real active caps |

## What each script proves

- **`hold-race.load.ts`** — 50 concurrent `POST /reservations` at one slot over real sockets. Exactly one `201`, the rest graceful `409`s, zero `5xx`.
- **`availability-sustained.load.ts`** — sustained `autocannon` run against the unauthenticated availability endpoint. Target: p95 < 200ms locally.
- **`otp-under-load.load.ts`** — hammers the OTP endpoint past both configured caps (per-phone, per-IP) and asserts the *actual* count of codes created in the DB never exceeds them, regardless of request concurrency.

## A note on `availability-sustained` and the public throttle

`THROTTLE_PUBLIC_PER_IP_PER_MINUTE` (default 60/min) is easily exceeded within
the first second or two of a sustained single-IP run. Once it engages, the
reported latency measures how fast the throttler *rejects* requests, not the
endpoint's real computation time — the script detects this (>10% non-2xx)
and reports `INCONCLUSIVE` instead of a misleading `PASS`. To get a real
number, restart the server with the cap raised for the duration of the run:

```bash
THROTTLE_PUBLIC_PER_IP_PER_MINUTE=1000000 yarn start
```

## Observed numbers

_Numbers vary by hardware — treat these as a baseline to compare future runs against, not a hard contract._

| Script | Date | Result |
| --- | --- | --- |
| `hold-race` | 2026-07-15 | 50 concurrent holds on one slot: **1** `201`, **49** `409`, **0** `5xx`. PASS. |
| `availability-sustained` | 2026-07-15 | With `THROTTLE_PUBLIC_PER_IP_PER_MINUTE` raised (see note above): 30s @ 10 connections, ~132 req/s, p50=67ms, p90=102ms, p97.5=163ms, p99=192ms, 0 non-2xx, 0 errors. PASS (p97.5 < 200ms target). At the *default* throttle cap, the run is `INCONCLUSIVE` by design (~99.8% of responses are 429s from ~900 req/s of offered load — the throttle working as intended, not an endpoint performance number). |
| `otp-under-load` | 2026-07-15 | Same-phone: 15 concurrent requests against a 5/hour cap → exactly **5** created, 10 throttled. Distinct-phone: per-IP cap held (successes ≤ cap). PASS. This run also caught and confirmed the fix for a real concurrency bug in `OtpService.issue()` (see `docs/security-review.md` / git history) — an earlier version of this same script, before the fix, produced 15 rows against a 5/hour cap. |
