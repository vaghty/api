# Uranium — Complete Implementation Roadmap (V1)

**Purpose:** This document is the executable build plan for the Uranium reservation platform V1, derived from `uranium.txt` (product spec) and `technical.txt` (technical architecture). It is written to be handed directly to Claude Code. Work through the phases **strictly in order** — each phase's checklist must be fully green before starting the next. Every phase ends with a verifiable "Definition of Done."

**Scope guardrail:** Build V1 only. Do NOT build: search/directory, reviews/ratings, multi-staff, recurring bookings, push notifications, waitlists, analytics dashboards, subscription tiering. If a task seems to require one of these, stop — it is out of scope.

---

## 0. Global Conventions (apply to every file you write)

- **Language/runtime & toolchain:** TypeScript (strict mode), NestJS 10+ on the **Fastify** adapter. **Bun is the package manager and script runner for everything** (`bun install`, `bun add`, `bun run`, `bunx`) — commit `bun.lockb`, never a `package-lock.json`. **Runtime recommendation:** run the compiled app on Node ≥ 20 LTS in dev and production (`bun run start:dev` still works — Nest's scripts invoke node/ts under the hood). Do NOT execute the server or the test suite with the Bun runtime (`bun src/main.ts`, `bun test`): BullMQ/ioredis and parts of the Nest/Fastify + Jest ecosystem are validated against Node, and a queue-heavy payments system is the wrong place to absorb runtime-compat risk. Bun-as-PM gives you the install/script speed with zero compatibility cost.
- **Style:** ESLint + Prettier, no `any` unless justified with a comment, no non-null assertions in business logic.
- **SOLID enforcement, concretely:**
  - Controllers contain **zero** business logic — they validate (via DTO), delegate to a service, and shape the response.
  - Services depend on **interfaces** (`PaymentProvider`, `SmsProvider`), never on concrete SDKs. Concrete adapters (`ZarinpalProvider`, `KavenegarProvider`) are bound via Nest custom providers (`{ provide: PAYMENT_PROVIDER, useClass: ZarinpalProvider }`).
  - One reason to change per class: slot math lives only in `AvailabilityService`, state transitions only in `ReservationStateMachine`, money math only in `PricingService`.
  - Repositories/TypeORM access wrapped behind module services; no query builders in controllers.
- **Time:** ALL timestamps stored in UTC (`timestamptz`). Conversion to provider-local time (Asia/Tehran) happens only at the presentation edge (API response DTOs where needed, SMS templates). Use `luxon` for tz math — never hand-rolled offsets.
- **Money:** integer smallest-unit only (no floats). Add a `CurrencyUnit` config value (`IRR` vs `TMN`) and a dedicated conversion helper with unit tests — the Zarinpal Rial/Toman mismatch is a known silent 10x bug; it must be impossible to pass an unconverted amount to the gateway.
- **IDs:** UUID v4 primary keys everywhere (`uuid_generate_v4()` / `gen_random_uuid()`).
- **Error envelope:** every error response is `{ error: { code: string, message: string } }` via one global exception filter. Codes are stable machine-readable strings (`SLOT_UNAVAILABLE`, `HOLD_EXPIRED`, `CANCEL_WINDOW_CLOSED`, `OTP_INVALID`, `OTP_RATE_LIMITED`, `PAYMENT_VERIFY_FAILED`, `FORBIDDEN_NOT_OWNER`, ...).
- **API versioning:** URI versioning enabled from commit one — every route lives under `/v1/...`.
- **Validation:** global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`. Every request body/query has a DTO class with `class-validator` decorators. No untyped `@Body()`.
- **Persian/RTL:** all SMS templates authored in Persian from day one; API returns locale-neutral data (frontend handles RTL). Store template keys, not raw strings, in the `notifications` table.
- **Commits:** one phase = one or more conventional commits (`feat(auth): ...`, `test(reservations): ...`). Run lint + unit tests before every commit.

### Environment variables (define in Phase 1, validate with Joi at boot — app must crash on missing/invalid config)

```
NODE_ENV, PORT
DATABASE_URL
REDIS_URL
JWT_ACCESS_SECRET, JWT_ACCESS_TTL (e.g. 900s)
JWT_REFRESH_SECRET, JWT_REFRESH_TTL (e.g. 30d)
OTP_TTL_SECONDS (e.g. 120), OTP_LENGTH (e.g. 5), OTP_MAX_ATTEMPTS (e.g. 5)
SMS_PROVIDER (kavenegar|mock), KAVENEGAR_API_KEY, KAVENEGAR_SENDER
PAYMENT_PROVIDER (zarinpal|mock), ZARINPAL_MERCHANT_ID, ZARINPAL_SANDBOX (bool), ZARINPAL_CALLBACK_BASE_URL
CURRENCY_UNIT (IRR|TMN)
HOLD_TTL_SECONDS (600)
CANCEL_WINDOW_MINUTES (180)
MIN_LEAD_TIME_MINUTES (60)
MAX_BOOKING_HORIZON_DAYS (60)
BUFFER_MINUTES_DEFAULT (0 for V1 core; keep configurable)
OUTCOME_WINDOW_HOURS (48)
PAYOUT_CRON (e.g. "0 3 1,15 * *")
THROTTLE_OTP_PER_PHONE_PER_HOUR (5), THROTTLE_OTP_PER_IP_PER_HOUR (20)
```

---

## Phase 0 — Repository Scaffolding & Tooling

### Commands

```bash
# 0.1 Scaffold
bun add -g @nestjs/cli
nest new uranium-api --strict     # if prompted for a package manager and bun isn't listed, pick npm,
cd uranium-api                    # then: rm -rf node_modules package-lock.json && bun install

# 0.2 Swap to Fastify + core deps
bun add @nestjs/platform-fastify fastify @fastify/helmet @fastify/cors @fastify/multipart
bun add @nestjs/config joi
bun add @nestjs/typeorm typeorm pg
bun add @nestjs/jwt @nestjs/passport passport passport-jwt
bun add @nestjs/swagger
bun add @nestjs/throttler
bun add @nestjs/bullmq bullmq ioredis
bun add class-validator class-transformer
bun add luxon uuid
bun add -d @types/luxon @types/passport-jwt @types/node

# 0.3 Tooling
bun add -d eslint prettier eslint-config-prettier husky lint-staged
bunx husky init   # pre-commit: lint-staged (eslint --fix + prettier)

# 0.4 Test deps (Jest, executed via package scripts — see runtime note in §0 Global Conventions)
bun add -d jest ts-jest @types/jest supertest @types/supertest @testcontainers/postgresql testcontainers
```

### Files to create

```
uranium-api/
├── src/
│   ├── main.ts
│   ├── app.module.ts
│   ├── config/
│   │   ├── configuration.ts        # typed config factory
│   │   └── validation.schema.ts    # Joi schema, crash on invalid
│   ├── common/
│   │   ├── decorators/  (empty for now)
│   │   ├── filters/
│   │   ├── guards/
│   │   ├── interceptors/
│   │   └── interfaces/
│   ├── database/
│   │   ├── migrations/
│   │   └── data-source.ts
│   └── modules/          (empty subfolders created per phase)
├── test/
├── docker-compose.yml
├── Dockerfile
├── .env.example
└── .gitlab-ci.yml        (Phase 16)
```

`main.ts` requirements:

- Bootstrap with `FastifyAdapter`.
- Register `@fastify/helmet`, `@fastify/cors` (origin from config), `@fastify/multipart` (limits: 5 MB, images only).
- `app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })`.
- Global `ValidationPipe` (settings above), global exception filter, global logging interceptor.
- Swagger at `/docs` (disabled when `NODE_ENV=production` unless behind admin auth).

`docker-compose.yml`: services `postgres:16` (with healthcheck), `redis:7` (healthcheck), `api` (depends_on healthy). Volumes for pg data. `.env`-driven.

### ✅ Phase 0 Definition of Done

- [ ] `docker compose up` brings up postgres + redis healthy
- [ ] `bun run start:dev` boots on Fastify, `/v1/health` placeholder returns 200 (temporary inline controller)
- [ ] `GET /docs` shows Swagger UI
- [ ] Boot fails loudly with a missing env var (test by removing one)
- [ ] Lint + prettier pass; husky pre-commit hook fires

---

## Phase 1 — Database Layer: Entities & Migrations

**Rule:** `synchronize: false` always. Every schema change is a hand-written TypeORM migration. The exclusion constraint is raw SQL inside a migration — this is _why_ TypeORM was chosen over Prisma; do not attempt to model it in entity decorators.

### 1.1 Entities (`src/modules/*/entities/*.entity.ts`)

| Entity                      | Columns (all tables: `id uuid PK`, `created_at`, `updated_at`)                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Client`                    | `phone varchar UNIQUE NOT NULL`, `name varchar NULL`                                                                                                                                                                                                                                                                                                                                                                                              |
| `Provider`                  | `phone UNIQUE NOT NULL`, `username varchar UNIQUE NOT NULL` (slug, lowercase, `^[a-z0-9_]{3,30}$`), `category enum(barber, tattoo, makeup)`, `bio text`, `address text`, `status enum(pending, approved, suspended) DEFAULT pending`, `subscription_status enum(trial, active, lapsed) DEFAULT trial`                                                                                                                                             |
| `ProviderPhoto`             | `provider_id FK`, `url`, `sort_order int`                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Service`                   | `provider_id FK`, `name`, `duration_min int CHECK > 0 AND <= 480`, `price bigint CHECK >= 0`, `active bool DEFAULT true`                                                                                                                                                                                                                                                                                                                          |
| `WorkingHours`              | `provider_id FK`, `day_of_week smallint CHECK 0-6`, `start_time time NULL`, `end_time time NULL`, `is_closed bool`; UNIQUE `(provider_id, day_of_week)`                                                                                                                                                                                                                                                                                           |
| `AvailabilityException`     | `provider_id FK`, `date date`, `start_time time NULL`, `end_time time NULL`, `type enum(day_off, custom_block)`                                                                                                                                                                                                                                                                                                                                   |
| `Reservation`               | `provider_id FK`, `client_id FK`, `start_time timestamptz`, `end_time timestamptz`, `total_price bigint`, `total_duration_min int`, `status enum(held, confirmed, completed, no_show_client, no_show_provider, cancelled_client, cancelled_provider)`, `hold_expires_at timestamptz NULL`, `outcome_recorded_at timestamptz NULL`, `dispute_status enum(none, open, resolved_client, resolved_provider) DEFAULT none`, `dispute_reason text NULL` |
| `ReservationService` (join) | `reservation_id FK`, `service_id FK`, `price_at_booking bigint`, `duration_at_booking int` — **snapshot** price/duration so later service edits never mutate history                                                                                                                                                                                                                                                                              |
| `Payment`                   | `reservation_id FK UNIQUE`, `amount bigint`, `gateway varchar`, `gateway_authority varchar` (pre-pay token), `gateway_ref varchar NULL UNIQUE` (post-verify ref), `status enum(initiated, pending, succeeded, failed)`, `verified_at timestamptz NULL`                                                                                                                                                                                            |
| `Payout`                    | `provider_id FK`, `period_start date`, `period_end date`, `total_amount bigint`, `reservation_count int`, `status enum(pending, paid)`, `paid_at NULL`; UNIQUE `(provider_id, period_start, period_end)`                                                                                                                                                                                                                                          |
| `PayoutItem` (join)         | `payout_id FK`, `reservation_id FK UNIQUE` — a reservation can be paid out exactly once                                                                                                                                                                                                                                                                                                                                                           |
| `Notification`              | `recipient_type enum(client, provider)`, `recipient_id uuid`, `channel enum(sms)`, `template varchar`, `payload jsonb`, `status enum(queued, sent, failed)`, `sent_at NULL`                                                                                                                                                                                                                                                                       |
| `RefreshToken`              | `subject_type enum(client, provider, admin)`, `subject_id uuid`, `token_hash varchar UNIQUE`, `expires_at`, `revoked_at NULL`                                                                                                                                                                                                                                                                                                                     |
| `AdminUser`                 | `phone UNIQUE` (admin also authenticates via OTP; seed one admin phone via migration/seed script)                                                                                                                                                                                                                                                                                                                                                 |

### 1.2 Migrations (in order)

1. `InitExtensions` — `CREATE EXTENSION IF NOT EXISTS btree_gist; CREATE EXTENSION IF NOT EXISTS "pgcrypto";`
2. `InitSchema` — all tables + enums above, FKs with `ON DELETE RESTRICT` (never cascade-delete financial history).
3. `ReservationExclusionConstraint` — raw SQL, verbatim:

```sql
ALTER TABLE reservations
  ADD CONSTRAINT no_overlapping_reservations
  EXCLUDE USING gist (
    provider_id WITH =,
    tstzrange(start_time, end_time) WITH &&
  )
  WHERE (status IN ('confirmed', 'held'));
```

4. `Indexes` — `reservations(provider_id, start_time)`, `reservations(client_id)`, `reservations(status)`, `payments(gateway_ref)`, `notifications(status)`, `services(provider_id) WHERE active`.
5. `SeedAdmin` — insert the admin phone from env (idempotent upsert).

### 1.3 Immediate constraint verification (do not defer to Phase 15)

Write `test/db/exclusion-constraint.spec.ts` now: insert one `held` row, attempt an overlapping `held` and an overlapping `confirmed` row → both must throw Postgres error `23P01`; an overlapping `cancelled_client` row must succeed; an adjacent (touching, non-overlapping) row must succeed (`tstzrange` default `[)` bounds — verify half-open behavior explicitly).

### ✅ Phase 1 Definition of Done

- [ ] `bun run migration:run` from empty DB succeeds; `migration:revert` cleanly reverts each step
- [ ] Exclusion-constraint spec passes (overlap rejected with 23P01, adjacency allowed, cancelled ignored)
- [ ] All entities load; `data-source.ts` works for both app runtime and CLI
- [ ] No `synchronize: true` anywhere

---

## Phase 2 — Common Infrastructure (guards, filters, interfaces)

### 2.1 Build

- `AllExceptionsFilter` — maps: `EntityNotFoundError → 404`, class-validator → 400 with `VALIDATION_ERROR`, Postgres `23P01` (exclusion violation) → **409 `SLOT_UNAVAILABLE`** (this mapping is critical — the constraint firing under a race is an expected, graceful outcome, not a 500), unknown → 500 with generic message (log full detail, never leak internals).
- `JwtAuthGuard` (passport-jwt strategy; JWT payload: `{ sub, role: 'client'|'provider'|'admin', phone }`).
- `RolesGuard` + `@Roles('provider')` decorator.
- `OwnershipGuard` — generic, parameterized via reflector metadata `@CheckOwnership({ entity: Reservation, ownerFields: ['client_id','provider_id'] })`: loads the resource by `:id`, compares owner field(s) against `req.user`; attaches the loaded entity to the request so services don't re-fetch. Returns 403 `FORBIDDEN_NOT_OWNER` / 404 if absent.
- `@CurrentUser()` param decorator.
- `common/interfaces/payment-provider.interface.ts`:

```ts
export interface PaymentProvider {
  createSession(input: {
    amount: number;
    reservationId: string;
    callbackUrl: string;
    description: string;
  }): Promise<{ authority: string; redirectUrl: string }>;
  verify(input: {
    authority: string;
    amount: number;
  }): Promise<{ ok: boolean; refId?: string; transient?: boolean }>; // transient=true → retryable
}
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');
```

- `common/interfaces/sms-provider.interface.ts`:

```ts
export interface SmsProvider {
  sendOtp(phone: string, code: string): Promise<void>;
  sendTemplate(
    phone: string,
    template: string,
    params: Record<string, string>,
  ): Promise<void>;
}
export const SMS_PROVIDER = Symbol('SMS_PROVIDER');
```

- `MockSmsProvider` and `MockPaymentProvider` implementations (log-only / in-memory) selected when `SMS_PROVIDER=mock` / `PAYMENT_PROVIDER=mock` — these make the whole app runnable and E2E-testable without external accounts. **Build the mocks now, the real adapters in Phases 10–11.**
- `LoggingInterceptor` — request id, method, path, status, duration; redact phone numbers to last-4 in logs.

### ✅ Phase 2 Definition of Done

- [ ] Forced errors of each class return the standard envelope with correct status codes (unit-test the filter)
- [ ] 23P01 → 409 `SLOT_UNAVAILABLE` mapping unit-tested
- [ ] Guards unit-tested with mocked execution contexts (wrong role → 403, wrong owner → 403, missing token → 401)
- [ ] App boots with mock providers bound; no real API keys required for local dev

---

## Phase 3 — Auth Module (OTP + JWT)

### 3.1 Endpoints

| Method | Path                   | Notes                                                                                                                      |
| ------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/v1/auth/otp/request` | `{ phone, role: 'client'\|'provider' }` — throttled per phone AND per IP                                                   |
| POST   | `/v1/auth/otp/verify`  | `{ phone, role, code }` → creates Client/Provider on first verify → `{ accessToken, refreshToken, profileComplete: bool }` |
| POST   | `/v1/auth/refresh`     | `{ refreshToken }` → rotates: old token revoked, new pair issued                                                           |
| POST   | `/v1/auth/logout`      | revokes the presented refresh token                                                                                        |

### 3.2 Implementation rules

- **Phone normalization:** single utility normalizing Iranian numbers to E.164 (`+98912...`); accepts `0912...`, `98912...`, `+98912...`. Unit-test all forms. Everything downstream uses the normalized form.
- **OTP storage:** Redis only — `otp:{role}:{phone}` → `{ codeHash, attempts }`, TTL = `OTP_TTL_SECONDS`. Store a **hash** of the code (sha256 + secret pepper), never plaintext. Constant-time compare. Increment `attempts` on failure; delete the key after `OTP_MAX_ATTEMPTS` or success.
- **OTP dispatch goes through the `sms-notifications` queue** (Phase 8 wires the processor; until then the mock provider is called inline behind a small `NotificationsService.sendOtp()` facade so the call-site never changes).
- **Rate limiting:** `@nestjs/throttler` with a custom tracker: key by normalized phone for `/otp/request` (5/hour) and by IP (20/hour). Return 429 `OTP_RATE_LIMITED`.
- **Anti-enumeration:** `/otp/request` returns the same 200 shape regardless of whether the phone exists.
- **JWT:** access TTL 15 min; refresh TTL 30 days, stored **hashed** in `refresh_tokens`, rotated on every refresh (reuse of a revoked token → revoke the whole family, 401).
- **Admin auth:** same OTP flow with `role: 'admin'` allowed only if the phone exists in `admin_users`.
- Provider created on first verify with `status = 'pending'` — pending providers can access all `/providers/me/*` routes (to complete their profile) but are invisible on `/public/*` until approved.

### ✅ Phase 3 Definition of Done

- [ ] Full OTP happy path works end-to-end with the mock SMS provider (code visible in logs)
- [ ] Wrong code ×N locks the OTP; expired OTP rejected; replay of a used code rejected
- [ ] Refresh rotation works; reuse of a rotated token kills the family
- [ ] Throttling verified with a supertest loop (6th request in an hour → 429)
- [ ] Phone normalization unit tests pass for all input formats

---

## Phase 4 — Providers Module (self-service)

### 4.1 Endpoints — all `@Roles('provider')`, `/v1/providers/me/...`

Exactly as the technical spec's table: profile GET/PATCH, photos POST/DELETE, services CRUD (DELETE = `active=false`, never a row delete — history references it), working-hours GET/PUT (bulk replace, exactly 7 entries validated `day_of_week` 0–6 unique, `start < end` unless `is_closed`), exceptions GET/POST/DELETE, `GET /reservations?from&to&status`, `GET /payouts`.

### 4.2 Rules

- **Username:** set once during profile completion; validated `^[a-z0-9_]{3,30}$`, uniqueness check, reserved-word blocklist (`admin`, `api`, `www`, `support`, `uranium`, ...).
- **Photos (V1-simple):** store on local disk volume `/data/uploads/{providerId}/{uuid}.{ext}` behind a static route; validate magic bytes (jpeg/png/webp), 5 MB cap, max 12 photos per provider. Abstract behind a `StoragePort` interface so S3-compatible storage can swap in later without touching the controller.
- **Working-hours PUT is transactional:** delete + insert the 7 rows in one transaction; reject if any _future confirmed reservation_ would fall outside the new hours? **No — allow it** (real-world providers change hours; existing bookings stand), but return a `warnings: []` array listing affected reservations so the UI can surface them.
- **Exceptions:** `day_off` (whole date) or `custom_block` (date + start/end). Same warning behavior for conflicts with existing confirmed bookings. Cannot create exceptions in the past.
- Server-side validation of service price/duration bounds (security checklist item): duration 5–480 min, price ≥ 0, both integers.

### ✅ Phase 4 Definition of Done

- [ ] All routes guarded (provider role + ownership on `:id` routes) — verified by tests hitting them with a client JWT (403) and another provider's JWT (403/404)
- [ ] Working-hours bulk PUT atomic (kill mid-transaction in test → no partial state)
- [ ] Photo upload rejects a renamed `.exe`, oversize file, 13th photo
- [ ] Service "delete" preserves the row and all reservation history

---

## Phase 5 — Availability Module (the slot math — highest-risk logic)

Own module, **pure and framework-free at its core**: `AvailabilityCalculator` is a plain class with no Nest/TypeORM imports — inputs are plain data (template, exceptions, reservations, buffer, lead time, horizon), output is plain data. `AvailabilityService` wraps it with repository fetches. This is deliberate: the calculator gets exhaustive unit tests with zero infrastructure.

### 5.1 Core function

```
computeDay(input: {
  date: ISODate,                    // interpreted in provider tz (Asia/Tehran)
  template: WorkingHours[7],
  exceptions: Exception[],          // for that date
  reservations: {start,end}[],      // held + confirmed overlapping that date, UTC
  bufferMin: number,
  now: UTCDateTime,                 // injected — never call Date.now() inside
  minLeadMin: number,
  horizonDays: number,
}) → { open: {start,end} | null, busy: {start,end}[], free: {start,end}[] }
```

Algorithm: start from the template interval for that weekday → apply exceptions (day_off ⇒ closed; custom_block ⇒ subtract range) → subtract each reservation expanded by `bufferMin` at its end → subtract everything earlier than `now + minLeadMin` → if `date > today + horizonDays`, everything is closed. Merge overlapping busy segments. All interval math in UTC; the template/exception times are provider-local and converted at the boundary.

### 5.2 `findNextAvailable(providerId, durationMin, from)` — scan day by day (cap at horizon) for the first free segment ≥ duration; returns `{ startTime } | null`.

### 5.3 `validateSlot(providerId, startTime, durationMin)` — used by reservation creation: recomputes the day and confirms `[start, start+duration)` ⊆ a free segment. This is the _application-level_ check; the exclusion constraint remains the last line of defense.

### 5.4 Unit-test matrix (write ALL of these)

- [ ] Plain day, no bookings → one free block = working hours
- [ ] `is_closed` day → no slots
- [ ] `day_off` exception overrides an open template day
- [ ] `custom_block` splits a day into two free segments
- [ ] Reservation + buffer subtracts correctly; back-to-back bookings blocked by buffer, allowed with buffer=0
- [ ] Multi-service duration spanning two would-be slots → rejected
- [ ] Lead time hides the next N minutes; horizon closes far-future dates
- [ ] Slot exactly equal to remaining free segment (boundary `[)`) → allowed
- [ ] Slot ending exactly at closing time → allowed; one minute past → rejected
- [ ] DST-irrelevant but tz-critical: a 20:00 Tehran booking stored/compared correctly in UTC (Iran is UTC+3:30 — half-hour offset is itself a good test)
- [ ] Reservation spanning midnight boundary of the queried day appears in busy

### ✅ Phase 5 Definition of Done

- [ ] Calculator has 100% branch coverage, zero framework imports
- [ ] `validateSlot`, `computeDay`, `findNextAvailable` exposed via `AvailabilityService`

---

## Phase 6 — Public Module (no auth)

| Method | Path                                                                                                                                                |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/public/providers/:username` — 404 unless `status='approved'`; returns bio, category, photos, address, **active** services; never the raw phone |
| GET    | `/v1/public/providers/:username/availability?date=YYYY-MM-DD` — `{ open, busy[] }` from Phase 5; validate date format and horizon                   |
| GET    | `/v1/public/providers/:username/next-available?durationMin=`                                                                                        |

Rules: cache profile responses 60 s (in-memory or Redis) — availability responses are **never cached**. Add `@fastify/etag`-style caching headers on the profile only. Throttle lightly (public scraping surface).

### ✅ Phase 6 Definition of Done

- [ ] Pending/suspended providers 404 on all three routes
- [ ] Availability output matches Phase 5 calculator for seeded fixtures
- [ ] Phone number absent from every public payload (asserted in a test)

---

## Phase 7 — Clients Module

`GET/PATCH /v1/clients/me` (name only), `GET /v1/clients/me/reservations?status&page` — reservation list includes provider display name/username and, **only for `confirmed` and later states**, the provider phone. Trivial phase; keep it to one controller + service.

### ✅ Phase 7 Definition of Done

- [ ] Contact-exchange rule tested: `held` reservation payload contains no provider phone; `confirmed` does

---

## Phase 8 — Queue Module (BullMQ)

Register queues: `hold-expiry`, `sms-notifications`, `reminders`, `payment-verification`, `payouts`. One `QueueModule` exporting typed producer services (`HoldExpiryQueue.schedule(reservationId, delayMs)`, etc.) — other modules depend on these, never on raw BullMQ.

### Job contracts & idempotency rules (every processor MUST check current DB state first)

| Queue                  | Payload                                                   | Processor behavior                                                                                                                                                               | Options                                                                                                         |
| ---------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `hold-expiry`          | `{ reservationId }`                                       | Load reservation `FOR UPDATE`; if still `held` → set `cancelled_client`, release Redis slot key. If `confirmed`/anything else → no-op.                                           | delay = `HOLD_TTL_SECONDS`, jobId = `hold:{reservationId}` (dedupe)                                             |
| `sms-notifications`    | `{ recipientType, recipientId, phone, template, params }` | Insert/lookup `Notification` row by a deterministic jobId; call `SmsProvider.sendTemplate`; mark sent/failed                                                                     | attempts 5, exponential backoff 30s, jobId supplied by producer for dedupe                                      |
| `reminders`            | `{ reservationId, kind: 't24'\|'t2' }`                    | If reservation still `confirmed` → enqueue SMS to client; else no-op                                                                                                             | delay computed from `start_time`; **jobId = `rem:{reservationId}:{kind}`** so cancellation can `remove()` by id |
| `payment-verification` | `{ paymentId }`                                           | Re-run server-to-server verify; on success run the same confirmation routine as the callback (idempotent); on transient failure rethrow (backoff); on hard failure mark `failed` | attempts 6, backoff exp 60s                                                                                     |
| `payouts`              | `{ periodStart, periodEnd }`                              | See Phase 12                                                                                                                                                                     | repeatable cron `PAYOUT_CRON` (generates _pending_ payouts for admin review — never moves money)                |

Cross-cutting: dead-letter handling — on final failure, log + increment a metric counter; processors wrapped in transactions where they mutate reservations. Add a `QueueHealthIndicator` to `/health` (Redis ping + queue counts).

### ✅ Phase 8 Definition of Done

- [ ] Hold-expiry job flips a stale `held` row and no-ops a `confirmed` one (both integration-tested with short TTLs)
- [ ] Reminder jobs removable by deterministic id
- [ ] SMS job retries on thrown error (verified with a mock that fails twice then succeeds)

---

## Phase 9 — Reservations Module (the core)

### 9.1 State machine — implement as an explicit `ReservationStateMachine` class; every transition goes through it, no ad-hoc `status =` assignments anywhere else

```
held ──► confirmed ──► completed
                  └──► no_show_client
                  └──► no_show_provider
held      ──► cancelled_client        (early release, hold expiry)
confirmed ──► cancelled_client        (client cancel/reschedule, window-checked)
confirmed ──► cancelled_provider      (provider cancel, anytime)
```

Illegal transitions throw a domain error → 409 `INVALID_STATE_TRANSITION`.

### 9.2 `POST /v1/reservations` — hold creation (write this sequence exactly)

Input `{ providerUsername, serviceIds[], startTime }`, client JWT required.

1. Load approved provider by username (404 otherwise).
2. Load the requested services; all must belong to that provider and be `active` (422 otherwise). Sum `duration_min` → `totalDurationMin`; sum `price` → `totalPrice`. Snapshot values.
3. `AvailabilityService.validateSlot(providerId, startTime, totalDurationMin)` → 409 `SLOT_UNAVAILABLE` if not free.
4. **Redis ephemeral lock:** `SET hold:{providerId}:{startTimeIso} <reservationId> NX EX HOLD_TTL_SECONDS` → if not acquired, 409 `SLOT_UNAVAILABLE`.
5. Insert the `held` row (with `hold_expires_at = now + TTL`) inside a transaction. **If the exclusion constraint fires (23P01), release the Redis key and return 409** — this is the race-condition backstop working as designed.
6. Schedule `hold-expiry` job (jobId `hold:{id}`).
7. Return `{ id, status: 'held', expiresAt, totalPrice, totalDurationMin }`.

On failure at any step after 4, release the Redis key in a `finally`.

### 9.3 Remaining endpoints

- `GET /:id` — OwnershipGuard (client or provider of the row). Response includes counterpart phone **only when status ∈ {confirmed, completed, no_show\_*}**.
- `POST /:id/confirm` — owner client; reservation must be `held` and not expired (409 `HOLD_EXPIRED` otherwise). Creates `Payment(status=initiated)` + gateway session via `PaymentProvider.createSession` → returns `{ redirectUrl }`. Idempotent: a second call while `initiated` returns the same session.
- `DELETE /:id` — owner client, only while `held`: transition to `cancelled_client`, remove hold-expiry job, release Redis key.
- `POST /:id/cancel` — owner client **or** provider.
  - Client: allowed only if `now < start_time − CANCEL_WINDOW_MINUTES` → 409 `CANCEL_WINDOW_CLOSED` inside the window (V1 decision: blocked, no forfeit — matches spec Open Decision #2 default; keep the window config-driven). On success: `cancelled_client`, remove both reminder jobs, enqueue cancellation SMS to provider. **Refund handling is out of V1 scope** — record the fact; admin handles money manually.
  - Provider: anytime → `cancelled_provider`, remove reminders, SMS to client ("rebook free" message). Log provider cancellation count (simple counter/metric for admin visibility).
- `POST /:id/reschedule` — owner client, `{ newStartTime }`, only from `confirmed`, same window rule. Atomically (one DB transaction): validate the new slot, insert new `held` row linked to the **existing payment amount** (must match total — same services), cancel the old reservation, move reminders. Simplest correct V1: implement as cancel-old + create-hold-new that skips payment (mark the new reservation `confirmed` directly reusing the payment, since money already moved and amount is identical). Reject reschedule if the new service total ≠ paid amount.
- `PATCH /:id/outcome` — owner provider, `{ outcome: 'completed' | 'no_show_client' }`; allowed only after `end_time`, only from `confirmed`, only within `OUTCOME_WINDOW_HOURS`. Sets `outcome_recorded_at`.
- **Outcome default job:** a delayed job (schedule at confirmation for `end_time + OUTCOME_WINDOW_HOURS`) that flips still-`confirmed`, past reservations to `completed` (spec §6: default to completed).
- `POST /:id/dispute` — owner client, `{ reason }`, only when status `no_show_client` and `dispute_status='none'` → `dispute_status='open'`. No automation; it just flags for admin.
- Client self-report of provider no-show: `POST /:id/report-provider-no-show` (owner client, after `end_time`, from `confirmed`) → `no_show_provider`, client rebooks free (V1: admin handles compensation manually; record it).

### ✅ Phase 9 Definition of Done

- [ ] State machine unit tests: every legal transition passes, every illegal one throws
- [ ] **Concurrency integration test (non-negotiable):** 20 parallel `POST /reservations` for the same slot against real Postgres → exactly 1 success, 19 × 409, zero 500s, one row in DB
- [ ] Hold expiry E2E: create hold with 2 s TTL → wait → status `cancelled_client`, slot bookable again
- [ ] Cancel-window boundary tests (1 min outside window OK, 1 min inside → 409)
- [ ] Contact-exchange gating tested per status
- [ ] Reschedule preserves payment, rejects price-mismatch, moves reminders

---

## Phase 10 — Payments Module (Zarinpal behind the interface)

### 10.1 `ZarinpalProvider implements PaymentProvider`

- Use Zarinpal's REST API (request + verify endpoints), sandbox mode via `ZARINPAL_SANDBOX`.
- **Currency unit handling:** one function `toGatewayAmount(internalAmount)` governed by `CURRENCY_UNIT`; unit tests assert both IRR and TMN paths and that no call site bypasses it. This is the mandated 10x-bug test from the spec.
- `verify()` maps gateway responses: success → `{ ok, refId }`; network/5xx/timeouts → `{ ok:false, transient:true }`; explicit decline / already-verified-mismatch → `{ ok:false, transient:false }`. Zarinpal's "already verified" code for the same authority must be treated as **success** (idempotent re-verify).

### 10.2 Callback flow — `GET|POST /v1/payments/callback/zarinpal`

1. Parse `Authority` + `Status` params. Look up `Payment` by `gateway_authority` (unknown → 404, log).
2. If payment already `succeeded` → **idempotent no-op**, redirect to frontend success URL.
3. If `Status !== 'OK'` → mark `failed`, redirect to frontend failure URL (hold keeps ticking; client may retry confirm while held).
4. Otherwise call `verify(authority, amount)` server-to-server:
   - **success →** in ONE transaction: payment `succeeded` + `gateway_ref` + `verified_at`; reservation `held → confirmed` (state machine); remove hold-expiry job; release Redis slot key. Then: enqueue confirmation SMS to both parties **including the counterpart phone numbers**; schedule `rem:{id}:t24` and `rem:{id}:t2` jobs; schedule the outcome-default job.
   - **transient failure →** enqueue `payment-verification` retry job, respond "pending" page redirect.
   - **hard failure →** payment `failed`.
5. Idempotency across everything keyed on `gateway_ref` uniqueness + status checks — the gateway calling twice must not double-confirm or double-SMS (dedupe SMS via deterministic jobIds `sms:confirm:{reservationId}:{party}`).
6. **Edge case — verify succeeds after the hold expired:** if the reservation is `cancelled_client` (expiry won the race), the money is captured but the slot may be gone. V1 policy: attempt re-confirm — try transitioning `cancelled_client(expired) → confirmed` guarded by the exclusion constraint; if 23P01 (someone else took the slot), keep payment `succeeded`, flag reservation `dispute_status='open'` for admin manual refund, SMS client an apology template. Test this path explicitly.

`GET /v1/payments/:id` — owner (via reservation) or admin.

Throttle the callback route; validate params strictly.

### ✅ Phase 10 Definition of Done

- [ ] Full happy path with `MockPaymentProvider` E2E: confirm → callback → reservation confirmed, SMS ×2 queued, reminders scheduled
- [ ] Duplicate callback → single confirmation, single SMS set (idempotency test)
- [ ] Transient-verify path retries via queue and eventually confirms
- [ ] Expired-hold-but-paid edge case behaves per policy above
- [ ] Currency conversion unit tests (IRR/TMN) pass; grep confirms every gateway call goes through `toGatewayAmount`
- [ ] Manual: real Zarinpal sandbox round-trip succeeds (document steps in `docs/zarinpal-sandbox.md`)

---

## Phase 11 — Notifications Module (Kavenegar behind the interface)

- `KavenegarProvider implements SmsProvider` — OTP via Kavenegar's verify/lookup API (template-based), transactional messages via templated send. All HTTP calls with timeouts (5 s) — a slow SMS API must never block anything because everything already flows through the queue.
- **Template registry** (single source of truth, Persian text): `otp`, `booking_confirmed_client` (includes provider name, time in Tehran tz, provider phone), `booking_confirmed_provider` (client phone, time, services), `reminder_24h`, `reminder_2h`, `cancelled_by_client`, `cancelled_by_provider` (rebook-free wording), `no_show_recorded`, `payout_processed`, `payment_issue_apology`. Params are typed per template (a TS map from template key → params shape) so a missing param is a compile error.
- Every send creates/updates a `Notification` row (queued → sent/failed) — this is the audit trail.
- Phone numbers rendered to Kavenegar in the local `09...` format it expects (convert from E.164 at the adapter edge only).

### ✅ Phase 11 Definition of Done

- [ ] Every template renders with fixture params (snapshot tests, Persian text, Tehran-local times)
- [ ] Failed provider call → notification row `failed` after retries exhausted
- [ ] Manual: one real SMS of each critical template delivered to a real Iranian number (checklist in `docs/sms-manual-qa.md`)

---

## Phase 12 — Payouts Module

- **Aggregation (cron `payouts` job):** for each provider, `SELECT ... WHERE status IN ('completed','no_show_client') AND end_time within period AND reservation_id NOT IN (SELECT reservation_id FROM payout_items)` → create `Payout(status=pending)` + `PayoutItem` rows in one transaction. `no_show_client` is included because the provider keeps 100% on client no-shows (core product guarantee). `no_show_provider` and cancellations are excluded. Reservations with `dispute_status='open'` are **excluded and held for the next run** after resolution.
- The unique constraint on `payout_items.reservation_id` makes double-payout structurally impossible — same philosophy as the exclusion constraint.
- `GET /v1/admin/payouts?period=` — preview (pending payouts with line items).
- `POST /v1/admin/payouts/run` — marks a pending payout batch `paid` + `paid_at` after the admin has executed the real bank transfers manually (V1: money moves outside the system; the endpoint records it). Enqueues `payout_processed` SMS per provider. Idempotent (already-paid → no-op).
- `GET /v1/providers/me/payouts` — own history with line items.

### ✅ Phase 12 Definition of Done

- [ ] Aggregation test: mixed statuses in a period → only completed + no_show_client summed; disputed excluded
- [ ] Running aggregation twice for the same period creates nothing new (idempotent)
- [ ] A reservation can never appear in two payouts (constraint violation test)

---

## Phase 13 — Admin Module

Endpoints per the technical spec, all `@Roles('admin')`:

| Method | Path                                                                | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/providers?status=pending`                                | paginated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| PATCH  | `/v1/admin/providers/:id/approve`                                   | pending→approved, SMS provider "you're live"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| PATCH  | `/v1/admin/providers/:id/suspend`                                   | approved→suspended; public page 404s; **existing confirmed bookings stand** (admin resolves manually); provider blocked from receiving new holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET    | `/v1/admin/disputes`                                                | reservations with `dispute_status='open'`, with full context (both parties, payment, timeline)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| PATCH  | `/v1/admin/disputes/:reservationId/resolve`                         | `{ resolution: 'client' \| 'provider', note }` → if client wins, reservation flips `no_show_client → completed`... **No:** if client wins the money should NOT go to provider as a no-show. Correct mapping: `resolution:'client'` ⇒ status → `completed` is wrong too. Implement precisely: `resolution:'provider'` ⇒ dispute `resolved_provider`, status stays `no_show_client` (provider keeps money, enters payout). `resolution:'client'` ⇒ dispute `resolved_client`, status stays `no_show_client` but reservation is **excluded from payouts permanently** (add `payout_eligible=false` column in a migration this phase) and flagged for manual refund. Document this rule in code comments and test both branches. |
| GET    | `/v1/admin/payouts?period=` / POST `/v1/admin/payouts/run`          | Phase 12                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| GET    | `/v1/admin/metrics`                                                 | day-one KPIs: bookings created, completion rate, no-show rate both directions, payment success rate, provider cancellation counts — plain SQL aggregates, date-range params                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| GET    | `/v1/admin/reservations?filters` / `GET /v1/admin/payments?filters` | read-only oversight lists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### ✅ Phase 13 Definition of Done

- [ ] Approval flips public visibility (E2E: 404 → approve → 200)
- [ ] Suspension blocks new holds but leaves history intact
- [ ] Both dispute-resolution branches tested, including payout eligibility effect
- [ ] Metrics endpoint returns correct numbers against a seeded fixture set

---

## Phase 14 — Cross-Cutting Hardening Pass

- [ ] `/v1/health` — Terminus-style checks: Postgres ping, Redis ping, queue liveness; readiness vs liveness split for orchestration
- [ ] Swagger complete: every DTO documented, auth schemes declared, error envelope documented once and referenced
- [ ] Throttler audit: OTP routes, payment callback, public routes — configured and tested
- [ ] Security sweep against spec §12 checklist, item by item, recorded in `docs/security-review.md`:
  - server-side verify only (grep: no confirmation path reads redirect params as truth)
  - OTP rate limits per phone + IP
  - ownership guard on every non-public route (write a meta-test that walks the route table and asserts a guard is present)
  - price/duration server-side bounds
  - phone exposure only post-payment (grep + tests)
  - helmet, CORS allowlist, HTTPS assumption documented, JWT TTLs short
- [ ] Log redaction verified (no full phone numbers, no OTP codes in logs)
- [ ] Graceful shutdown: Nest `enableShutdownHooks`, BullMQ workers close cleanly, in-flight jobs finish

---

## Phase 15 — Test Suite Completion & Load Testing

Structure already accumulated per phase; this phase closes gaps and adds the heavy tests.

- **Unit (Jest):** availability calculator, pricing/duration summation, state machine, cancel-window math, currency conversion, phone normalization, template rendering. Target: 100% branch coverage on `availability`, `state-machine`, `pricing`.
- **Integration (Supertest + Testcontainers Postgres/Redis, per-test truncation or transaction rollback):**
  - the 20-parallel-bookings race (Phase 9)
  - duplicate payment callback idempotency (Phase 10)
  - hold expiry lifecycle
  - OTP flows incl. throttling
  - approval flow gating public visibility
  - payout aggregation idempotency
- **Backend E2E (Supertest, mock providers):** the full journey in one spec — provider OTP signup → profile + services + hours → admin approve → client views public profile + availability → hold → OTP → confirm → mock-gateway callback → both notified → reminder jobs exist → outcome recorded → payout aggregated → admin runs payout. Then the negative journeys: cancel inside window, reschedule, both no-show directions, dispute + both resolutions.
- **Load/concurrency (autocannon or k6, against docker-compose):** N=50 simultaneous bookings on one slot → exactly one 201; sustained availability-endpoint load stays < 200 ms p95 locally. Script committed to `scripts/load/`.
- **Manual QA checklist committed to `docs/manual-qa.md`:** real Zarinpal sandbox, real Kavenegar SMS, mobile browsers, RTL rendering (frontend concern but listed for completeness).

### ✅ Phase 15 Definition of Done

- [ ] `bun run test` (unit) + `bun run test:int` + `bun run test:e2e` all green (package scripts invoke Jest under Node), deterministic (no sleeps except queue-timing tests with tight fake timers/short TTLs)
- [ ] Race test green 10 runs in a row
- [ ] Coverage thresholds enforced in jest config (fail CI below them)

---

## Phase 16 — CI/CD & Deployment Readiness

- **`.gitlab-ci.yml` stages:** `lint` → `unit` → `integration+e2e` (services: postgres, redis) → `build` → `deploy` (manual gate). Base image `oven/bun` for install/lint/test stages; `bun install --frozen-lockfile` everywhere (fail the pipeline on a lockfile drift). Cache `~/.bun/install/cache` keyed on `bun.lockb`.
- **Dockerfile (multi-stage):** stage 1 `oven/bun` → `bun install --frozen-lockfile` + `bun run build` (tsc via Nest); stage 2 `node:20-slim` → copy `dist/` + production deps (`bun install --frozen-lockfile --production` in a bun stage, copy `node_modules` across), non-root user, `NODE_ENV=production`, entrypoint `node dist/main.js`. Bun builds it, Node runs it — matching the runtime policy in §0.
- Migrations run as a release step (`bun run migration:run`) before the new container serves traffic; never auto-sync.
- `.env.example` complete and documented; secrets via CI variables only.
- Production compose/host notes: Fastify behind a TLS-terminating reverse proxy (Caddy/Nginx), uploads volume persisted and backed up, Postgres daily dump job, Redis persistence (AOF) enabled because BullMQ delayed jobs (reminders, hold expiry) must survive a restart.
- Runbook `docs/runbook.md`: how to re-run a stuck payout, replay a failed payment verification, resolve a dispute, restore from backup.

### ✅ Phase 16 Definition of Done

- [ ] Fresh clone → `docker compose up` + `bun install` + `bun run migration:run` + seed → demo-able system with mock providers, zero external accounts needed
- [ ] CI pipeline green end to end on a merge request
- [ ] Switching `PAYMENT_PROVIDER=zarinpal` + `SMS_PROVIDER=kavenegar` with real sandbox keys requires zero code changes

---

## Final Delivery Order & Demo Milestones

| Milestone                | Phases | Demo-able as                                               |
| ------------------------ | ------ | ---------------------------------------------------------- |
| M1 — Skeleton            | 0–2    | Boots, docs, health, error envelope                        |
| M2 — Identity            | 3      | OTP login for all three roles                              |
| M3 — Provider side       | 4–5    | Provider builds a complete bookable profile                |
| M4 — Public booking view | 6–7    | Live availability page data                                |
| M5 — Core booking loop   | 8–10   | **Full paid booking end-to-end (mock gateway) — the demo** |
| M6 — Money & trust       | 11–13  | SMS, no-shows, disputes, payouts, admin                    |
| M7 — Ship-ready          | 14–16  | Hardened, tested, CI, deployable                           |

**M5 is the "demo very soon" target** — everything after it is required for launch but not for the first working demo. Prioritize accordingly, but do not skip the per-phase Definitions of Done to get there: the exclusion-constraint test (Phase 1) and the concurrency race test (Phase 9) are the two tests that protect the product's core promise and are explicitly non-negotiable.

## Deliberately Out of Scope (restated — do not build)

Search/discovery, reviews, multi-staff, recurring bookings, native push, waitlist, provider analytics dashboards, subscription billing enforcement, automated refunds, split payments. Each has an obvious home in this module structure later; V1 ships without them.
