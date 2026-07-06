# Uranium — Technical Architecture & API Reference (v1)

Companion to `uranium-product-spec-v1.md`. That doc covers the product; this one covers how to build it — stack, structure, every endpoint, and how they wire together through the queue.

**Contents:** [Feature Recap](#1-feature-recap) · [Tech Stack](#2-tech-stack--why) · [Project Structure](#3-project-structure) · [Data Model](#4-data-model-reference) · [API Endpoints](#5-api-endpoints) · [Queuing Strategy](#6-queuing-strategy) · [End-to-End Flow](#7-end-to-end-flow-mapped-to-the-implementation) · [Cross-Cutting Concerns](#8-cross-cutting-concerns) · [Deliberately Not an Endpoint Yet](#9-deliberately-not-an-endpoint-yet)

---

## 1. Feature Recap

V1, in short: providers get an OTP-verified profile with services, working hours, and one-off exceptions, gated by admin approval. Clients verify by phone, pick services, hold a slot, pay through one Iranian gateway, and get the provider's number back (and vice versa). Cancellation/reschedule rules, a no-show outcome on both sides, and a batched payout to the provider round it out. Full detail and the V1.1/V2 split are in the product spec — everything below is scoped to V1 only.

---

## 2. Tech Stack — Why

| Layer                         | Choice                                                                     | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework                     | NestJS                                                                     | Already your specialty — modular, DI-driven, decorator-based, plays well with everything below                                                                                                                                                                                                                                                                                                                                                                                                                    |
| HTTP adapter                  | Fastify (`@nestjs/platform-fastify`)                                       | Schema-based serialization and a leaner request lifecycle give Fastify meaningfully higher throughput than the default Express adapter. Nest's own abstractions (guards, pipes, interceptors, decorators) are adapter-agnostic, so the switch costs you almost nothing — the exception is Express-specific middleware, which needs Fastify-native equivalents: `@fastify/cors` instead of `cors`, `@fastify/helmet` instead of `helmet`, `@fastify/multipart` instead of `multer` for the portfolio-photo uploads |
| Database                      | PostgreSQL                                                                 | Full reasoning below — the short version is that the core hard problem (never double-book a time range) has a native database-level solution in Postgres and no equivalent in Mongo                                                                                                                                                                                                                                                                                                                               |
| ORM                           | TypeORM                                                                    | See below — closer call than the database itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Cache / locks / queue backing | Redis                                                                      | Ephemeral slot holds (`SETNX` + TTL) and BullMQ's backing store                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Queue                         | BullMQ                                                                     | Decouples slow/unreliable external calls (SMS, payment verification) from the request-response cycle; gives you delayed jobs (hold expiry, reminders) and repeatable jobs (payout runs) for free                                                                                                                                                                                                                                                                                                                  |
| Auth                          | JWT (short-lived access + refresh), issued after OTP verification          | No passwords anywhere in v1 — nothing to hash, reset, or leak                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Validation                    | `class-validator` + `class-transformer` via a global `ValidationPipe`      | Standard Nest approach, works identically under Fastify                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| API docs                      | `@nestjs/swagger`                                                          | Generates an OpenAPI spec directly from your decorators — importable into Postman/Insomnia as you build                                                                                                                                                                                                                                                                                                                                                                                                           |
| Payment                       | Zarinpal (reference implementation)                                        | Ships an official Node/TypeScript SDK, which drops straight into a NestJS service. Built behind a `PaymentProvider` interface so IDPay/Zibal can swap in without touching the reservation logic                                                                                                                                                                                                                                                                                                                   |
| SMS/OTP                       | Kavenegar (reference implementation)                                       | Mainstream Iranian OTP/SMS provider; also built behind an `SmsProvider` interface for the same swap-ability                                                                                                                                                                                                                                                                                                                                                                                                       |
| Testing                       | Jest (unit) + Supertest against a real Postgres instance (integration/E2E) | See §Testing note below — this is backend E2E, distinct from browser-level E2E                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Containers                    | Docker Compose for local dev (`postgres`, `redis`, `api`)                  | You already have this workflow down from other projects                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### Why PostgreSQL, not MongoDB

1. **The core hard problem has a native solution in Postgres and none in Mongo.** A `tstzrange` column plus an `EXCLUDE USING gist` constraint means the database itself physically cannot store two overlapping confirmed reservations for the same provider — no matter how many concurrent requests hit it or what bugs exist in application code. MongoDB has no equivalent primitive; "no overlap" would have to be enforced entirely in application logic, which is exactly the kind of guarantee that fails under real concurrency. This one feature is most of the argument by itself for a reservation system specifically.
2. **Every core entity has a fixed shape and dense relationships.** A reservation always has exactly one provider, one client, one or more services, one payment, one status. There's no need for the schema flexibility Mongo is good at, and the natural representation is tabular: clients have reservations, providers have services and working hours, reservations have payments. Modeling this in Mongo means either embedding (duplicating provider/service data into every reservation document, and now a price change doesn't touch historical reservations correctly) or manually simulating joins with `$lookup`.
3. **Money needs transactions, not eventual consistency.** Confirming a reservation, marking it paid, and locking the slot need to happen atomically — all of it or none of it. Postgres transactions handle this as the default case. Mongo's multi-document transactions exist but are the exception case bolted onto a document model, not the native behavior.
4. **Payout aggregation is join- and `GROUP BY`-heavy** ("sum every completed reservation for provider X in period Y"). SQL is the native tool for this; Mongo's aggregation pipeline exists to reinvent the same thing.
5. **What Mongo is actually good at doesn't apply here.** Schema-less/rapidly-changing document shapes, very high write throughput on unstructured data, horizontal sharding for internet-scale datasets — none of this is a v1 (or probably v2) problem for a few hundred providers and their bookings. This isn't a knock on Mongo — it's solving different problems than the one at the center of this app.

