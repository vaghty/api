# Security Review — Phase 16 Cross-Cutting Hardening Pass

Sweep against `docs/vaghty.md` §12 ("Security Checklist"), performed as part of `docs/roadmap.md` §G. Each item states the requirement, how it was verified, the verdict, and — for the three genuine gaps found — the fix applied. This is a point-in-time record; re-verify claims against current source before relying on it in a future audit (see the repo's own memory-hygiene convention: a past finding is a claim about the code *at the time it was written*, not a live guarantee).

## 1. Payment verification — never trust the redirect

**Requirement:** never mark a reservation/payment "paid" from a client-side redirect — always verify server-to-server with the gateway's own verify endpoint first.

**Verification:** traced every call site of `confirmPayment`/`markSucceeded` in `src/modules/payments/payments.service.ts` and `src/modules/queue/processors/payment-verification.processor.ts`. Both callers only invoke it after `paymentProvider.verify()` returns `{ ok: true }`; `handleCallback`'s `Status !== 'OK'` branch short-circuits straight to `markFailed` without ever reaching a confirm path. `ZarinpalPaymentProvider.verify()` performs a real server-to-server POST to the gateway's `/verify.json` endpoint and only returns `ok: true` for gateway codes `100`/`101`; `MockPaymentProvider.verify()` only succeeds for authorities it itself minted.

**Verdict: PASS.** No fix needed.

## 2. OTP rate limiting — per phone and per IP

**Requirement:** rate-limit OTP requests per phone number and per IP.

**Verification:** two independent layers confirmed. Per-IP: `OtpThrottlerGuard` on `/auth/otp/request` and `/auth/otp/verify`, tier `default` (`THROTTLE_OTP_PER_IP_PER_HOUR`, 20/hr). Per-phone: DB-counted in `otp.service.ts`'s `issue()` against `THROTTLE_OTP_PER_PHONE_PER_HOUR` (5/hr) via `OtpCodeRepository.countRequestsSince`. Independent mechanisms, independent storage — neither a botnet spreading one phone across many IPs nor one IP cycling many phones bypasses both.

**Verdict: PASS.** No fix needed.

## 3. Authorization — every endpoint scoped to its owner

**Requirement:** a provider can only touch their own calendar/services; a client can only touch their own reservation.

**Verification:** walked all 8 controllers under `src/modules/**/*.controller.ts`. Every authenticated route carries `JwtAuthGuard` + `RolesGuard` (+ `OwnershipGuard`/`@CheckOwnership` on `ReservationsController`, or repository-level `findOwned(id, ownerId)` scoping on `ProvidersController`'s sub-resources). `PaymentsController`'s `GET /:id` checks ownership manually in the service against the reservation's `clientId`/`providerId` since `Payment` has no direct owner column. No route found with authentication but no ownership/role check where cross-tenant access would otherwise be possible.

**Fix applied (defense-in-depth, not a live exploit):** `RolesGuard` previously read `@Roles()` metadata via `reflector.get('roles', context.getHandler())` — handler-only. Every route in the codebase already declares `@Roles()` per-method, so this was never actually reachable-by-any-role in practice, but it meant a future route added *without* an explicit `@Roles()` would silently become reachable by any authenticated role. Changed to `getAllAndOverride<string[]>('roles', [context.getHandler(), context.getClass()])` (`src/common/guards/roles.guard.ts`) — fails closed instead of open, zero behavior change for any existing route (method-level metadata always wins first when present).

**Verdict: PASS, hardened.**

## 4. Price/duration server-side bounds

**Requirement:** validate service durations and prices server-side (no negative or absurd values slipping through).

**Verification:** `CreateServiceDto`/`UpdateServiceDto` (`src/modules/providers/dto/{create,update}-service.dto.ts`) bound `durationMin` to `5–480` and, previously, `priceRial` to `≥ 0` with no ceiling — negative values were blocked but "absurd" (fat-finger extra zeros) values were not.

**Fix applied:** added `@Max(MAX_PRICE_RIAL)` where `MAX_PRICE_RIAL = 10_000_000_000` (10 billion Rial / 1 billion Toman) — far above any realistic v1 service price, sized only to catch typos, not to model a real business ceiling. Defined once in `create-service.dto.ts` and imported into `update-service.dto.ts` to avoid duplicating the constant.

**Verdict: PASS, hardened.**

## 5. Phone exposure

**Requirement:** never expose a client's phone number to anyone except the matched provider, and only after payment.

**Verification:** `src/common/utils/reservation-contact.util.ts`'s `canExposeCounterpartyPhone()` is an exhaustive switch over all 7 `ReservationStatus` values (no `default` fallthrough that could silently admit a new status as "safe") — `true` only for `CONFIRMED`, `COMPLETED`, `NO_SHOW_CLIENT`, `NO_SHOW_PROVIDER`. Called from the response-DTO mapper layer (`reservation-detail.response.ts`, `client-reservation.response.ts`, `provider-reservation.response.ts`), not the controller — the gate exists in exactly one place, not re-implemented per call site. `public/dto/public-provider.response.ts` has no `phone` field at all. Since a reservation only reaches `CONFIRMED` via the server-verified `confirmPayment` path (§1), phone exposure is correctly gated to post-payment states only.

**Verdict: PASS.** No fix needed.

## 6. Helmet, CORS, HTTPS

**Requirement:** HTTPS everywhere; helmet + CORS locked down in production.

**Verification:** `@fastify/helmet` registered in `src/main.ts`. CORS origin is `true` (reflect all) in dev, and reads `CORS_ORIGIN` (comma-split) in production, defaulting to `false` (deny-all) if unset. HTTPS termination is a reverse-proxy responsibility (`trustProxy: true` already set on the Fastify adapter) — appropriate for this deployment model, not an application-layer gap.

**Fix applied:** `CORS_ORIGIN` was previously optional even in production — an unset value would silently deploy with CORS locked to deny-all (the app *works*, correctly refuses cross-origin requests, but no legitimate frontend can reach it either, which is an availability footgun discovered in production rather than at boot). Added a conditional Joi rule in `src/config/validation.schema.ts` requiring `CORS_ORIGIN` when `NODE_ENV=production`, matching the existing "fail loudly on bad config" convention (`OTP_PEPPER`, `ZARINPAL_MERCHANT_ID`).

**Verdict: PASS, hardened.**

## 7. JWT TTLs

**Requirement:** short-lived, properly scoped auth tokens.

**Verification:** `src/config/configuration.ts` — `accessTtl` defaults to `15m`, `refreshTtl` to `30d`, exactly matching the roadmap target. Refresh tokens are opaque random bytes (`generateRefreshToken()`), stored only as a peppered hash, with reuse-detection that revokes the entire token family on a replayed/revoked token (`auth.service.ts`).

**Verdict: PASS.** No fix needed.

## 8. Log redaction

**Requirement:** phones logged as `+98…last4`; OTP codes and refresh tokens never logged.

**Verification:** grepped every `Logger.log/debug/warn/error` call site in `src/` (24 call sites across the codebase). Findings:
- `LoggingInterceptor` and `main.ts`'s access-log hook log only `method`, `url`, `status`, `duration` — never headers or bodies. No route puts a phone/OTP/token in a URL or query string (the app's only query params are `Authority`/`Status`/`date`/`page`/`limit`/`status`/`from`/`to`/`durationMin`). No change needed.
- **Gap found:** `KavenegarSmsProvider.assertSuccess()` (`src/modules/notifications/adapters/kavenegar.provider.ts`) logged the full, unmasked local phone number on every send (`` `Kavenegar ${context} succeeded` `` where `context` embedded the raw `receptor`), and the same string flowed into the thrown `Error` message on failure.
- `MockSmsProvider` logs the full phone *and* the OTP code in plaintext (`[MOCK SMS to +98…]: <rendered text>`) — this is **intentional**, documented dev-only behavior (`docs/roadmap.md` Phase 4.4: "The OTP E2E flow reads the code from these logs in dev") and only ever binds when `SMS_PROVIDER=mock`. Left untouched on purpose — do not "fix" this later without re-reading the roadmap's rationale.

**Fix applied:** added `maskPhoneForLog()` to `src/common/utils/phone.util.ts` (returns `+98…` + last 4 digits regardless of input format); `KavenegarSmsProvider` now builds its log-facing `context` string with the masked phone. The raw, unmasked phone is still used for the actual API call — only the string that reaches the logger changed.

**Verdict: FIXED.**

## 9. Route-guard audit

**Requirement (roadmap §G):** every non-public, non-auth, non-health, non-callback route carries `JwtAuthGuard` + a roles/ownership requirement.

**Verification method:** manual controller-by-controller read of all 8 controllers (not an automated route-table meta-test — deferred to Phase 17 per explicit instruction to skip new test authoring in this pass). Every route outside `/public/*`, `/auth/otp/*`, `/auth/refresh`, `/health*`, and `/payments/callback/*` carries `JwtAuthGuard` + `RolesGuard` with a `@Roles()` requirement, confirmed individually for all 8 controllers (49 handlers total).

**Verdict: PASS.**

## 10. Throttler audit

**Requirement:** OTP routes rate-limited per the Phase 5 numbers; payment callback ~30/min/IP; public routes 60/min/IP; everything else generous defaults.

**Before this pass:** OTP (20/hr/IP + 5/phone/hr) and public (60/min/IP) tiers existed and were correctly wired. The payment callback shared the generic `public` tier instead of its own tier, and **no rate limiting existed at all** on any authenticated route — reservations, clients, providers, payouts, admin, `/auth/refresh`, `/auth/logout`, `GET /payments/:id`.

**Fix applied:** two new named tiers added to `ThrottlerModule` (`src/app.module.ts`): `paymentCallback` (30/min/IP, `THROTTLE_PAYMENT_CALLBACK_PER_IP_PER_MINUTE`) and `api` (120/min/IP, `THROTTLE_API_PER_IP_PER_MINUTE`, the generous catch-all). New guards `PaymentCallbackThrottlerGuard` and `ApiThrottlerGuard` (`src/common/guards/`), mirroring the existing `OtpThrottlerGuard`/`PublicThrottlerGuard` pattern exactly. Final per-route wiring:

| Route(s) | Guard | Active tier |
|---|---|---|
| `POST /auth/otp/request`, `/otp/verify` | `OtpThrottlerGuard` | `default` (20/hr/IP) |
| `POST /auth/refresh`, `/auth/logout` | `ApiThrottlerGuard` | `api` (120/min/IP) |
| `GET/POST /payments/callback/:gateway` | `PaymentCallbackThrottlerGuard` | `paymentCallback` (30/min/IP) |
| `GET /payments/:id` | `ApiThrottlerGuard` | `api` |
| `GET /public/providers/...` | `PublicThrottlerGuard` | `public` (60/min/IP) |
| `ClientsController`, `ProvidersController`, `ReservationsController`, `PayoutsController`, `AdminController` (all routes) | `ApiThrottlerGuard` | `api` |
| `GET /health`, `/health/ready` | none | n/a — infra probes are never throttled |

**Mechanics note (why every route now explicitly lists `@SkipThrottle` for its non-active tiers):** verified directly in `node_modules/@nestjs/throttler/dist/throttler.guard.js` — any `ThrottlerGuard` instance attempts *every* configured tier on a route unless that tier is explicitly skipped, and limits combine as "all active tiers must pass" (so the effective limit is the minimum across every non-skipped tier). Adding the two new tiers therefore required auditing every *existing* throttled route too (`AuthController`'s OTP routes, `PublicController`), not just the new ones — otherwise a stricter new tier could have silently become the binding limit on an old route that never skipped it.

**Verdict: FIXED.**

## 11. Graceful shutdown

**Requirement:** BullMQ workers drain, DB/Redis connections close on shutdown.

**Verification:** read the shutdown-hook implementations directly rather than relying on a live SIGTERM test (per the "skip new test authoring" instruction for this pass — this was verified by source inspection):
- `@nestjs/bullmq`'s `BullExplorer.onApplicationShutdown()` (`node_modules/@nestjs/bullmq/dist/bull.explorer.js:30-31`) closes every registered worker: `Promise.all(this.workers.map(w => w.close()))`.
- Every BullMQ `Queue` provider has `onApplicationShutdown` attached directly by `@nestjs/bullmq`'s provider factory (`node_modules/@nestjs/bullmq/dist/bull.providers.js:51-58`) — closes its workers, closes the queue, and disconnects its Redis connection.
- `@nestjs/typeorm`'s `TypeOrmCoreModule.onApplicationShutdown()` (`node_modules/@nestjs/typeorm/dist/typeorm-core.module.js:109-113`) destroys the `DataSource` if initialized.
- `SlotLockService` (`src/modules/reservations/slot-lock.service.ts`) implements its own `onModuleDestroy`, closing its dedicated ioredis connection.
- `main.ts` already calls `app.enableShutdownHooks()`, which is what causes Nest to actually invoke all of the above on `SIGTERM`/`SIGINT`.

No new Redis connection was introduced for the Phase 16 health checks — `QueueHealthIndicator` reuses BullMQ's existing connection (`Queue.client`) rather than opening a fourth Redis client that would need its own cleanup.

**Verdict: PASS.** All shutdown behavior is framework-provided; no application code needed.

## 12. i18n final check

**Requirement:** locale-parity spec green; `fa` responses are real, non-garbled Persian.

**Verification:** `yarn jest src/i18n/locale-parity.spec.ts` — 9/9 passing (key-set and placeholder-set parity across all four namespaces × 2 languages). Spot-checked `src/i18n/fa/{errors,sms}.json` directly — real Persian with correct Persian punctuation (`،` `؟`), not transliteration or machine-garbled text.

**Verdict: PASS.** No fix needed.

---

## Summary

| # | Item | Verdict |
|---|---|---|
| 1 | Payment server-to-server verify | PASS |
| 2 | OTP dual-layer rate limiting | PASS |
| 3 | Authorization / ownership | PASS, hardened (RolesGuard) |
| 4 | Price/duration bounds | PASS, hardened (priceRial ceiling) |
| 5 | Phone exposure gating | PASS |
| 6 | Helmet / CORS | PASS, hardened (CORS required in prod) |
| 7 | JWT TTLs | PASS |
| 8 | Log redaction | FIXED (Kavenegar phone masking) |
| 9 | Route-guard audit | PASS |
| 10 | Throttler audit | FIXED (2 new tiers, applied everywhere) |
| 11 | Graceful shutdown | PASS (framework-provided) |
| 12 | i18n final check | PASS |

Three genuine code changes resulted from this sweep: `RolesGuard` metadata hardening, `priceRial` upper bound, and Kavenegar adapter phone masking — everything else in the §12 checklist was already correctly implemented in Phases 1–15.

---

## Addendum (Phase 17): item #2 correction — OTP per-phone rate limit had a real concurrency race

This Phase 16 sweep verified item #2 ("OTP rate limiting — per phone and per IP") by **reading** `otp.service.ts` and confirmed the per-phone check-then-insert logic existed — a static read cannot observe what happens when two requests execute that check-then-insert sequence *concurrently*. Phase 17's `scripts/load/otp-under-load.load.ts`, run against the real, running app, found exactly that gap: `OtpService.issue()` read the per-phone count and inserted the new code as two unsynchronized steps, so genuinely concurrent requests for the same phone could all read the count before any of them inserted — 15 concurrent requests against the 5/hour cap produced **15** rows, not 5.

**Fix applied:** `issue()` now wraps the count-check, `invalidateActive`, and `insert` in one transaction, opened with a Postgres advisory lock keyed on `hashtext(phone)` (`SELECT pg_advisory_xact_lock(hashtext($1))`) held for the transaction's lifetime — this serializes concurrent requests for the *same* phone without blocking requests for *different* phones (a hash collision between two different phones would only cost a harmless moment of unrelated serialization, never a correctness issue, since the count/insert queries still filter on the real phone string). `OtpCodeRepository.countRequestsSince` gained an optional trailing `em` parameter so the count runs on the same transactional connection the lock is held on — using the default pooled repository there would have made the lock serialize nothing.

**Verified against real Postgres, not mocks:** `test/int/otp-rate-limit-race.int.spec.ts` fires 15 concurrent HTTP requests for one phone against a real testcontainers Postgres and asserts the row count never exceeds the cap. A mock-based unit test cannot prove this fix — mocks execute injected callbacks sequentially by construction and would pass identically whether or not the lock exists; `otp.service.spec.ts` was updated to assert the lock query is issued and that the count/insert use the transactional `EntityManager`, but that only proves the *shape* of the fix, not that it holds under real concurrency.

**Revised verdict for item #2: FIXED** (was: PASS). Updated in the summary table below for anyone scanning only that table.

| # | Item | Verdict |
|---|---|---|
| 2 | OTP dual-layer rate limiting | ~~PASS~~ → **FIXED** (per-phone check-then-insert race closed with an advisory-lock transaction; see addendum) |

**Lesson for future security sweeps:** a checklist item whose failure mode is a *race condition* cannot be cleared by code reading alone, no matter how carefully — only genuine concurrent execution (a load script, a concurrency-focused integration test) can prove or disprove it. Any future §12-style sweep should budget for this explicitly rather than treating a clean code read as sufficient evidence for concurrency-sensitive controls (rate limits, locks, idempotency checks).

---

## Addendum (fintech pivot): the new money surface

The deposit/escrow/ledger pivot added attack surface that the Phase 16 sweep predates entirely: a public unauthenticated webhook, provider-controlled deeplinks, a bulk phone-roster import that decides commission, admin refunds that move real money out, and a finance export an accountant opens in Excel. Each is reviewed below with the control that answers it.

### A. The Vandar settlement webhook is unauthenticated by necessity

Vandar publishes no signature scheme and no payload schema for `notify_url` (docs/vandar.md §5.4). The endpoint therefore cannot authenticate its caller, and anyone who learns the URL can post anything to it.

**Control: the webhook is structurally incapable of moving money.** It writes the raw body to `VandarWebhookEvent` and enqueues a poll — nothing else. Status only ever changes from what `GET /settlement/:track_id` says when we ask Vandar directly. Forged payloads are therefore noise in a log table, not instructions. `test/int/adversarial-money.int.spec.ts` proves a replayed settlement moves nothing, five times over.

**Residual risk:** log-table flooding. Mitigated by the `paymentCallback` throttler tier, which this route inherits.

### B. The known-client roster is a commission-avoidance vector

A provider who could back-fill every client's phone number would pay 0% commission forever, since the roster suppresses commission for clients the provider brought themselves.

**Control: a roster entry only counts when `registeredAt` predates the client's first booking with that provider.** Adding a number *after* a Vaghty-sourced client has already booked changes nothing about that booking or any prior one. Entries are append-only and admin-auditable. The golden-path e2e asserts exactly this: a roster entry added after a first booking does not suppress commission.

**Residual risk:** a provider who pre-registers a large purchased phone list before those people ever use Vaghty would legitimately avoid commission on them. That is the intended rule — those are the provider's own clients by definition — but bulk-import volume is worth an admin alert if it ever looks like list-buying rather than a client book.

### C. Admin refunds move real money out of the platform

`POST /admin/payments/:id/refund` sends money to a card. Three controls, in order of strength:

1. **The refund is funded from the client's wallet by a guarded debit.** Refunding more than the client is actually owed is not "validated against" — it is impossible, because the ledger's compare-and-set refuses. A mistyped amount fails loudly instead of quietly gifting money.
2. **Refundable amount is capped at captured-minus-already-refunded**, so repeated partial refunds cannot sum past the capture.
3. **Every refund records the acting admin** (`requested_by_admin_id`, `ON DELETE RESTRICT` — the attribution outlives the admin account).

If the gateway rejects the refund, the ledger movement is reversed rather than left in place; otherwise a client's credit would read as spent on a refund that never happened.

### D. CSV export is a code-execution vector for the person who opens it

Provider names and campaign scopes are user-controlled and land in a finance export an accountant opens in Excel. A cell beginning `=`, `+`, `-`, or `@` is interpreted as a formula.

**Control: `toCsv()` prefixes a tab to any cell starting with those characters**, neutralising it while still displaying the original text. Covered at 100% in `csv.util.spec.ts`, including the case where a formula-prefixed cell also contains a comma.

### E. Deeplink resolution is public and enumerable

Deeplink tokens are provider-shareable by design, so the endpoint is unauthenticated.

**Control:** resolution records attribution and returns the provider's public profile — exactly what the public profile endpoint already returns to anyone. A guessed token leaks nothing that isn't already public, and tokens are revocable. The only consequence of enumeration is attribution noise, which affects commission on *that provider's own* bookings in the provider's favour, not against them.

### F. Money endpoints and their guards

| Route | Guard | Notes |
|---|---|---|
| `POST /admin/payments/:id/refund` | JWT + `@Roles('admin')` | Wallet-funded; over-refund structurally impossible |
| `GET /admin/finance/*` | JWT + `@Roles('admin')` | Read-only aggregation |
| `POST /admin/finance/reconcile` | JWT + `@Roles('admin')` | Writes a verdict row only; never corrects |
| `GET /providers/me/wallet*` | JWT + `@Roles('provider')` + ownership | Own ledger only |
| `GET /clients/me/wallet*` | JWT + `@Roles('client')` + ownership | Own ledger only |
| `POST /providers/me/subscription` | JWT + `@Roles('provider')` | Wallet-funded; guarded debit refuses when short |
| Vandar `notify_url` | none (by necessity) | Cannot move money — see §A |

### G. What this addendum does NOT clear

Following the Phase 17 lesson — a control whose failure mode is a race cannot be cleared by reading code — the following were verified by **execution**, not inspection: capture idempotency, concurrent settlement, concurrent wallet debits, and budget-capped placement charges (`test/int/adversarial-money.int.spec.ts`, `scripts/load/wallet-debit-race.load.ts`).

Still unverified against production, and deliberately listed as open:

- **No Vandar sandbox exists.** Refund and settlement round-trips have been proven against the live API once each, by hand, per docs/vandar.md §11. They are not in CI and cannot be.
- **The custodial-funds legal position** (holding client money, the حق‌العمل‌کاری structure, VAT on commission only) is a lawyer and accountant question. The ledger is built to produce the segregated reporting those conversations need; it does not answer them.
