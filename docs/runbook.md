# Production Runbook — Phase 18

This is the operational counterpart to `docs/security-review.md` (what was
hardened) and `docs/manual-qa.md` (what was manually verified): how to release
this service, keep its data safe, and recover from the incidents that are
foreseeable given the architecture. Every command below is a real command
against this codebase — none of it is generic advice copy-pasted from
elsewhere. Cross-references: `docs/roadmap.md` §I (Phase 18 spec this runbook
implements), `docs/tech.md` §5 (endpoint reference), `backend/.gitlab-ci.yml`
(the pipeline that produces the image this runbook deploys).

## 1. Architecture at a glance

A single Fastify process (`dist/main.js`) serving `/api/v1/*`, behind a
TLS-terminating reverse proxy (Caddy or Nginx — `trustProxy: true` is already
set in `main.ts`, so the app trusts `X-Forwarded-*` headers from that proxy
and nothing else should sit between them). Two stateful dependencies:
PostgreSQL (system of record) and Redis (BullMQ queues + ephemeral slot-hold
locks). BullMQ workers run in-process inside the same Fastify process — there
is no separate worker deployment in v1.

## 2. Release procedure

Migrations are a release step, never something the app does on boot
(`synchronize` is `false` unconditionally in `src/database/data-source.ts` —
this must never change). Order matters:

1. CI (`backend/.gitlab-ci.yml`, `build` stage) produces and pushes an image
   tagged with the commit SHA, verified to actually contain
   `dist/i18n/{en,fa}` before it's pushed.
2. **Before the new container takes any traffic**, run migrations against the
   production database from a machine/job with `DATABASE_URL` pointed at
   production:
   ```
   yarn build && yarn migration:run
   ```
   (`migration:run` targets the compiled `dist/database/data-source.js`, so
   `yarn build` must precede it if running outside the CI image, which
   already has `dist/` baked in.)
3. Roll the new container. Wait for `GET /api/v1/health/ready` to return
   `200` (it checks Postgres via `SELECT 1`, Redis via the BullMQ connection,
   and that all six queues — `hold-expiry`, `sms-notifications`, `reminders`,
   `payment-verification`, `payouts`, `outcome-default` — report
   `up`/not-paused) before routing real traffic to it.
4. Drain and stop the previous container. `enableShutdownHooks()` is already
   on, so an in-flight request/job finishes before the process exits on
   `SIGTERM` — don't `SIGKILL` unless the drain period is clearly hung.

`backend/.gitlab-ci.yml`'s `deploy` job is a manual-gate placeholder: it
promotes the image that passed every earlier stage to a `:stable` tag and
prints this exact sequence. It intentionally does not SSH or `kubectl apply`
anywhere — no production host is chosen yet. Extend that job's script with
real steps 2–4 above once a target exists.

## 3. Backups & persistence

| What | Policy | Why |
| --- | --- | --- |
| `uploads/` (portfolio photos, local-disk `StoragePort` adapter) | Mount on a persisted volume; back it up on the same cadence as the database. | The only copy of provider photos — losing it loses real user content, not just derived data. |
| Postgres | Nightly `pg_dump`, e.g. `pg_dump "$DATABASE_URL" -Fc -f "vaghty-$(date +%F).dump"`; retain at least 14 daily + 3 monthly. | System of record for every entity — clients, providers, reservations, payments, payouts. |
| Redis | AOF persistence is on (`docker-compose.yml`: `redis` service now runs `redis-server --appendonly yes`; a bare-metal/managed Redis must set `appendonly yes` the same way). | BullMQ's delayed jobs — hold-expiry (+10 min), reminders (T-24h/T-2h), outcome-default, payment-verification retries — exist **only** in Redis until they fire. An unpersisted Redis restart silently drops every pending job with no error anywhere; a client whose reminder never arrives has no way to know why. |

## 4. Runbook procedures

### 4.1 Re-run a payout aggregation

1. Preview first (no side effects): `GET /api/v1/admin/payouts?periodStart=<ISO date>&periodEnd=<ISO date>&status=<optional>` (admin JWT).
2. Execute: `POST /api/v1/admin/payouts/run` with body `{ "periodStart": "...", "periodEnd": "..." }`. This is the same aggregation the `payouts` queue's repeatable cron job (`PAYOUT_CRON`) runs automatically — this endpoint exists specifically for an on-demand/off-cycle re-run.
3. After the real bank transfer for a payout is done, settle it:
   `POST /api/v1/admin/payouts/:id/mark-paid` — this is what notifies the
   provider (`payout_sent` SMS).

### 4.2 Replay a failed payment verification