### ORM: TypeORM over Prisma

Prisma's day-to-day developer experience (generated client, autocomplete, migration diffing) is generally nicer. But <cite index="40-1">Prisma's schema language doesn't yet natively represent PostgreSQL exclusion constraints — there's an open, unresolved feature request for it</cite>, and <cite index="42-1">introspecting a database that has one currently produces an incorrect result</cite>. In practice: the constraint has to be hand-written into a migration and Prisma won't understand it if you ever re-introspect. TypeORM's migrations are just functions that execute arbitrary SQL, so the exclusion constraint is an ordinary migration, not a workaround living outside the tool's model of your schema. Since that constraint is the single most load-bearing piece of this database, it tips the choice toward TypeORM for this project specifically — not a general claim that TypeORM is better than Prisma everywhere.

---

## 3. Project Structure

```
uranium-api/
├── src/
│   ├── main.ts                    # Fastify adapter bootstrap, global pipes/filters
│   ├── app.module.ts
│   ├── config/                    # typed, validated env config (@nestjs/config + Joi/zod)
│   ├── common/
│   │   ├── decorators/            # @CurrentUser(), @Roles(), etc.
│   │   ├── filters/                # global exception filter → consistent error shape
│   │   ├── guards/                 # JwtAuthGuard, RolesGuard, OwnershipGuard
│   │   ├── interceptors/
│   │   └── interfaces/             # PaymentProvider, SmsProvider (swappable adapters)
│   ├── database/
│   │   ├── migrations/             # includes the exclusion-constraint migration
│   │   └── data-source.ts
│   ├── modules/
│   │   ├── auth/                   # OTP request/verify, JWT issuance/refresh
│   │   ├── clients/                # client profile, own reservation history
│   │   ├── providers/              # profile, services, working hours, exceptions
│   │   ├── availability/           # slot-calculation logic (template − exceptions − reservations − buffer)
│   │   ├── reservations/           # hold → confirm → cancel/reschedule → outcome → dispute
│   │   ├── payments/                # gateway integration + webhook/callback
│   │   ├── payouts/                 # aggregation + admin-triggered batch runs
│   │   ├── notifications/           # SMS dispatch + templates, queue producer
│   │   ├── admin/                   # approval, disputes, metrics
│   │   └── queue/                   # BullMQ module: queue registration + processors
│   └── main-app.module.ts
├── test/                            # Supertest specs — real Postgres, per-test transaction rollback
├── docker-compose.yml               # postgres, redis, api
├── Dockerfile
└── package.json
```

