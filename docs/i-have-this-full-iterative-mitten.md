# Vaghty Backend — Fintech Pivot Plan

## Context

### Why this work exists

Vaghty's backend was built against a **subscription** revenue model (`api/docs/roadmap.md`, `api/docs/uranium.md`), then half-pivoted toward a **fixed 50,000 T booking fee + Vandar escrow** model (`docs/final-product-en.md`, `docs/money-en.md`, `docs/backend-money-loop-roadmap.md`). The business has now pivoted a **third** time. `docs/سند-مدل-درآمدی-Vaghty.md` (مرداد ۱۴۰۵) defines the live model:

- **Deposit-based booking** — provider sets a per-service deposit floor (never below 30%); the client chooses anything from that floor up to 100%.
- **3% "ضمانت نوبت" client fee**, capped at 100,000 T, admin-adjustable for inflation.
- **10% provider commission on first bookings only** — and only when Vaghty actually brought the client. Deeplink bookings and the provider's own pre-registered clients are 0%.
- **Four-tier cancellation keyed to the deposit floor**, not to what was paid.
- **Escrow with a 24h dispute window**, then automatic settlement to the provider's IBAN.
- Non-GMV revenue: visibility packages, marketing/SMS packages, tiered subscriptions.

None of generation 3 exists in code. Generation 2 exists only as **dead scaffolding**.

### The actual state of the code

The booking core is genuinely good and must not be destabilised: Postgres `EXCLUDE USING gist` against double-booking, Redis `SET NX` slot locks, pessimistic row locks, a real state machine, 100%-coverage pure calculators, testcontainers integration tests, bilingual error catalog. **This plan is additive around that core.**

The money layer is not. Verified findings:

| Thing | Reality |
|---|---|
| `DigitalWallet`, `WalletLedgerEntry`, `PlatformSetting` | Entities + repositories exist, are well-written, and are **not in `src/database/entities.ts`, have no migration, no module, no service**. The tables do not exist in the database. |
| `settlement.calculator.ts` | Fully implemented and 100% tested. **Called from nowhere** except its own spec. |
| `ReservationRepository.updateSettlement()` | Never called. `settlementProviderPayableRial` is always `NULL`. |
| `ReservationRepository.findPayableInPeriod()` | Filters `settlement_provider_payable_rial > 0` → **payout aggregation always returns zero rows**. The cron runs and does nothing. |
| `PayoutsService.insertWithLineItems` | Uses `r.totalPriceRial`, not the settled provider share — wrong even once settlement works. |
| `Payment.escrowStatus` | Never leaves `held`. `markEscrowReleased`/`markEscrowRefunded` are never called. |
| `PaymentProvider` interface | Has only `createSession` + `verify`. **No `release()`, no `refund()`** — escrow is structurally impossible today. |
| Vandar | `VANDAR_API_TOKEN`/`VANDAR_BUSINESS_TOKEN`/`VANDAR_BASE_URL` config exists and `PAYMENT_PROVIDER=vandar` passes Joi validation, but **there is no Vandar adapter**. `payments.module.ts` silently falls back to `MockPaymentProvider`. |
| Booking fee | Read from `ConfigService` (`DEFAULT_BOOKING_FEE_RIAL`), not from `platform_settings`. No admin route to change it. |
| `cancel()` | Hard-blocks inside a 4h window. Zero money logic. Comment says "refunds are a manual admin matter in v1." |
| `resolveDispute()` | Flips two columns. No refund. |
| Provider wallet | Does not exist in any form. `DigitalWallet` is keyed to `clientId` only. |
| Commission, deposits, attribution, credibility | Do not exist in any form. |

### Documentation emergency (do this first)

**Both docs directories were wiped from disk but are intact in git.** `api/docs/` (7 specs + 21 entity samples) and `/home/user/dev/vaghty/docs/` (22 product specs, including `final-product-en.md`, `money-en.md`, `roadmap-v1-core.md`, `backend-money-loop-roadmap.md`) show as uncommitted deletions. The six Persian strategy documents currently on disk are **untracked** and would be lost by a careless `git checkout`. Recovery must be surgical.

### Decisions locked with the user

