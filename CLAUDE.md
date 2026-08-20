# Vaghty Backend

NestJS API on Fastify. Status: **done** (per project owner) — treat changes here as
maintenance/extension against the existing implementation, not greenfield work.
Authoritative spec: `docs/roadmap.md` (§C = global conventions, §D = target file tree,
§E = error-code catalog). Also see `docs/runbook.md` and `docs/security-review.md`
before touching auth, payments, or payouts.

## Stack

NestJS + `@nestjs/platform-fastify` · TypeORM + Postgres · Redis + BullMQ (queues) ·
Passport JWT · `nestjs-i18n` (English + Farsi) · `@nestjs/swagger` · `class-validator`/
`class-transformer` · Yarn 4 (Berry), Node ≥20.

## Structure

- `src/modules/` — one dir per domain: `admin`, `attribution`, `auth`, `availability`,
  `clients`, `credibility`, `ledger`, `notifications`, `payments`, `payouts`, `pricing`,
  `providers`, `public`, `queue`, `reconciliation`, `reservations`, `subscriptions`,
  `visibility`, `wallet`.
- `src/common/` — cross-cutting: decorators, dto, entities, enums, exceptions, filters,
  guards, interceptors, interfaces, storage, strategies, transformers, utils.
- `src/database/` — TypeORM data source, migrations, seeds.
- `src/i18n/`, `src/config/`.

## Conventions (full detail in `docs/roadmap.md` §C)

- Money: integers, Rial, never floats. Every movement goes through
  `LedgerService.post()` — it is the only writer of the three ledger tables, and
  nothing else may touch a balance.
- Rates in basis points (10000 = 100%), never percentages or floats.
- Vandar units are asymmetric and this is the highest-severity latent bug in the
  system: IPG takes **Rial**, Settlement and Refund take **Toman**, balance
  returns **Toman**. Cross that boundary only through the named converters in
  `currency.util.ts` (`unit-firewall.spec.ts` enforces it).
- Time: store/compute in UTC; `Asia/Tehran` conversions at the edges only.
- One repository per entity — the only layer allowed to touch TypeORM directly.
- Every endpoint: DTO validation both directions, consistent error envelope, versioned
  routes, i18n keys for user-facing messages (English + Farsi from the first endpoint).
- Swagger/DTO decorators kept accurate — this is the contract `clients/` codes against.

## Testing

`yarn test` (Jest, coverage threshold 85% global). These files require **100%**
branch/function/line coverage — do not let a change quietly drop below that:
- `src/modules/availability/availability.calculator.ts`
- `src/common/utils/interval.util.ts`
- `src/common/utils/basis-points.util.ts`
- `src/modules/reservations/reservation-state.machine.ts`
- `src/modules/payments/currency.util.ts`
- `src/modules/ledger/journal-entry.ts`
- `src/modules/pricing/*.calculator.ts` (all five)
- `src/modules/credibility/credibility.calculator.ts`
- `src/modules/visibility/density-cap.ts`
- `src/modules/reconciliation/csv.util.ts`

Other scripts: `yarn test:e2e`, `yarn test:int` (Testcontainers), `yarn lint:ci`,
`yarn migration:generate|run|revert`.