Each `modules/*` folder follows the standard Nest shape (`*.module.ts`, `*.controller.ts`, `*.service.ts`, `dto/`, `entities/`). `availability` is deliberately its own module rather than living inside `providers` — the slot-math is the trickiest logic in the app and benefits from being isolated and unit-tested on its own, independent of the HTTP layer.

The frontend SPA is a separate app (its own repo, or a `apps/web` alongside `apps/api` if you want a monorepo) — it only ever talks to this API over HTTP, so there's no structural coupling either way.

---

## 4. Data Model Reference

Entities are as defined in the product spec (Client, Provider, Service, WorkingHours, Exception, Reservation, Payment, Payout, Notification). The reservation state machine, spelled out:

```
held ──► confirmed ──► completed
                   └──► no_show_client
                   └──► no_show_provider
held/confirmed ──► cancelled_client    (client cancel/reschedule, or hold expiry)
confirmed ──► cancelled_provider       (provider cancel, anytime)
```

`held` and `confirmed` are both real rows in the `reservations` table — not just a Redis-side concept — because the exclusion constraint from the previous doc needs both statuses in its `WHERE` clause to protect the checkout window as well as the committed booking:

```sql
-- prerequisite: CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE reservations
  ADD CONSTRAINT no_overlapping_reservations
  EXCLUDE USING gist (
    provider_id WITH =,
    tstzrange(start_time, end_time) WITH &&
  )
  WHERE (status IN ('confirmed', 'held'));
```

---

## 5. API Endpoints

All authenticated routes take `Authorization: Bearer <jwt>`. "Owner" means the guard checks the JWT subject against the resource's `client_id`/`provider_id`, not just that _a_ valid token was presented.

### Auth (`/auth`)

| Method | Path                | Description                                                                                       | Auth                  |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------- | --------------------- |
| POST   | `/auth/otp/request` | Send an OTP to a phone number for a given role (client/provider)                                  | Public (rate-limited) |
| POST   | `/auth/otp/verify`  | Verify code, issue access + refresh JWT; creates the Client/Provider record on first verification | Public (rate-limited) |
| POST   | `/auth/refresh`     | Exchange a refresh token for a new access token                                                   | Refresh token         |
| POST   | `/auth/logout`      | Invalidate the refresh token                                                                      | Owner                 |

### Providers — self-service (`/providers/me`)

| Method | Path                                           | Description                                                   | Auth             |
| ------ | ---------------------------------------------- | ------------------------------------------------------------- | ---------------- |
| GET    | `/providers/me`                                | Own profile                                                   | Provider         |
| PATCH  | `/providers/me`                                | Update bio, category, address, phone                          | Provider         |
| POST   | `/providers/me/photos`                         | Upload a portfolio photo (multipart via `@fastify/multipart`) | Provider         |
| DELETE | `/providers/me/photos/:photoId`                | Remove a photo                                                | Provider (owner) |
| GET    | `/providers/me/services`                       | List own services                                             | Provider         |
| POST   | `/providers/me/services`                       | Create a service (name, duration, price)                      | Provider         |
| PATCH  | `/providers/me/services/:id`                   | Update a service                                              | Provider (owner) |
| DELETE | `/providers/me/services/:id`                   | Deactivate a service                                          | Provider (owner) |
| GET    | `/providers/me/working-hours`                  | Get the weekly template                                       | Provider         |
| PUT    | `/providers/me/working-hours`                  | Replace the weekly template (bulk upsert, one entry per day)  | Provider         |
| GET    | `/providers/me/exceptions`                     | List upcoming one-off overrides                               | Provider         |
| POST   | `/providers/me/exceptions`                     | Add a day-off/custom block                                    | Provider         |
| DELETE | `/providers/me/exceptions/:id`                 | Remove an override                                            | Provider (owner) |
| GET    | `/providers/me/reservations?from=&to=&status=` | Own calendar/reservation list                                 | Provider         |
| GET    | `/providers/me/payouts`                        | Own payout history                                            | Provider         |

### Public profile (`/public`) — powers `uranium.com/:username`, no auth