Normal path is automatic: a transient gateway failure schedules a retry on
the `payment-verification` queue (`PaymentVerificationProducer.scheduleRetry`)
with 6 attempts, exponential backoff starting at 60s
(`src/modules/queue/queue.module.ts`). Only intervene manually once those
attempts are exhausted and the payment is still stuck unresolved:

```
yarn ops:replay-payment-verification <paymentId>
```

(`backend/scripts/ops/replay-payment-verification.ts`, added in this phase.)
It enqueues the same job (`payverify-<paymentId>`) the automatic path would
have added — BullMQ dedupes by job id, so running this against a payment that
already has a retry queued or already resolved is a harmless no-op, and the
processor itself only acts if the payment is still in a state where a retry
makes sense.

### 4.3 Resolve a paid-but-slot-lost dispute

`PATCH /api/v1/admin/disputes/:id/resolve` with body
`{ "resolution": "upheld" | "overturned", "note"?: "..." }`. The money
semantics (`docs/roadmap.md` Phase 15 — read this twice before resolving a
real one): the reservation's `no_show_client` status never changes — the
dispute records who was *right*, not a new attendance fact.

- `upheld` (provider was right): the reservation becomes payable again at the
  next payout aggregation.
- `overturned` (client was right): the reservation is permanently excluded
  from payouts; refund the client manually (no automated refund path exists
  in v1 — out of scope, `docs/roadmap.md` §J); the provider's no-show rate in
  `GET /api/v1/admin/metrics` reflects the hit.

### 4.4 Rotate `OTP_PEPPER` / JWT secrets

- **`OTP_PEPPER`**: mixed into the sha256 hash of every OTP code and refresh
  token. Rotating it only invalidates OTP codes/refresh tokens issued before
  the rotation — low blast radius, since OTP codes are already short-TTL
  (`OTP_TTL_SECONDS`). Safe to rotate proactively.
- **`JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`**: rotating either invalidates
  *every* currently-issued access and refresh token immediately — every
  logged-in client, provider, and admin is forced back through OTP the next
  time they call an authenticated endpoint. There is no live-reload; this
  requires an env change + redeploy. Do this during a low-traffic window and
  have a comms plan ready (in-app message or SMS heads-up) if the rotation
  isn't in response to an active incident that makes that impossible.

### 4.5 Restore from backup

1. Provision (or wipe) the target Postgres instance and restore:
   `pg_restore -d "$DATABASE_URL" --clean --if-exists vaghty-<date>.dump`.
2. Run `yarn migration:run` — it must report no pending migrations if the
   dump is from a schema version at or after the last deploy; if it tries to
   apply anything, stop and reconcile the dump's age against migration
   history before continuing.
3. Restore `uploads/` from its own backup onto the persisted volume.
4. Confirm Redis's AOF file is present and loaded (`redis-cli INFO
   persistence` → `aof_enabled:1`, `aof_last_bgrewrite_status:ok`).
5. Boot the app and confirm `GET /api/v1/health/ready` is fully green, the
   restored data reads back correctly (spot-check a known
   provider/reservation/payment/payout), and the public profile page for a
   known provider still resolves.
6. Any reservation whose `hold-expiry`/`reminder`/`outcome-default` job fell
   inside the outage window may have had its scheduled BullMQ job lost even
   though the reservation row itself restored correctly — spot-check
   recently-`held` or recently-`confirmed` reservations against expected
   queue state and re-schedule by hand if a job is missing (there is no
   automated reconciliation for this in v1).

This mirrors `docs/manual-qa.md` §5's outline; that document tracks whether
this drill has actually been *exercised* end to end, this document is the
*procedure* to follow when running it.

## 5. Fresh-machine bootstrap

From a clean checkout, mock providers only, zero external accounts needed:

```
docker compose up -d
yarn install
yarn build
yarn migration:run
yarn seed:admin
yarn start:dev
```

`GET /api/v1/health/ready` should report all dependencies up once this
completes.

## 6. Flipping to real providers (zero code changes)

Both gateway integrations are selected purely by config — confirmed directly
against `payments.module.ts` / `notifications.module.ts`, both of which bind
their DI token via a `useFactory` that branches on `config.get('payment.provider')`
/ `config.get('sms.provider')`, never a hardcoded class:

```
PAYMENT_PROVIDER=zarinpal
ZARINPAL_MERCHANT_ID=<real merchant id>
ZARINPAL_SANDBOX=true   # false once out of sandbox
ZARINPAL_CALLBACK_BASE_URL=<public https base url>