| Decision | Choice |
|---|---|
| Custody | One Vandar business wallet as the real cash pool; **our own double-entry ledger is the source of truth** for who owns what. Payouts leave via Vandar Settlement. Nightly reconciliation. |
| Cancellation | **Four-tier, keyed to the deposit floor**, every threshold admin-configurable with change history. |
| Scope | Full fintech core, **plus** subscriptions / visibility packages / SMS credits built but **feature-flagged off**. |
| Cash-out | Provider → real IBAN. Client → booking credit only, **plus** an admin refund-to-original-card path via Vandar Refund. |
| Vandar products | **IPG + Settlement + Refund all enabled.** |
| Commission attribution | Provider registers its own clients' phone numbers (excluded from commission) **and** has a deeplink to share with its own customers (0% commission). Everything else is Vaghty-sourced. |
| Remainder | Request-to-settle in app; remainder joins the **same escrow bucket** and releases with the deposit. Offline settlement recorded as `settled_offline`. |
| Multi-branch | **Not now.** But wallets/ledger accounts are keyed by a generic `(ownerType, ownerId)` so a Business→Branch→Staff hierarchy can be added later without a ledger migration. |

### Concerns I'm flagging, then building around

1. **Provider wallets must be allowed to go negative.** Provider-fault compensation is debited from the provider (per revenue doc §4.1), and a refund can land after their balance is already paid out. The `balance_rial >= 0` check must be per-account-kind, not global. Negative balance blocks payout until cleared.
2. **Vandar's settlement `notify_url` payload is undocumented** — no schema, no signature scheme. The webhook will be treated as an untrusted "go poll now" hint only; **polling `/settlement/:track_id` is the authoritative status source**.
3. **Vandar has no sandbox.** Final validation needs small real-money round-trips against production credentials, gated behind an ops checklist.
4. **Unit mismatch is the highest-severity latent bug.** IPG takes **Rial**; Settlement takes **Toman**; business balance returns **Toman**. Getting this wrong is a silent 10× error in production money.
5. **Vandar access tokens expire in 5 days**, refresh tokens in 10. If refresh lapses, a human must re-issue from the dashboard. This needs proactive refresh plus alerting.
6. **Known-client roster is an abuse vector** — a provider could back-fill every client's phone to dodge commission. Mitigation: a roster entry only counts if `registeredAt < the client's first booking with that provider`, entries are append-only and admin-auditable.
7. **Legal**: holding client funds, the حق‌العمل‌کاری structure, and VAT-on-commission-only are lawyer/accountant questions, not engineering ones. The ledger is built to produce exactly the segregated reporting those conversations need.

---

## Deliverables

1. `docs/api-gap.md` — complete gap analysis, current vs. target, per subsystem.
2. `docs/vandar.md` — complete Vandar integration reference.
3. The backend implementation, phased below.

---

## Part 1 — `docs/api-gap.md`

Written first; it is the reference the implementation phases execute against.

Sections:
1. **Three generations of the money model** — what each specified, what got built, where the docs contradict each other (notably `master-roadmap.md` §5 "no subscriptions, ever" vs. the new doc's tiered plans; the new Persian docs win).
2. **Dead-code inventory** — the table above, with `file:line` for every claim.
3. **Per-subsystem gap** — booking, pricing, payments, escrow, wallets, payouts, disputes, attribution, credibility, revenue lines. Each: *what exists → what the new model needs → what must change*.
4. **Data-model delta** — every new entity/column/enum, and the four deprecations (`bookingFeeRial`, `Service.isFullPrice`, `DigitalWallet`, `WalletLedgerEntry`).
5. **Behavioural deltas that break existing contracts** — the `< 4h` cancel hard-block becomes a priced cancellation; `PaymentProvider` grows into three ports; `Reservation.totalPriceRial` stops being what the client pays at booking.
6. **Risk register** — the seven concerns above, with mitigations.
7. **Phase map** — pointer into the implementation phases.

---

## Part 2 — `docs/vandar.md`

A working integration reference, not a translation of Vandar's site.

- **Credentials & environments.** IPG uses a static `api_key` (gateway key). Everything else uses a dashboard-issued Bearer access token: **5-day** access TTL, **10-day** refresh TTL, rotated at `POST /v3/refreshtoken`. Base hosts: `https://ipg.vandar.io`, `https://api.vandar.io`, `https://batch.vandar.io`. Rate limits: 30 POST / 3s, 100 other / 3s.
- **⚠️ Unit table** (the document's most important page):

  | Call | Unit | Min |
  |---|---|---|
  | `POST ipg.vandar.io/api/v4/send` → `amount` | **Rial** | 1,000 |
  | `POST api.vandar.io/v3/business/:b/settlement/store` → `amount` | **Toman** | 5,000 |
  | `GET api.vandar.io/v2/business/:b/balance` → `wallet` | **Toman** | — |
  | Refund `amount` | **Toman** | — |
  | Customer wallet deposit/withdraw | **Rial** (`currency: "RIAL"`) | — |

- **IPG flow** — `/api/v4/send` (params, `callback_url` must match the registered domain), redirect to `https://ipg.vandar.io/v4/:token` (**20-minute** token life), callback `?token=…&payment_status=OK|FAILED`, `/api/v4/transaction` for inquiry (`code` 0–4 semantics), `/api/v4/verify` — **verify responds exactly once per transaction**, which is both the idempotency guarantee and the trap. Field-by-field response tables. Explicit warning: never trust `payment_status` from the browser; verify server-to-server.
- **Settlement** — `/v3/…/settlement/store` with all params (`amount` Toman, `iban`, `track_id` idempotency key, `is_instant`, `reason_code` — **`19` = خرید خدمات** for us, `notify_url`, `receiver_information`). Statuses `PENDING|DONE|CANCELED|RETURNED`. Error codes (`not_enough_resource`, `iban_in_black_list`, `reached_iban_daily_limit`, …). Inquiry `GET /v4/…/settlement/:track_id`, list, cancel, bank health. **Batching: non-instant settlements go to banks every 30 minutes.**
- **Refund** — `POST /v3/business/:b/transaction/:id/refund`, partial vs. full, wallet balance prerequisite, `PENDING` lifecycle.
- **Webhook reality check** — payload undocumented, no signature scheme. Our posture: log raw, extract `track_id` best-effort, enqueue a poll, never move money from webhook content.
- **Our mapping** — a table from each Vaghty money event to the exact Vandar call, the idempotency key used, and the ledger transaction it produces.
- **Ops runbook** — token rotation, what to do when refresh lapses, reconciliation mismatch triage, production smoke-test checklist (no sandbox exists).

---

## Part 3 — Implementation

### Conventions (non-negotiable, from `api/docs/roadmap.md` §C)

Integer Rial in `bigint` columns with `bigintNumberTransformer`; UTC everywhere, Tehran only at the edges via luxon; one repository per entity as the only TypeORM-touching layer; services orchestrate `dataSource.transaction(em => …)` and pass `em` down; every error a `DomainException` with a catalog code plus **both** `en` and `fa` strings in the same commit (`locale-parity.spec.ts` enforces it); controllers hold zero logic; DTOs both directions with accurate Swagger; yarn only.

New pure calculators join the 100%-branch-coverage tier in `package.json`.

---

### F0 — Recover docs, write the two documents, lay foundations

**Recover surgically.** The six untracked Persian files on disk must survive:

```
cd /home/user/dev/vaghty/docs && git checkout HEAD -- .     # untracked files are untouched
cd /home/user/dev/vaghty/api  && git checkout HEAD -- docs/
```

Then write `docs/api-gap.md` and `docs/vandar.md`.

Foundations, all in `src/common/enums/index.ts` and the i18n/error catalog:
- New enums: `LedgerAccountType`, `LedgerAccountKind`, `LedgerTransactionKind`, `LedgerOwnerType`, `RemainderStatus`, `AttributionSource`, `SettlementRequestStatus`, `VandarSettlementStatus`, `RefundRequestStatus`, `CredibilityTier`, `CreditKind`, `VisibilityPlacementType`, `SubscriptionPlanCode`.
- New error codes in `src/common/exceptions/error-codes.ts` + `src/i18n/{en,fa}/errors.json`: `LEDGER_IMBALANCE`, `INSUFFICIENT_WALLET_BALANCE` (exists, now thrown), `DEPOSIT_BELOW_FLOOR`, `DEPOSIT_ABOVE_TOTAL`, `INVALID_FEE_CONFIG`, `ESCROW_ALREADY_RELEASED`, `REMAINDER_NOT_DUE`, `REMAINDER_ALREADY_SETTLED`, `PAYOUT_ACCOUNT_MISSING`, `PAYOUT_ACCOUNT_UNVERIFIED`, `PROVIDER_BALANCE_NEGATIVE`, `GATEWAY_UNAVAILABLE`, `GATEWAY_CAPABILITY_NOT_PROVISIONED`, `REFUND_WINDOW_CLOSED`, `SETTLEMENT_REQUEST_EXPIRED`, `DUPLICATE_LEDGER_TRANSACTION`.

**Platform settings v2** — replace the single-`feeRial` table with a typed, append-only, effective-dated key/value store. New `src/modules/platform-settings/` service + admin routes (`GET/POST /admin/settings`, `GET /admin/settings/history`). Keys, all in basis points or Rial:

`guarantee_fee_rate_bp` 300 · `guarantee_fee_cap_rial` 1_000_000 · `commission_rate_bp` 1000 · `min_deposit_floor_bp` 3000 · `cancel_far_hours` 48 · `cancel_near_hours` 24 · `cancel_mid_penalty_bp` 5000 · `dispute_window_hours` 24 · `instant_settlement_fee_bp` 150 · `provider_compensation_rate_bp` 1000 · `no_show_window_days` 90 · `no_show_strikes_to_max_floor` 2

Every one is snapshotted onto the reservation at hold time. Changing a setting never rewrites history.

**DoD:** both docs written; both docs dirs restored with the Persian files intact; settings service + admin routes green; locale parity passing.

---

### F1 — The double-entry ledger (`src/modules/ledger/`)

The spine. No business rules here — just correct, concurrent, auditable bookkeeping.

**`LedgerAccount`** — `kind` (enum), `ownerType`/`ownerId` (nullable, generic so a future Business can own one), `type` (`ASSET|LIABILITY|REVENUE|EXPENSE`), `balanceRial` (bigint cache), `allowNegative` (bool). Unique on `(kind, ownerType, ownerId)`. `CHECK (balance_rial >= 0 OR allow_negative)`.

Account kinds: `CASH_VANDAR`, `CASH_IN_TRANSIT`, `CLIENT_WALLET`, `PROVIDER_WALLET`, `ESCROW`, `REVENUE_GUARANTEE_FEE`, `REVENUE_COMMISSION`, `REVENUE_INSTANT_SETTLEMENT`, `REVENUE_SUBSCRIPTION`, `REVENUE_VISIBILITY`, `EXPENSE_GATEWAY_WAGE`, `EXPENSE_SETTLEMENT_WAGE`, `EXPENSE_COMPENSATION`.

**`LedgerTransaction`** — `kind`, **`idempotencyKey` (varchar, UNIQUE, NOT NULL)**, nullable `reservationId`/`paymentId`/`payoutId`, `initiatedByType`/`initiatedById`, `description`, `occurredAt`.

**`LedgerPosting`** — `transactionId`, `accountId`, `amountRial` (bigint, **signed**), `CHECK (amount_rial <> 0)`. Index `(accountId, createdAt)`.

**`LedgerService.post(entry, em)`** is the only writer of any of the three tables:
1. Assert `sum(postings) === 0` and `postings.length >= 2` in code.
2. Insert the transaction. **A `23505` on `idempotencyKey` is not an error** — it means the operation already ran; load and return the existing transaction. This single rule is what makes every BullMQ retry, duplicate gateway callback, and double-clicked button safe.
3. Insert postings.
4. Apply balances with **lock-free atomic updates, sorted by `accountId` ascending** (deterministic order prevents deadlock cycles):
   - credit / negative-allowed debit: `UPDATE ledger_accounts SET balance_rial = balance_rial + $1 WHERE id = $2`
   - guarded debit: `… WHERE id = $2 AND balance_rial >= $1` and assert `affected === 1`, else `INSUFFICIENT_WALLET_BALANCE`. Compare-and-set, no read-modify-write race.

**DB backstop:** a `CONSTRAINT TRIGGER … DEFERRABLE INITIALLY DEFERRED` on `ledger_postings` asserting `SUM(amount_rial) = 0` per `transaction_id` at COMMIT. Even a bug in the service cannot commit an unbalanced entry.

**Rule:** no external HTTP call ever happens inside a ledger transaction. Domain rows (`SettlementRequest`, `VandarSettlement`, `RefundRequest`) carry a `pending` status and act as the transactional outbox; a BullMQ sweeper performs the call and records the result in a second transaction.

**DoD:** deferred trigger rejects an unbalanced entry (integration test); 50 concurrent credits to one account leave `balanceRial === SUM(postings)`; concurrent guarded debits never overdraw; the same `idempotencyKey` posted 20× in parallel yields exactly one transaction; a global invariant test asserts `SUM(all postings) = 0`.

---

### F2 — Vandar client and ports (`src/modules/payments/vandar/`)

Split the single `PaymentProvider` into three narrow ports in `src/common/interfaces/`:

```ts
PaymentGatewayPort  capture(), verify(), inquire()
PayoutPort          settle(), inquireSettlement(), cancelSettlement(), bankHealth()
RefundPort          refund(), inquireRefund()
```

Existing `MockPaymentProvider` and `ZarinpalPaymentProvider` adapt to `PaymentGatewayPort`; Zarinpal keeps no payout/refund implementation. `payments.module.ts` maps provider name → adapter **explicitly, with no silent mock fallback** — an unknown real name fails fast at boot.

**`VandarTokenService`** — persists access + refresh tokens (`vandar_credentials`), proactively refreshes on a daily repeatable job when <48h from expiry, refreshes-once-and-retries on a 401, serialises refreshes behind a Redis lock so concurrent requests can't rotate twice, and raises a loud alert if the refresh token itself has lapsed (dashboard re-issue required).

**Unit firewall.** Extend `currency.util.ts` with explicitly named converters — `toIpgAmountRial()`, `toSettlementAmountToman()`, `fromTomanResponse()` — each with a divisibility assertion. A grep-style test proves no Vandar adapter references a raw `amount` field except through one of them. This joins the 100% coverage tier.

**`VandarGatewayAdapter`** — `capture` → `/api/v4/send`; `verify` → `/api/v4/verify`, with `/api/v4/transaction` as the disambiguator when verify's once-only response has already been consumed (`code: 2` = already confirmed → treat as success); network/5xx/timeout → `transient: true`.

**`VandarPayoutAdapter`** — `/settlement/store` with our `track_id` as idempotency key; `is_instant` driven by whether the provider paid the instant-settlement fee.

**`VandarRefundAdapter`** — `/transaction/:id/refund`, partial and full.

A `PaymentVerificationReconciler` job sweeps payments stuck `pending` past a threshold and calls `inquire()`.

**DoD:** unit converters at 100%; all three adapters bound by config with no fallback; mock-backed integration test drives capture→verify→release→refund idempotently; one documented real round-trip per capability recorded in `docs/vandar.md`.

---

### F3 — Pricing engine (`src/modules/pricing/`, all pure)

Pure functions, no I/O, `now` always injected. All join the 100%-coverage tier.

- `deposit.calculator.ts` — effective floor = `max(service.depositFloorBp, platform.min_deposit_floor_bp, credibility.effectiveMinDepositBp)`; validates the client's chosen deposit into `[floor, total]`.
- `guarantee-fee.calculator.ts` — `min(round(servicePrice × rate_bp / 10000), cap)`.
- `commission.calculator.ts` — decides `commissionApplies` from attribution source, known-client roster, and prior-completed-booking history; computes `round(servicePrice × commission_rate_bp / 10000)`.
- `cancellation.calculator.ts` — the four tiers, keyed to `depositFloorRial` (**not** to what was paid):

  | When | Provider keeps | Guarantee fee |
  |---|---|---|
  | > 48h | 0 | refunded |
  | 24–48h | 50% of floor | forfeited |
  | < 24h | 100% of floor | forfeited |
  | client no-show | 100% of floor | forfeited, credibility strike |
  | provider cancel / no-show / dispute overturned | 0 | refunded **+ compensation debited from the provider** |

  Penalty is clamped to the amount actually paid, so "every Rial above the floor always comes back" holds by construction.

- `settlement.calculator.ts` — **rewritten**. It no longer returns three numbers; it returns a **balanced `JournalEntry`** (the exact posting list) plus the derived snapshot fields. `LedgerService.post()` then just writes it. This makes every money rule unit-testable as data, and makes the movement mechanical.

The old `src/modules/reservations/settlement.calculator.ts` is deleted; its spec's scenarios are ported as regression cases.

**DoD:** the revenue doc's worked examples reproduce Rial-for-Rial; every produced `JournalEntry` sums to zero (property test over generated inputs); 100% branch coverage on all five files.

---

### F4 — Booking with deposits, attribution, and capture

**Schema.** `Service.depositFloorBp` (int, default 3000, `CHECK` ≥ platform minimum; supersedes `isFullPrice`, which is deprecated and left in place for one release). `Reservation` gains `depositFloorBp`, `depositRial`, `guaranteeFeeRial`, `remainderRial`, `remainderStatus`, `commissionRateBp`, `commissionApplies`, and the cancellation-tier snapshot. `bookingFeeRial` stops being written.

**New entities.** `ProviderKnownClient` (providerId, normalized E.164 phone, source, registeredAt; unique per provider; append-only; **only honoured when `registeredAt` predates the client's first booking with that provider**). `ProviderDeeplink` (token, label, click count, revocable). `BookingAttribution` (one per reservation: source, deeplink token, campaign ref, first-touch/captured timestamps).

**Flow.** `createHold` reads the settings snapshot, computes the effective floor, validates the client's chosen deposit, computes the guarantee fee, resolves attribution and `commissionApplies`, and persists all of it. `PaymentsService.capture` charges `depositRial + guaranteeFeeRial`.

On verified capture, one ledger transaction (`idempotencyKey = capture:{paymentId}`):

```
CASH_VANDAR                +deposit + fee
ESCROW:{reservationId}     −deposit
REVENUE_GUARANTEE_FEE      −fee
```

(signs per the asset/liability convention fixed in F1)

Provider routes for the known-client roster (`GET/POST/DELETE /providers/me/known-clients`, bulk import) and deeplinks (`GET/POST/DELETE /providers/me/deeplinks`). Public deeplink resolution records first-touch attribution.

**DoD:** golden-path e2e — deposit at floor, at 50%, at 100%, each capturing the right amount and producing a balanced entry; deposit below floor rejected; deeplink booking sets `commissionApplies = false`; roster entry added *after* a client's first booking does **not** suppress commission.

---

### F5 — Outcomes, escrow release, wallets live

`SettlementService.settle(reservation, outcome, now, em)` — idempotent on `settlementSettledAt`; calls the pricing engine, persists the snapshot, posts the journal entry.

Wired into **every** outcome site, replacing today's status-only flips: `cancel()` (client and provider), `recordOutcome()`, `reportProviderNoShow()`, the `outcome-default` processor, and `admin.resolveDispute()`.

**`cancel()` changes behaviour**: the `< 4h` hard-block is removed. A client can always cancel; the tier decides the price. `CANCEL_WINDOW_CLOSED` is retired from that path.

**Escrow release** is a new BullMQ job scheduled at `endTime + dispute_window_hours`, cancelled if a dispute opens. It posts:

```
ESCROW:{reservationId}     +escrowed
PROVIDER_WALLET:{id}       −(escrowed − commission)
REVENUE_COMMISSION         −commission
```

then `markEscrowReleased`. Idempotency key `release:{reservationId}`.

**Wallets** become ledger accounts. `DigitalWallet` and `WalletLedgerEntry` are **deleted** (never migrated, so there is nothing to preserve); `WalletService` is a thin facade over `LedgerService`. Provider wallet accounts are created with `allowNegative = true`; client wallets are not.

Client routes: `GET /clients/me/wallet`, `GET /clients/me/wallet/ledger`. Provider: `GET /providers/me/wallet`, `GET /providers/me/wallet/ledger`. Applying wallet credit to a new booking is a guarded debit.

**DoD:** every row of the revenue doc's money table reproduced as an integration test; running any outcome twice changes nothing; provider-fault compensation drives the provider's balance negative and blocks payout; disputes pause the release job and resolution resumes or refunds it.

---

### F6 — Remainder and request-to-settle

`SettlementRequest` (reservationId, requesting provider, amount, status, `expiresAt`, paymentId). Provider taps `POST /providers/me/reservations/:id/request-settlement` → notification + SMS with a pay link → client pays → remainder captured into the **same** escrow bucket, `remainderStatus = paid_online`.

Offline path: `POST …/mark-settled-offline` records the amount for GMV visibility, flagged unverified, no ledger movement beyond the deposit.

**DoD:** remainder capture lands in the same escrow account and releases with the deposit in one entry; expired requests can't be paid; double-payment is impossible (idempotency key `remainder:{settlementRequestId}`).

---

### F7 — Payouts via Vandar Settlement

`ProviderPayoutAccount` (IBAN, verified via Vandar IBAN inquiry + national-code match, owner name, default flag). `VandarSettlement` (payoutId, `trackId` unique, Vandar id, amounts in **Toman**, wage, status, `isInstant`, receipt URL, `lastPolledAt`, raw response).

`PayoutsService` is rewritten around wallet balances rather than reservation aggregation:
- Payable = `PROVIDER_WALLET` balance > 0, account verified, balance not negative.
- Creates the payout + posts `PROVIDER_WALLET −amount / CASH_VANDAR ...` and calls Vandar with `track_id` = our payout id.
- **Fixes the existing bug**: line items use the settled provider share, never `totalPriceRial`.
- Instant settlement (`is_instant`) charges `instant_settlement_fee_bp` into `REVENUE_INSTANT_SETTLEMENT`.
- `reason_code: "19"` (خرید خدمات).

Status is resolved by a **polling reconciler** (`GET /settlement/:track_id`) on a backoff schedule. The `notify_url` webhook endpoint is public, unauthenticated, logs raw into `VandarWebhookEvent`, and does nothing but enqueue a poll. `RETURNED` (bank rejection) reverses the ledger posting and re-credits the provider wallet.

The old `mark-paid` admin route stays as a manual override for when the API is unavailable.

**DoD:** payout with an unverified IBAN rejected; `track_id` collision is a no-op; a `RETURNED` settlement restores the provider's balance exactly; Toman conversion asserted at the boundary; webhook content can never move money.

---

### F8 — Refunds to source card

`RefundRequest` + admin route `POST /admin/payments/:id/refund` (amount optional = full). Calls Vandar Refund, polls to completion, posts the reversing entry. Guardrails: refundable amount cannot exceed captured-minus-already-refunded; requires sufficient Vandar wallet balance; every refund is attributed to the acting admin.

**DoD:** partial and full refunds both post balanced entries; over-refund rejected; the ledger reflects Vandar's wage as an expense.

---

### F9 — Credibility scoring and dynamic deposit floors

`ClientCredibility` (clientId unique, score, 90-day no-show and late-cancel counts, `effectiveMinDepositBp`, recalculated timestamp). Recalculated on every terminal outcome plus a nightly sweep. Rules from revenue doc §4.5: 1 no-show → warning; 2 in 90 days → `effectiveMinDepositBp = 10000` (100% floor everywhere); 3 → account suspension for admin review. Paying above the floor improves the score (the zero-cash-cost incentive the doc recommends).

Feeds `deposit.calculator.ts` and is surfaced on admin client views.

**DoD:** strike accumulation and 90-day expiry both tested against injected clocks; a two-strike client is quoted a 100% floor on every provider.

---

### F10 — Reconciliation, invariants, finance reporting

- **Daily reconciler**: `GET /v2/business/:b/balance` (Toman) vs. ledger `CASH_VANDAR` (Rial). Mismatch → `ReconciliationRun` row with status `mismatch` + alert. **Never auto-corrects.**
- **Invariant sweep**: global postings sum to zero; every account's cached balance equals its posting sum; no escrow account is non-zero for a terminal reservation; no reservation has money in two places.
- **Admin finance API**: escrow outstanding, client-wallet liability, provider-wallet liability, revenue split by line, GMV including `settled_offline`, take-rate by cohort. Excel/CSV export (the revenue doc explicitly prefers export over building accounting).
- Health checks extended with Vandar token freshness and last successful reconciliation.

**DoD:** a deliberately corrupted balance is caught by the sweep; reconciliation mismatch surfaces in health and alerts; reports tie to hand-computed fixtures.

---

### F11 — Revenue lines, built and flagged off

All behind `FEATURE_SUBSCRIPTIONS`, `FEATURE_VISIBILITY`, `FEATURE_SMS_PACKAGES`, default `false`.

- **Subscriptions** — `SubscriptionPlan` (free / حرفه‌ای / زنجیره‌ای, **never per-seat**) + `ProviderSubscription` with period tracking and wallet-funded renewal. `Provider.subscriptionStatus` stops being inert. Entitlements resolved through one `EntitlementsService` so no feature checks a plan code directly.
- **Credits** — `ProviderCreditLedger` (append-only, kind `sms` | `visibility`) + cached balance; plan renewal grants credits; packs are purchasable; overage blocks rather than bills.
- **Visibility** — `VisibilityPlacement` (neighbourhood-top, category-top, badge, promo campaign) with CPA and time-based pricing models, and the **1-sponsored-result-in-5 density cap** enforced in the ranking layer, not left to the caller.

**DoD:** every flag off ⇒ zero behavioural change and no new routes exposed; flags on ⇒ subscription renewal, credit consumption, and the density cap all covered by tests.

---

### F12 — Hardening

Load tests (`scripts/load/`) for concurrent captures against one escrow account, concurrent wallet debits, and payout races. Adversarial e2e: duplicate gateway callbacks, cancel racing release, dispute racing release, settlement webhook replay, token expiry mid-flight. Security review pass over the new surface (public webhook, deeplink resolution, roster import). Runbook updates. Coverage gate held.

---

## Files

**New modules:** `src/modules/ledger/`, `src/modules/pricing/`, `src/modules/payments/vandar/`, `src/modules/attribution/`, `src/modules/credibility/`, `src/modules/reconciliation/`, `src/modules/subscriptions/`, `src/modules/visibility/`.

**Heavily modified:** `src/modules/reservations/reservations.service.ts` (deposit at hold, priced cancellation, settlement calls), `src/modules/payments/payments.service.ts` + `payments.module.ts`, `src/modules/payouts/payouts.service.ts` (rewritten around wallets), `src/modules/admin/admin.service.ts` (dispute resolution now moves money), `src/modules/platform-settings/` (rewritten), `src/modules/wallet/` (rewritten as a ledger facade), `src/common/enums/index.ts`, `src/common/exceptions/error-codes.ts`, `src/common/interfaces/payment-provider.interface.ts` (split into three ports), `src/database/entities.ts`, `src/app.module.ts`, `src/config/{configuration,validation.schema}.ts`, `src/modules/queue/` (new producers/processors), both i18n locales.

**Deleted:** `src/modules/reservations/settlement.calculator.ts` (+ spec), `src/modules/wallet/entities/digital-wallet.entity.ts`, `src/modules/wallet/entities/wallet-ledger-entry.entity.ts` and their repositories.

**Reused, not rebuilt:** `bigintNumberTransformer`, `BaseEntity`, `DomainException` + the error catalog, `Paginated`/`PaginationQueryDto`, `ApiErrorResponses`, the throttler tiers, `SlotLockService`, `ReservationStateMachine`, `AvailabilityCalculator`, `interval.util.ts`, the BullMQ deterministic-`jobId` convention, `NotificationsService` + the typed SMS template registry, and the testcontainers harness in `test/support/`.

---

## Verification

**Per phase** — `yarn lint:ci`, `yarn test` (85% global; 100% on the pure-calculator tier), `yarn test:int` (testcontainers), `yarn test:e2e`.

**Ledger invariants** (must hold after every integration suite):
1. `SUM(ledger_postings.amount_rial) = 0` globally.
2. Every `ledger_accounts.balance_rial` equals `SUM` of its postings.
3. Every `ledger_transactions.idempotency_key` is unique and every transaction has ≥2 postings summing to zero.
4. No escrow account is non-zero for a reservation in a terminal state.

**Concurrency proofs** — the existing 20-parallel-holds race must still pass unchanged; new races: 20 parallel captures on one reservation → one payment, one balanced entry; 20 parallel wallet debits → never negative on a `allowNegative=false` account; 20 parallel release jobs → one release.

**Money-table conformance** — one integration test per row of the revenue doc's cancellation and settlement tables, asserting client wallet, provider wallet, and platform revenue to the Rial.

**Vandar** — mock-backed for CI. Because **Vandar has no sandbox**, F2 and F7 each close with a documented small-amount production round-trip (capture → verify → settle → refund) recorded in `docs/vandar.md`, run behind an ops checklist and never from CI.

**Manual** — `yarn migration:run` from empty, then revert cleanly; `yarn seed:admin` + settings seed; boot with `PAYMENT_PROVIDER=vandar` and confirm the real adapter binds and token refresh succeeds.