| Method | Path                                                        | Description                                                                                                                                       |
| ------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/public/providers/:username`                               | Profile: bio, category, photos, services, address                                                                                                 |
| GET    | `/public/providers/:username/availability?date=YYYY-MM-DD`  | Hour-by-hour view for that date — returns working hours plus an array of busy segments, computed as template − exceptions − reservations − buffer |
| GET    | `/public/providers/:username/next-available?durationMin=50` | First slot with ≥ `durationMin` free, for the "jump to next free slot" button                                                                     |

### Clients (`/clients/me`)

| Method | Path                       | Description             | Auth   |
| ------ | -------------------------- | ----------------------- | ------ |
| GET    | `/clients/me`              | Own profile             | Client |
| PATCH  | `/clients/me`              | Update name (optional)  | Client |
| GET    | `/clients/me/reservations` | Own reservation history | Client |

### Reservations (`/reservations`)

| Method | Path                           | Description                                                                                                                                                                                                                                                                        | Auth                       |
| ------ | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| POST   | `/reservations`                | Create a hold: `{ providerUsername, serviceIds[], startTime }` → validates availability, acquires the Redis lock, inserts the `held` row (protected by the exclusion constraint), schedules the hold-expiry job. Returns `{ id, status, expiresAt, totalPrice, totalDurationMin }` | Client                     |
| GET    | `/reservations/:id`            | Detail                                                                                                                                                                                                                                                                             | Owner (client or provider) |
| POST   | `/reservations/:id/confirm`    | Client confirms intent to pay → initiates a payment session, returns the gateway redirect URL                                                                                                                                                                                      | Client (owner)             |
| DELETE | `/reservations/:id`            | Release a still-held (unpaid) reservation early                                                                                                                                                                                                                                    | Client (owner)             |
| POST   | `/reservations/:id/cancel`     | Cancel. Rule depends on caller: client is window-restricted (2–3h), provider can cancel anytime                                                                                                                                                                                    | Owner (client or provider) |
| POST   | `/reservations/:id/reschedule` | `{ newStartTime }` — validates the same window, cancels, and creates a new hold in one call                                                                                                                                                                                        | Client (owner)             |
| PATCH  | `/reservations/:id/outcome`    | `{ outcome: 'completed' \| 'no_show_client' }`, recorded after the appointment ends                                                                                                                                                                                                | Provider (owner)           |
| POST   | `/reservations/:id/dispute`    | Dispute a `no_show_client` mark: `{ reason }`                                                                                                                                                                                                                                      | Client (owner)             |

### Payments (`/payments`)

| Method | Path                          | Description                                                                                                                                                                                                                                           | Auth                             |
| ------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| POST   | `/payments/callback/:gateway` | Gateway's redirect/callback target (e.g. `/payments/callback/zarinpal`). Publicly reachable but never trusted directly — triggers a server-to-server verify call before confirming anything, and is idempotent on the gateway's transaction reference | Public (signature/param-checked) |
| GET    | `/payments/:id`               | Payment status lookup                                                                                                                                                                                                                                 | Owner or admin                   |

### Admin (`/admin`)

| Method | Path                                     | Description                                                                                           | Auth  |
| ------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----- |
| GET    | `/admin/providers?status=pending`        | Providers awaiting approval                                                                           | Admin |
| PATCH  | `/admin/providers/:id/approve`           | Approve a provider, makes their profile public                                                        | Admin |
| PATCH  | `/admin/providers/:id/suspend`           | Suspend a provider                                                                                    | Admin |
| GET    | `/admin/disputes`                        | Flagged no-show disputes                                                                              | Admin |
| PATCH  | `/admin/disputes/:reservationId/resolve` | Rule on a dispute                                                                                     | Admin |
| GET    | `/admin/payouts?period=`                 | Preview a payout run before executing it                                                              | Admin |
| POST   | `/admin/payouts/run`                     | Execute a payout batch for a period                                                                   | Admin |
| GET    | `/admin/metrics`                         | Day-one KPIs: bookings created, completion rate, no-show rate (both directions), payment success rate | Admin |

### Utility

| Method | Path      | Description                                       | Auth   |
| ------ | --------- | ------------------------------------------------- | ------ |
| GET    | `/health` | Liveness/readiness check for Docker/orchestration | Public |

---

## 6. Queuing Strategy

Everything below runs through BullMQ on Redis.

| Queue                  | Job                                                                                | Trigger                                                                             | Why it's a queue and not inline                                                                                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hold-expiry`          | Expire an unpaid hold                                                              | Scheduled (delayed, +10 min) at `POST /reservations`                                | Decouples cleanup from the request that created the hold; fires reliably even if the client disappears mid-checkout                                                                                                                      |
| `sms-notifications`    | Send a templated SMS (OTP, confirmation, cancellation, payout notice)              | Enqueued by whichever service action needs to notify someone                        | The SMS provider is an external HTTP call that can be slow or transiently fail — the triggering request (e.g. payment confirmation) should return fast regardless, with retry/backoff handled by the queue rather than blocking the user |
| `reminders`            | Send a reminder SMS                                                                | Two delayed jobs scheduled at confirmation time: T-24h and T-2h before `start_time` | If the reservation is cancelled before either fires, the scheduled job is removed by ID rather than left to fire on a dead booking                                                                                                       |
| `payment-verification` | Retry a server-to-server verify call                                               | On a transient failure from the gateway's verify endpoint                           | Payment confirmation shouldn't hard-fail a reservation on one flaky network call — a few retries with backoff first                                                                                                                      |
| `payouts`              | Aggregate completed reservations per provider for the period, create `Payout` rows | Repeatable/cron job on the agreed cadence                                           | Batch aggregation work that has no business running inline on any user request                                                                                                                                                           |