SMS_PROVIDER=kavenegar
KAVENEGAR_API_KEY=<real key>
KAVENEGAR_SENDER=            # optional — blank uses the account's default line
KAVENEGAR_OTP_TEMPLATE=      # optional — blank uses the self-provisioned "vaghtyotp"
```

Joi's `.when()` rules in `src/config/validation.schema.ts` make the
provider-specific variables above conditionally required — boot fails loudly
if you flip the provider without also supplying its credentials, rather than
silently falling back to mock. No source file needs to change either way; see
`docs/zarinpal-sandbox.md` for the sandbox round-trip checklist.

### 6.1 Kavenegar OTP template

`KAVENEGAR_API_KEY` is the only Kavenegar variable that must be set.

- **`KAVENEGAR_SENDER`** is optional: `sender` is an optional parameter of
  Kavenegar's `sms/send`, and the account's default line is used when it is
  omitted. The adapter drops the field entirely when the var is blank
  (`kavenegar.provider.ts`) rather than sending `sender=`. The OTP path never
  reads it — `verify/lookup` sends on the line bound to the template.
- **`KAVENEGAR_OTP_TEMPLATE`** is optional and defaults to `vaghtyotp`. At boot,
  `KavenegarTemplateCheck` (`notifications/adapters/`) calls
  `verify/templatelist` and **warns** if no template of that name exists, or if
  it exists but is not yet `Approved`. It runs only when `SMS_PROVIDER=kavenegar`
  **and** an API key is present, never creates anything, and never fails boot —
  any error is logged and startup continues.

#### Creating the template (manual, one-time)

Programmatic creation is not available: `verify/addtemplate` returns status
**402** (`عملیات ناموفق بود`) on our account, reproduced with plain curl outside
the codebase. Create it in the Kavenegar panel instead
(**خدمات → وریفای/لوکاپ → الگوی جدید**):

| Field | Value |
| --- | --- |
| نام الگو (name) | `vaghtyotp` — must match `KAVENEGAR_OTP_TEMPLATE` |
| متن الگو (body) | `کد ورود شما به وقتی: %token` |
| نوع (sendMethod) | SMS |

`%token` is the mandatory placeholder Kavenegar substitutes with the code passed
to `VerifyLookup`; a template without it is rejected (error 432). Keep the body
free of URLs — links are a common rejection reason for verification templates.

The backend then sends OTP through `verify/lookup` with `template` set to this
name and `token` set to the generated code (`kavenegar.provider.ts` `sendOtp`) —
the code is never sent as free text, and Kavenegar renders the body server-side.

> **New templates are not usable immediately.** Kavenegar manually reviews them
> (`PendingReview` → `Approved`/`Rejected`). Until yours is approved,
> `verify/lookup` fails with status **424** and no OTP is delivered. The boot
> log warns in both the missing and unapproved cases. Plan the review lag into
> any launch that depends on login working.

## 7. CI/CD reference

`backend/.gitlab-ci.yml` — five stages, in order: `lint` (non-mutating
eslint + `tsc --noEmit`) → `unit` (`yarn test:cov`, coverage gates already
defined in `package.json`) → `integration` (`test:db`/`test:int`/`test:e2e`
in parallel, each against its own testcontainers-provisioned Postgres+Redis)
→ `build` (Docker build, verifies `dist/i18n/{en,fa}` inside the built image,
pushes to this project's GitLab Container Registry) → `deploy` (manual gate,
default branch only, placeholder promotion — see §2 above).

Requirements to actually run this pipeline:

- A GitLab Runner with a **privileged** Docker executor — `docker:dind`
  (used by the `integration`/`build`/`deploy` stages) will not start without
  it.
- The project's Container Registry enabled (default on GitLab.com) — no
  manual secret configuration needed, `CI_REGISTRY_*` are GitLab's own
  predefined variables.

**Known gap as of this writing**: this backend's only configured git remote
is `git@github.com:Uraniumcalendar/uranium-backend.git` (GitHub) — no GitLab
remote/project exists yet. `.gitlab-ci.yml` is written and ready, but cannot
be exercised end-to-end until this repository (or a mirror of it) is pushed
to an actual GitLab project with a privileged runner attached.

**Rebrand note:** the GitHub org (`Uraniumcalendar`) and this repo's name
(`uranium-backend`) still carry the old codename — renaming a GitHub org/repo
is an account-level action outside this codebase, not something a rebrand
commit can do, and it changes the clone URL for anyone with it configured.
Track it as a manual follow-up (`docs/roadmap-v1-core.md` Phase 0) rather
than assuming it's done; the URL above is accurate to what actually exists
today, not aspirational.