All queue consumers are idempotent against the underlying record's current state (e.g., the hold-expiry job checks the reservation is still `held` before touching it — if it was already confirmed in the meantime, it's a no-op).

---

## 7. End-to-End Flow, Mapped to the Implementation

1. Client loads the profile: `GET /public/providers/:username` + `GET /public/providers/:username/availability`.
2. Client picks services and a slot → `POST /reservations`. Redis lock acquired, `held` row inserted (constraint-protected), `hold-expiry` job scheduled for +10 min.
3. If not yet verified: `POST /auth/otp/request` → `POST /auth/otp/verify` → client JWT issued.
4. `POST /reservations/:id/confirm` → payment session created with the gateway → redirect URL returned.
5. Client pays on the gateway's page → gateway redirects to `POST /payments/callback/zarinpal` with a transaction reference.
6. Callback handler calls the gateway's **verify** endpoint server-to-server (never trusts the redirect params alone). On success: reservation → `confirmed`, payment → `succeeded`, `hold-expiry` job cancelled, `sms-notifications` enqueued for both parties (confirmation + the other party's phone number), two `reminders` jobs scheduled.
7. `reminders` fire at T-24h and T-2h → SMS out via `sms-notifications`.
8. After `end_time` passes, provider calls `PATCH /reservations/:id/outcome`.
9. On the payout cadence, the `payouts` cron job aggregates completed reservations per provider → admin reviews via `GET /admin/payouts` → executes via `POST /admin/payouts/run`.

---

## 8. Cross-Cutting Concerns

- **Versioning**: URI-based (`/v1/...`), using Nest's built-in `VersioningType.URI` — cheap to add now, painful to retrofit once clients depend on unversioned paths.
- **Validation**: global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`.
- **Error shape**: one global exception filter, one consistent error envelope (`{ error: { code, message } }`) rather than letting different modules format errors differently.
- **Rate limiting**: `@nestjs/throttler` on `/auth/otp/*` specifically (this is the endpoint an attacker would use to run up your SMS bill or harass a phone number) and on the payment callback.
- **Ownership guards**: a single reusable `OwnershipGuard` checking `req.user.id` against the resource's `client_id`/`provider_id`, rather than repeating that check in every controller method.

---

## 9. Deliberately Not an Endpoint Yet

Keeping the API surface as small as the product scope, on purpose:

- No search/discovery/directory endpoints (link-first for v1, per the product spec's Open Decisions)
- No reviews/ratings endpoints
- No multi-staff/multi-calendar endpoints under one provider
- No recurring-booking endpoints
- No native-push endpoints (SMS only)

Every one of these has an obvious home in this same module structure whenever they're actually needed — the point of leaving them out now is fewer surfaces to build, secure, and test for a v1 that's meant to ship.
