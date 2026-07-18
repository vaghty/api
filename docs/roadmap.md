# Vaghty — Complete Implementation Roadmap (V1)

**Purpose:** This is the executable, file-by-file build plan for the Vaghty reservation platform backend. It is written to be handed directly to an AI coding agent (Claude Code) — or followed by hand — and it contains everything needed to implement the full V1: database entities, migrations, a repository class per entity, every module/controller/service, i18n (English + Farsi) for every user-facing message, queues, payments, and tests.

Work through the phases **strictly in order**. Every phase ends with a ✅ Definition of Done checklist — do not start the next phase until every box is verifiably green.

---

## §A — Orientation

### What Vaghty is (three sentences)

Vaghty gives independent service professionals (barbers, tattoo artists, makeup artists) a public booking page at `vaghty.com/username` with a live hour-by-hour calendar. Clients pick services, hold a slot for ~10 minutes, pay the full price upfront through an Iranian payment gateway, and both sides exchange phone numbers only after verified payment. Providers are approved by an admin, record outcomes (completed / no-show), and get paid out in batches; the platform monetizes via provider subscription, not a take rate.

### Document map — where truth lives

| Document | What it is authoritative for |
| --- | --- |
| `docs/vaghty.md` | Product spec: roles, end-to-end flow, business rules, no-show/fraud rules, MVP scope, security checklist |
| `docs/tech.md` | Stack rationale, project structure, **the complete API endpoint list**, queue strategy, cross-cutting concerns |
| `docs/entities/*` | **The authoritative database schema.** 16 entity files + shared enums + base entity + bigint transformer + the hand-written exclusion-constraint migration + DataSource config. Where this roadmap and those files could disagree, **the entity files win** (this roadmap has already been reconciled to them). |
| `docs/roadmap.md` (this file) | The build order, per-file instructions, repository method catalog, i18n design, error-code catalog, test matrices, Definitions of Done |

### How an AI agent must use this roadmap

1. **Phases are strictly ordered.** Each phase only depends on earlier phases. Never build ahead.
2. **Every phase lists the exact files to create/modify.** Create them at exactly those paths — the paths match the import statements inside `docs/entities/*` and the target tree in §D.
3. **Run the Definition of Done** at the end of each phase. These are commands and tests, not vibes. If one fails, fix it before moving on.
4. **Never invent user-facing strings.** Every error message comes from the §E catalog via the i18n system (Phase 3). Every SMS comes from the bilingual template registry (Phase 13). Adding a new message = adding it to both `en` and `fa` translation files in the same commit.
5. **Comment every file.** Each file starts with a short "why this exists" doc comment; every non-obvious block gets a comment explaining the *constraint or business rule* it implements (see §C conventions). The comments in `docs/entities/*` are the quality bar.
6. **Scope guardrail:** build V1 only. Do NOT build: search/directory, reviews/ratings, multi-staff, recurring bookings, push notifications, waitlists, provider analytics dashboards, subscription billing enforcement, automated refunds, split payments. If a task seems to require one of these — stop; it is out of scope (§J restates this).

---

## §B — Current State Audit (what already exists — do not rebuild it)

The repository is **not** empty. Phase-0 scaffolding is done and working. This section is the inventory plus a short list of gap-fixes to apply before Phase 1.

### B.1 Already done — verified inventory

| Area | Files | State |
| --- | --- | --- |
| Package manifest | `package.json`, `yarn.lock`, `.yarnrc.yml` | All runtime deps present: NestJS 10, Fastify (`@nestjs/platform-fastify`, `@fastify/helmet`, `@fastify/cors`, `@fastify/multipart`, `@fastify/static`), TypeORM + `pg` + `typeorm-naming-strategies`, `@nestjs/bullmq` + `bullmq` + `ioredis`, `@nestjs/throttler`, `@nestjs/swagger`, `@nestjs/jwt` + passport, `class-validator`/`class-transformer`, `joi`, `luxon`. Dev deps: jest, ts-jest, supertest, testcontainers (+ `@testcontainers/postgresql`), eslint/prettier/husky. **Yarn is the package manager** — never introduce npm/pnpm lockfiles. |
| Local infra | `docker-compose.yml` | `postgres:16-alpine` + `redis:7-alpine`, both healthchecked, named volumes; `api` service exists behind `--profile full` (not started by default). |
| Env | `.env`, `.env.example` | Complete for the original variable list (DB/Redis URLs, JWT, OTP, SMS/payment provider switches, currency, hold/cancel/booking/outcome windows, payout cron, throttle). Needs the additions in B.2. |
| Bootstrap | `src/main.ts` | Fastify adapter (`trustProxy: true`), helmet, CORS, multipart (5 MB, 1 file), global prefix `api`, URI versioning (default `1` → routes are `/api/v1/...`), global `ValidationPipe({ whitelist, forbidNonWhitelisted, transform })`, global `AllExceptionsFilter` + `LoggingInterceptor`, Swagger at `/api/docs` (dev only), `enableShutdownHooks()`, access-log `onResponse` hook. |
| Root module | `src/app.module.ts` | Global `ConfigModule` (typed factory + Joi validation, crashes on bad env), `TypeOrmModule.forRootAsync`, `PassportModule`, global `JwtModule`. |
| Config | `src/config/configuration.ts`, `src/config/validation.schema.ts` | Typed `Config` interface + Joi schema for every existing env var. |
| Common | `src/common/decorators/{current-user,roles}.decorator.ts`, `src/common/filters/all-exceptions.filter.ts`, `src/common/guards/{jwt-auth,roles}.guard.ts`, `src/common/interceptors/logging.interceptor.ts`, `src/common/interfaces/{error-response,payment-provider,sms-provider}.interface.ts` | Working baseline. The filter already maps Postgres `23P01 → 409 SLOT_UNAVAILABLE` but is **not i18n-aware** (rewritten in Phase 3). `PaymentProvider`/`SmsProvider` interfaces + DI tokens (`PAYMENT_PROVIDER`, `SMS_PROVIDER` symbols) match `docs/tech.md` and are kept as-is. |
| Database config | `src/database/data-source.ts` | Exists but **wrong** — glob-based entity discovery and no naming strategy. Replaced in B.2 (this is load-bearing). |
| Health | `src/health.controller.ts` | Minimal `{ status: 'ok' }` — upgraded to real checks in §G. |
| Schema samples | `docs/entities/*` (21 files) | The full, reviewed entity set. Phase 1 copies them into `src/` with three small approved additions. |
| Empty stub | `src/common/entities/` | Empty directory — Phase 1 fills it with `base.entity.ts`. |

**What is missing entirely** (and is exactly what this roadmap builds): entities in `src/`, migrations, 16 repository classes, i18n, the JWT passport *strategy* (the guard exists but there is no strategy class, so auth cannot work yet), `OwnershipGuard`, mock SMS/payment adapters, storage adapter, and all feature modules: `auth`, `clients`, `providers`, `availability`, `public`, `reservations`, `payments`, `payouts`, `notifications`, `admin`, `queue` — plus seeds, real tests, and CI.

### B.2 Gap-fixes to apply now (before Phase 1)

Do these as one commit: `chore: close scaffolding gaps before entity phase`.

#### B.2.1 Replace `src/database/data-source.ts`

The entity samples require `SnakeNamingStrategy`: their `@Check()` SQL strings reference snake_case column names (`"end_time" > "start_time"`) and their `@JoinColumn({ name: 'provider_id' })` declarations assume snake_case FKs. Glob discovery is also replaced with an explicit entity list — a new entity that isn't registered should fail at **compile time**, not silently vanish from migrations. Write exactly this (the entity imports will exist after Phase 1; that's fine — this file and Phase 1 land together if the compiler complains, or temporarily keep the entity array empty until Phase 1):

```ts
import 'reflect-metadata';
import { DataSource, DataSourceOptions } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import { entities } from './entities';

/**
 * Single source of truth for how the app AND the TypeORM CLI connect to
 * Postgres. Used by app.module.ts (spread into forRootAsync) and by the
 * migration scripts (-d dist/database/data-source.js).
 *
 * - SnakeNamingStrategy: entity properties are camelCase in TS, snake_case in
 *   SQL. Every raw SQL string in @Check()/migrations assumes this mapping.
 * - synchronize is ALWAYS false: migrations are the only way schema changes.
 */
export const dataSourceOptions: DataSourceOptions = {
  type: 'postgres',
  url: process.env.DATABASE_URL,
  entities,
  migrations: ['dist/database/migrations/*.js'],
  migrationsTableName: 'migrations',
  namingStrategy: new SnakeNamingStrategy(),
  synchronize: false,
  logging: process.env.NODE_ENV === 'development',
};

export const AppDataSource = new DataSource(dataSourceOptions);
```

Also create `src/database/entities.ts` now with `export const entities = [];` — Phase 1 replaces it with the explicit 16-entity list (adapted from `docs/entities/data-source.ts`). Keeping the list in its own file lets `data-source.ts` stay stable forever.

#### B.2.2 Switch the build to the Nest CLI (needed for i18n JSON assets)

The current scripts compile with bare `tsc`, which **does not copy non-TS assets** — and Phase 3 introduces `src/i18n/{en,fa}/*.json` translation files that must reach `dist/`. Update `package.json` scripts:

```jsonc
"build": "nest build",
"start": "node dist/main.js",
"start:dev": "nest start --watch",
"start:debug": "nest start --debug --watch",
"start:prod": "NODE_ENV=production node dist/main.js",
// migration scripts stay dist-based — run `yarn build` first:
"migration:generate": "typeorm migration:generate -d ./dist/database/data-source.js",
"migration:run": "typeorm migration:run -d ./dist/database/data-source.js",
"migration:revert": "typeorm migration:revert -d ./dist/database/data-source.js",
"seed:admin": "node dist/database/seeds/seed-admin.js",
"test:int": "jest --config ./test/jest-int.json --runInBand",
"test:e2e": "jest --config ./test/jest-e2e.json --runInBand"
```

And teach the Nest CLI to carry the translation files into `dist/` — `nest-cli.json`:

```jsonc
{
  "$schema": "https://json.schemastore.org/nest-cli",
  "collection": "@nestjs/schematics",
  "sourceRoot": "src",
  "compilerOptions": {
    "deleteOutDir": true,
    "assets": [{ "include": "i18n/**/*.json", "outDir": "dist" }],
    "watchAssets": true
  }
}
```

#### B.2.3 New environment variables

Add to `.env.example` (with these dev defaults), `.env`, `src/config/validation.schema.ts` (Joi), and `src/config/configuration.ts` (typed):

| Variable | Dev default | Why |
| --- | --- | --- |
| `DEFAULT_LANG` | `fa` | i18n fallback language. Iran-first product ⇒ Farsi is the fallback; English is fully supported via `Accept-Language`/`x-lang`/`?lang=`. |
| `OTP_PEPPER` | (random string, required) | Server-side secret mixed into the sha256 hash of OTP codes and refresh tokens. A DB leak alone must not yield usable codes. |
| `UPLOAD_DIR` | `./uploads` | Local-disk portfolio photo storage root (behind `StoragePort`, Phase 4). |
| `UPLOAD_MAX_PHOTOS` | `12` | Per-provider portfolio cap. |
| `PUBLIC_BASE_URL` | `http://localhost:3000` | Absolute base for photo URLs and the payment callback URL. |
| `ADMIN_SEED_PHONE` | `+989000000000` | Phone inserted into `admins` by the seed script (idempotent upsert). |
| `ADMIN_SEED_NAME` | `Vaghty Admin` | Display name for the seeded admin. |
| `FRONTEND_PAYMENT_SUCCESS_URL` | `http://localhost:5173/payment/success` | Where the payment callback redirects the browser after a verified payment. |
| `FRONTEND_PAYMENT_FAILURE_URL` | `http://localhost:5173/payment/failure` | Redirect target for failed/aborted payments. |
| `CORS_ORIGIN` | (empty in dev) | Already read by `main.ts` in production; add it to the Joi schema (`optional`) so it is documented and validated. |

Joi rules: `DEFAULT_LANG: Joi.string().valid('en','fa').default('fa')`, `OTP_PEPPER: Joi.string().min(16).required()`, numbers for the caps, `uri()` for the URLs. Extend the `Config` interface with matching typed sections (`i18n`, `uploads`, `frontend`, `adminSeed`).

#### B.2.4 Serve uploaded photos statically

In `src/main.ts`, register `@fastify/static` (already a dependency) after multipart:

```ts
import fastifyStatic from '@fastify/static';
import { join, isAbsolute } from 'node:path';

// Portfolio photos are stored on local disk (StoragePort's v1 adapter) and
// served as immutable static files. Filenames are UUIDs, so aggressive
// caching is safe — a "changed" photo is always a new file, never an
// overwrite of an existing URL.
const uploadDir = process.env.UPLOAD_DIR ?? './uploads';
await app.register(fastifyStatic, {
  root: isAbsolute(uploadDir) ? uploadDir : join(process.cwd(), uploadDir),
  prefix: '/uploads/',
  decorateReply: false,
  immutable: true,
  maxAge: '30d',
});
```

Create the directory at boot if missing (`mkdirSync(root, { recursive: true })`) and add `uploads/` to `.gitignore`.

#### B.2.5 Housekeeping

- `git add docs/entities/base.entity.ts` — git status shows it deleted while the file exists on disk; make sure the committed state matches the disk (all 21 sample files tracked).
- Delete the stale `dist/`, `tsconfig.tsbuildinfo`, `tsconfig.build.tsbuildinfo` from git if tracked; ensure `.gitignore` covers `dist/`, `*.tsbuildinfo`, `uploads/`, `.env`.
- Remove `p.txt` (a scratch copy of the prompt that produced this roadmap).

### ✅ §B Definition of Done

- [ ] `yarn build` succeeds via Nest CLI; `dist/database/data-source.js` exists
- [ ] `yarn start:dev` still boots; `GET /api/v1/health` → 200; `GET /api/docs` renders
- [ ] Boot **fails loudly** when `OTP_PEPPER` is missing (test by unsetting it)
- [ ] `docker compose up -d` → postgres + redis healthy
- [ ] `.env.example` documents every variable in B.2.3; Joi rejects invalid values

---
## §C — Global Conventions (apply to every file you write)

### C.1 Language, style, structure

- **TypeScript strict mode**, NestJS 10 on the **Fastify** adapter. No `any` without a justifying comment; no non-null assertions (`!`) in business logic.
- **Yarn only** for install/scripts. Node ≥ 20 LTS.
- **One class, one reason to change (SRP, enforced concretely):**
  - **Controllers** contain zero business logic: validate via DTO → delegate to one service method → return the service's result (often mapped through a response DTO). No repository, no `EntityManager`, no queue access in a controller — ever.
  - **Services** hold business rules and orchestration. They depend on **repositories and interfaces** (`PaymentProvider`, `SmsProvider`, `StoragePort`), never on TypeORM directly and never on concrete SDK classes.
  - **Repositories** (Phase 2) are the only classes allowed to touch `Repository<T>`/query builders/raw SQL.
  - Specialized logic gets its own class: slot math only in `AvailabilityCalculator`, status transitions only in `ReservationStateMachine`, gateway amount conversion only in `toGatewayAmount()`.
- **DI everything.** Concrete adapters are bound via custom providers: `{ provide: PAYMENT_PROVIDER, useClass: ZarinpalPaymentProvider }` selected by config. Swapping Zarinpal→Zibal or Kavenegar→SMS.ir must require zero changes outside the adapter binding.

### C.2 Time

- **Every timestamp is stored in UTC** (`timestamptz`). `WorkingHours.startTime`/`Exception.startTime` are `time` columns interpreted in the provider's timezone (**Asia/Tehran**, constant for V1).
- All timezone math via **luxon** (`DateTime`, `Interval`), never hand-rolled offsets. Iran is UTC+3:30 — the half-hour offset makes hand-rolled math a guaranteed bug.
- Conversion to Tehran-local happens only at the presentation edge: response DTOs where the spec requires it, and SMS template rendering. `Date.now()` is never called inside domain logic — `now` is always an injected parameter (this is what makes the availability calculator and the cancel-window checks unit-testable).

### C.3 Money

- **Integer Rial, always, everywhere inside the system.** Columns are `bigint` named `*Rial` with `bigintNumberTransformer`. No floats, no Toman in the database.
- The *only* place Toman may appear is the gateway edge: `toGatewayAmount(amountRial)` in the payments module converts based on `CURRENCY_UNIT` (`IRR` passes through; `TMN` divides by 10 with an integer-divisibility assertion). Every gateway call goes through it — the Zarinpal Rial/Toman confusion is a known silent **10× pricing bug** and has dedicated unit tests (Phase 12).

### C.4 IDs, error envelope, versioning, validation

- UUID v4 primary keys everywhere (from `BaseEntity`).
- **Error envelope** — every error response, no exceptions:
  ```jsonc
  { "error": { "code": "SLOT_UNAVAILABLE", "message": "این بازه زمانی دیگر در دسترس نیست.", "details": [] } }
  ```
  `code` is a stable machine-readable key from the §E catalog (frontends switch on it); `message` is human text **translated to the request's resolved language** (Phase 3); `details` appears only for `VALIDATION_ERROR` (array of per-field translated messages).
- **URI versioning**: every route lives under `/api/v1/...` (already configured; write controllers *without* a `v1` prefix — versioning adds it).
- **Validation**: global `I18nValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })` from Phase 3 onward. Every request body/query is a DTO class with `class-validator` decorators using `i18nValidationMessage(...)`. No untyped `@Body()`/`@Query()` anywhere.

### C.5 i18n rules (new — apply from Phase 3 onward)

- Supported languages: **`en` and `fa`**. Fallback: `fa` (config `DEFAULT_LANG`).
- **HTTP responses**: language resolved per request, in priority order: `?lang=` query → `x-lang` header → `Accept-Language` header → fallback. Resolution is handled by `nestjs-i18n` resolvers; handlers never parse headers themselves.
- **SMS**: language comes from the recipient's stored `preferredLang` column (Client/Provider entities, default `fa`), *not* from any request — SMS is sent asynchronously from queue processors with no request context.
- **Never hardcode a user-facing string.** Every error goes through a `DomainException` (Phase 3) carrying a §E catalog code; the exception filter translates it. Every SMS body comes from `src/i18n/{lang}/sms.json`. Log messages and code comments stay English (they are for developers).
- Adding any new message = same commit adds the key to **both** `en` and `fa` files. A unit test (Phase 3) asserts key-set equality between the two locales, so CI catches a missing translation.
- Persian text: use real Persian (not transliteration), Persian punctuation (`،` `؟`), and keep placeholders in `{curlyBraces}` untranslated.

### C.6 Repository rules (new — apply from Phase 2 onward)

- One `@Injectable()` repository class per entity, in the owning module's `repositories/` folder. **Composition, not inheritance**: inject `@InjectRepository(X) private readonly repo: Repository<X>` — TypeORM 0.3 deprecated custom repository inheritance.
- Method names state **intent**, not mechanics: `findApprovedByUsername()`, not `findOneWhere()`. No generic pass-through `find(options)` methods — that would just relocate the coupling.
- **Transactions**: mutating methods accept an optional trailing `em?: EntityManager`. Each repository has a private helper:
  ```ts
  /** Use the transaction's manager when one is passed, the default repo otherwise. */
  private scoped(em?: EntityManager): Repository<Reservation> {
    return em ? em.getRepository(Reservation) : this.repo;
  }
  ```
  Services orchestrate multi-repository transactions with `dataSource.transaction(async (em) => { ... })`, passing `em` down. Repositories never start transactions themselves (that's orchestration = service concern).
- Repositories return **entities or null/arrays** — never TypeORM internals (`InsertResult`, query builders) and never DTOs (mapping to DTOs is the service/controller edge's job).
- Cross-module data access goes through the owning module's exported repository (e.g. payments imports `ReservationRepository` via `ReservationsModule` exports) — never by re-registering someone else's entity in your own `forFeature`.

### C.7 Comments (the user's explicit requirement: best-in-class, always)

- **File header**: 2–6 line doc comment saying *why the file exists and what invariant it protects* — not what the code syntactically does. The entity samples in `docs/entities/*` are the exact quality bar; match them.
- **Block comments** on anything non-obvious: business rules ("client can cancel only ≥ 3h before start"), security decisions ("hashed so a DB leak can't be replayed"), concurrency reasoning ("the exclusion constraint is the backstop if two requests pass this check simultaneously"), and unit gotchas ("Rial in, Rial out — Toman conversion happens only in toGatewayAmount").
- Never write comments that restate the next line (`// increment attempts`), and never leave TODOs without a phase reference.

### C.8 DTO & Swagger conventions

- DTO files live in each module's `dto/` folder: `create-service.dto.ts`, `update-profile.dto.ts`, query DTOs as `list-reservations.query.ts`. Response shapes that need mapping get `*.response.ts` classes with `@ApiProperty` on every field.
- Every endpoint: `@ApiOperation({ summary })`, `@ApiBearerAuth()` where authed, and `@ApiErrorResponses(...codes)` (a helper decorator from Phase 3 that documents the §E envelope per code).
- Pagination: shared `PaginationQueryDto` (`page ≥ 1` default 1, `limit 1–100` default 20) and a `Paginated<T>` response wrapper `{ items, total, page, limit }` — defined once in `common/dto/`, reused everywhere a list is returned.
- **Phone-number exposure rule** (security-critical, from the product spec): response DTOs, not entities, are what gets serialized — and the counterpart phone number fields exist only on the DTOs used for `confirmed`-and-later reservation states. Grep-able rule: `phone` never appears in a `public/` module response DTO.

### C.9 Commits

Conventional commits, one phase = one or more commits (`feat(reservations): hold creation with exclusion-constraint backstop`). Run `yarn lint` + `yarn test` before every commit. Never commit `.env`, `uploads/`, or `dist/`.

---

## §D — Target File Tree (the complete final `src/`)

Every file this roadmap produces, annotated. Phases reference these exact paths. (Test files under `test/` are listed in §H.)

```
src/
├── main.ts                                  # Fastify bootstrap (§B done; Phase 3 swaps in I18nValidationPipe; §B.2.4 adds static uploads)
├── app.module.ts                            # Root module — gains I18nModule, ThrottlerModule, all feature modules as phases land
├── health.controller.ts                     # §G upgrades to real DB/Redis/queue checks
│
├── config/
│   ├── configuration.ts                     # Typed config factory (§B.2.3 extends)
│   └── validation.schema.ts                 # Joi env schema — boot crashes on invalid config (§B.2.3 extends)
│
├── common/
│   ├── entities/
│   │   └── base.entity.ts                   # UUID PK + createdAt/updatedAt — every entity extends this (Phase 1, from docs/entities)
│   ├── enums/
│   │   └── index.ts                         # Every enum in one place (Phase 1, from docs/entities/index.ts + additions)
│   ├── transformers/
│   │   └── bigint-number.transformer.ts     # Postgres bigint(string) ⇄ JS number for Rial columns (Phase 1)
│   ├── decorators/
│   │   ├── current-user.decorator.ts        # ✅ exists — @CurrentUser() → JWT payload from request
│   │   ├── roles.decorator.ts               # ✅ exists — @Roles('provider')
│   │   ├── check-ownership.decorator.ts     # Phase 4 — metadata for OwnershipGuard
│   │   └── api-error-responses.decorator.ts # Phase 3 — Swagger docs for §E error codes
│   ├── exceptions/
│   │   ├── domain.exception.ts              # Phase 3 — DomainException(code, status, i18nArgs)
│   │   └── error-codes.ts                   # Phase 3 — const object of every §E code + its HTTP status
│   ├── filters/
│   │   └── all-exceptions.filter.ts         # Phase 3 rewrite — i18n-aware, single envelope, 23P01 mapping by constraint name
│   ├── guards/
│   │   ├── jwt-auth.guard.ts                # ✅ exists
│   │   ├── roles.guard.ts                   # ✅ exists
│   │   └── ownership.guard.ts               # Phase 4 — generic owner check, attaches loaded entity to request
│   ├── strategies/
│   │   └── jwt.strategy.ts                  # Phase 4 — passport-jwt strategy (guard exists; this makes it work)
│   ├── interceptors/
│   │   └── logging.interceptor.ts           # ✅ exists — Phase 16 hardening adds redaction check
│   ├── interfaces/
│   │   ├── error-response.interface.ts      # ✅ exists — Phase 3 adds optional details[]
│   │   ├── payment-provider.interface.ts    # ✅ exists — PaymentProvider + PAYMENT_PROVIDER token
│   │   ├── sms-provider.interface.ts        # ✅ exists — SmsProvider + SMS_PROVIDER token
│   │   ├── storage.port.ts                  # Phase 4 — StoragePort + STORAGE_PORT token (photo storage abstraction)
│   │   └── jwt-payload.interface.ts         # Phase 4 — { sub, role, phone } shape used by strategy/guards/decorators
│   ├── dto/
│   │   ├── pagination.query.ts              # Phase 4 — shared PaginationQueryDto
│   │   └── paginated.response.ts            # Phase 4 — Paginated<T> wrapper
│   └── utils/
│       ├── phone.util.ts                    # Phase 4 — normalizeIranPhone() → E.164; toLocalIranFormat() for SMS adapters
│       ├── crypto.util.ts                   # Phase 4 — sha256WithPepper(), constant-time compare, token generation
│       └── interval.util.ts                 # Phase 8 — pure [start,end) interval subtract/merge helpers for slot math
│
├── i18n/                                    # Phase 3 — copied to dist/ by nest-cli assets
│   ├── en/{errors,validation,sms,common}.json
│   └── fa/{errors,validation,sms,common}.json
│
├── database/
│   ├── data-source.ts                       # §B.2.1 rewrite — SnakeNamingStrategy, explicit entities, dist migrations
│   ├── entities.ts                          # Phase 1 — the explicit 16-entity export list
│   ├── migrations/
│   │   ├── <ts>-InitialSchema.ts            # Phase 1 — generated from entities
│   │   └── <ts>-AddExclusionConstraints.ts  # Phase 1 — copied verbatim from docs/entities (the load-bearing one)
│   └── seeds/
│       └── seed-admin.ts                    # Phase 1 — idempotent admin upsert from ADMIN_SEED_PHONE/NAME
│
└── modules/
    ├── auth/                                # Phase 5
    │   ├── auth.module.ts                   # imports Otp/RefreshToken repos + clients/providers/admin modules' repos
    │   ├── auth.controller.ts               # POST otp/request, otp/verify, refresh, logout
    │   ├── auth.service.ts                  # OTP lifecycle, JWT issue, refresh rotation w/ family revoke
    │   ├── otp.service.ts                   # code generation/hash/verify/attempt-count (single responsibility)
    │   ├── dto/{request-otp,verify-otp,refresh-token}.dto.ts
    │   ├── entities/{otp-code,refresh-token}.entity.ts        # Phase 1
    │   └── repositories/{otp-code,refresh-token}.repository.ts # Phase 2
    │
    ├── clients/                             # Phase 6
    │   ├── clients.module.ts / clients.controller.ts / clients.service.ts
    │   ├── dto/{update-client,client.response,client-reservation.response}.ts
    │   ├── entities/client.entity.ts                          # Phase 1
    │   └── repositories/client.repository.ts                  # Phase 2
    │
    ├── providers/                           # Phase 7
    │   ├── providers.module.ts
    │   ├── providers.controller.ts          # /providers/me/* — profile, photos, services, working-hours, exceptions, reservations list
    │   ├── providers.service.ts             # profile + username rules
    │   ├── services.service.ts              # services CRUD (soft-delete)
    │   ├── working-hours.service.ts         # transactional bulk replace + conflict warnings
    │   ├── exceptions.service.ts            # one-off overrides
    │   ├── photos.service.ts                # multipart → StoragePort, magic-byte check, cap
    │   ├── dto/ (update-profile, set-username, create/update-service, put-working-hours, create-exception, provider.response, ...)
    │   ├── entities/{provider,provider-photo,service,working-hours,exception}.entity.ts   # Phase 1
    │   └── repositories/{provider,provider-photo,service,working-hours,exception}.repository.ts # Phase 2
    │
    ├── availability/                        # Phase 8
    │   ├── availability.module.ts
    │   ├── availability.service.ts          # repo-facing wrapper: computeDay / validateSlot / findNextAvailable
    │   └── availability.calculator.ts       # PURE slot math — zero Nest/TypeORM imports, exhaustively unit-tested
    │
    ├── public/                              # Phase 9
    │   ├── public.module.ts / public.controller.ts / public.service.ts
    │   └── dto/{public-provider.response,day-availability.response,next-available.response}.ts
    │
    ├── queue/                               # Phase 10
    │   ├── queue.module.ts                  # BullMQ registration (5 queues) + Redis connection
    │   ├── queue.constants.ts               # queue names + deterministic jobId builders
    │   ├── producers/{hold-expiry,sms,reminders,payment-verification,outcome-default}.producer.ts
    │   └── processors/{hold-expiry,sms,reminders,payment-verification,payouts,outcome-default}.processor.ts
    │
    ├── reservations/                        # Phase 11
    │   ├── reservations.module.ts / reservations.controller.ts
    │   ├── reservations.service.ts          # hold/confirm/cancel/reschedule/outcome/dispute orchestration
    │   ├── reservation-state.machine.ts     # the ONLY place status transitions happen
    │   ├── slot-lock.service.ts             # Redis SETNX hold locks (ephemeral layer)
    │   ├── dto/ (create-reservation, reschedule, record-outcome, dispute, reservation.response, ...)
    │   ├── entities/{reservation,reservation-line-item,dispute}.entity.ts  # Phase 1
    │   └── repositories/{reservation,reservation-line-item,dispute}.repository.ts # Phase 2
    │
    ├── payments/                            # Phase 12
    │   ├── payments.module.ts / payments.controller.ts
    │   ├── payments.service.ts              # session creation + verify/confirm orchestration (idempotent)
    │   ├── adapters/{zarinpal.provider.ts,mock-payment.provider.ts}   # mock built Phase 4, zarinpal Phase 12
    │   ├── currency.util.ts                 # toGatewayAmount() — the 10×-bug firewall
    │   ├── dto/{payment-callback.query.ts,payment.response.ts}
    │   ├── entities/payment.entity.ts       # Phase 1
    │   └── repositories/payment.repository.ts # Phase 2
    │
    ├── notifications/                       # Phase 13 (facade + entity from Phase 1/2; used via queue from Phase 10)
    │   ├── notifications.module.ts
    │   ├── notifications.service.ts         # enqueue-and-record facade every other module calls
    │   ├── sms-templates.ts                 # bilingual, typed template registry (template × lang × params)
    │   ├── adapters/{kavenegar.provider.ts,mock-sms.provider.ts}      # mock built Phase 4, kavenegar Phase 13
    │   ├── entities/notification.entity.ts  # Phase 1
    │   └── repositories/notification.repository.ts # Phase 2
    │
    ├── payouts/                             # Phase 14
    │   ├── payouts.module.ts / payouts.controller.ts   # provider-facing GET /providers/me/payouts
    │   ├── payouts.service.ts               # aggregation logic (dispute-aware), mark-paid
    │   ├── entities/{payout,payout-line-item}.entity.ts # Phase 1
    │   └── repositories/{payout,payout-line-item}.repository.ts # Phase 2
    │
    └── admin/                               # Phase 15 (payout admin endpoints land Phase 14)
        ├── admin.module.ts / admin.controller.ts / admin.service.ts
        ├── metrics.service.ts               # KPI SQL aggregates
        ├── dto/ (list queries, resolve-dispute.dto, metrics.response, ...)
        ├── entities/admin.entity.ts         # Phase 1
        └── repositories/admin.repository.ts # Phase 2
```

---
## §E — Error-Code Catalog (single source of truth for every error)

Every `DomainException` thrown anywhere in the app uses one of these codes. The `en`/`fa` columns are the **initial content of `src/i18n/en/errors.json` and `src/i18n/fa/errors.json`** (key = code). The filter (Phase 3) translates `errors.{CODE}` with the request's resolved language. Frontends switch on `code`; humans read `message`.

Adding a code later = add a row here **and** both JSON files **and** (if new) a constant in `common/exceptions/error-codes.ts`, same commit.

| Code | HTTP | Thrown when | `en` message | `fa` message |
| --- | --- | --- | --- | --- |
| `VALIDATION_ERROR` | 400 | Any DTO validation failure (details[] carries per-field messages) | The request contains invalid fields. | درخواست شامل مقادیر نامعتبر است. |
| `UNAUTHORIZED` | 401 | Missing/invalid/expired access token | Authentication is required. | برای دسترسی ابتدا وارد حساب خود شوید. |
| `OTP_INVALID` | 401 | Wrong OTP code submitted | The verification code is incorrect. | کد تأیید نادرست است. |
| `OTP_EXPIRED` | 401 | OTP past its TTL or already consumed | The verification code has expired. Request a new one. | کد تأیید منقضی شده است. کد جدیدی درخواست کنید. |
| `OTP_MAX_ATTEMPTS` | 401 | Too many wrong guesses for one code | Too many incorrect attempts. Request a new code. | تعداد تلاش‌های ناموفق بیش از حد مجاز است. کد جدیدی درخواست کنید. |
| `OTP_RATE_LIMITED` | 429 | Per-phone or per-IP OTP request cap hit | Too many code requests. Please try again later. | درخواست کد بیش از حد مجاز است. لطفاً بعداً دوباره تلاش کنید. |
| `OTP_COOLDOWN` | 429 | Requested a new OTP while the previous one for the same (phone, purpose) is still active (< `OTP_TTL_SECONDS` old) | A code was already sent. Please wait before requesting a new one. | کد قبلی هنوز معتبر است. لطفاً کمی صبر کنید و دوباره تلاش کنید. |
| `REFRESH_TOKEN_INVALID` | 401 | Unknown/expired/revoked refresh token (incl. reuse of a rotated token) | Your session is no longer valid. Please sign in again. | نشست شما دیگر معتبر نیست. لطفاً دوباره وارد شوید. |
| `FORBIDDEN` | 403 | Authenticated but wrong role for the route | You do not have permission to perform this action. | شما اجازه انجام این عملیات را ندارید. |
| `FORBIDDEN_NOT_OWNER` | 403 | OwnershipGuard: resource belongs to someone else | You can only access your own resources. | شما فقط به منابع خودتان دسترسی دارید. |
| `NOT_FOUND` | 404 | Generic resource-by-id miss | The requested resource was not found. | منبع درخواستی یافت نشد. |
| `PROVIDER_NOT_FOUND` | 404 | Unknown username, or provider not `approved` on public routes / hold creation | Provider not found. | ارائه‌دهنده‌ای با این مشخصات یافت نشد. |
| `USERNAME_TAKEN` | 409 | Username uniqueness violation on set | This username is already taken. | این نام کاربری قبلاً انتخاب شده است. |
| `USERNAME_RESERVED` | 422 | Username on the reserved-word blocklist | This username is not allowed. | این نام کاربری مجاز نیست. |
| `USERNAME_ALREADY_SET` | 409 | Attempt to change a username after it was set once | The username can only be set once. | نام کاربری فقط یک بار قابل تنظیم است. |
| `SERVICE_NOT_AVAILABLE` | 422 | A requested serviceId is inactive, missing, or belongs to another provider | One or more selected services are not available. | یک یا چند خدمت انتخاب‌شده در دسترس نیست. |
| `SLOT_UNAVAILABLE` | 409 | Slot fails availability validation, Redis lock not acquired, or Postgres 23P01 on `no_overlapping_reservations` | This time slot is no longer available. | این بازه زمانی دیگر در دسترس نیست. |
| `HOLD_EXPIRED` | 409 | Confirm/pay attempted on an expired hold | Your reservation hold has expired. Please pick a time again. | مهلت نگه‌داشتن نوبت شما به پایان رسیده است. لطفاً دوباره زمانی انتخاب کنید. |
| `INVALID_STATE_TRANSITION` | 409 | ReservationStateMachine rejects a transition | This action is not allowed in the reservation's current state. | این عملیات در وضعیت فعلی رزرو مجاز نیست. |
| `CANCEL_WINDOW_CLOSED` | 409 | Client cancel/reschedule inside `CANCEL_WINDOW_MINUTES` | It is too close to the appointment time to cancel or reschedule. | به زمان نوبت نزدیک است؛ امکان لغو یا جابه‌جایی وجود ندارد. |
| `RESCHEDULE_PRICE_MISMATCH` | 409 | Reschedule where the new total ≠ the already-paid amount | The rescheduled booking must match the amount already paid. | مبلغ رزرو جدید باید با مبلغ پرداخت‌شده برابر باشد. |
| `OUTCOME_TOO_EARLY` | 409 | Outcome recorded before `endTime` has passed | The appointment has not ended yet. | زمان نوبت هنوز به پایان نرسیده است. |
| `OUTCOME_WINDOW_CLOSED` | 409 | Outcome recorded after `OUTCOME_WINDOW_HOURS` past `endTime` | The window for recording this outcome has closed. | مهلت ثبت نتیجه این نوبت به پایان رسیده است. |
| `DISPUTE_ALREADY_EXISTS` | 409 | Second dispute on the same reservation | A dispute has already been filed for this reservation. | برای این رزرو قبلاً اعتراض ثبت شده است. |
| `DISPUTE_NOT_ALLOWED` | 409 | Dispute on a reservation not in `no_show_client` | A dispute cannot be filed for this reservation. | امکان ثبت اعتراض برای این رزرو وجود ندارد. |
| `PAYMENT_VERIFY_FAILED` | 409 | Gateway verify hard-failed (non-transient decline) | The payment could not be verified. | تأیید پرداخت ناموفق بود. |
| `PHOTO_LIMIT_REACHED` | 422 | Upload beyond `UPLOAD_MAX_PHOTOS` | You have reached the maximum number of photos. | به حداکثر تعداد عکس مجاز رسیده‌اید. |
| `INVALID_FILE_TYPE` | 422 | Magic-byte check fails (not jpeg/png/webp) | Only JPEG, PNG, or WebP images are allowed. | فقط تصاویر JPEG، PNG یا WebP مجاز است. |
| `FILE_TOO_LARGE` | 413 | Upload exceeds the 5 MB multipart limit | The file is larger than the 5 MB limit. | حجم فایل بیش از حد مجاز (۵ مگابایت) است. |
| `EXCEPTION_IN_PAST` | 422 | Availability exception created for a past date | A schedule override cannot be created in the past. | امکان ثبت استثنا برای تاریخ گذشته وجود ندارد. |
| `WORKING_HOURS_OVERLAP` | 422 | Overlapping ranges in a working-hours PUT (app check or 23P01 on `no_overlapping_working_hours`) | Working-hour ranges must not overlap. | بازه‌های ساعت کاری نباید هم‌پوشانی داشته باشند. |
| `DATE_OUT_OF_RANGE` | 422 | Availability/booking date in the past or beyond `MAX_BOOKING_HORIZON_DAYS` | The requested date is outside the booking window. | تاریخ درخواستی خارج از بازه مجاز رزرو است. |
| `TOO_MANY_REQUESTS` | 429 | Generic throttler limit (non-OTP routes) | Too many requests. Please try again later. | تعداد درخواست‌ها بیش از حد مجاز است. لطفاً بعداً تلاش کنید. |
| `INTERNAL_SERVER_ERROR` | 500 | Anything unhandled (full detail logged, never leaked) | An unexpected error occurred. Please try again. | خطای غیرمنتظره‌ای رخ داد. لطفاً دوباره تلاش کنید. |

**Filter mapping rules (implemented in Phase 3):** Postgres error `23P01` is mapped **by constraint name**: `no_overlapping_reservations` → `SLOT_UNAVAILABLE`, `no_overlapping_working_hours` → `WORKING_HOURS_OVERLAP`. TypeORM `EntityNotFoundError` → `NOT_FOUND`. Unique-violation `23505` on the provider-username index → `USERNAME_TAKEN`. Any *other* `23505` maps to `INTERNAL_SERVER_ERROR` (logged in full): a user-reachable unique violation that isn't the username means an application-level check is missing and must be fixed, not papered over with a friendly message.

---
## §F — Implementation Phases

---

## Phase 1 — Database Foundation (entities, migrations, seed)

**Goal:** the complete schema lives in `src/`, migrations run from an empty database, the two exclusion constraints are proven by tests, and an admin is seeded. `synchronize: false` forever — every schema change is a migration.

### 1.1 Copy the 21 sample files into `src/` (exact mapping)

The samples were written with relative imports that assume this exact layout — copy each file to its target and the imports resolve without edits:

| From `docs/entities/` | To `src/` |
| --- | --- |
| `base.entity.ts` | `common/entities/base.entity.ts` |
| `index.ts` (the enums) | `common/enums/index.ts` |
| `bigint-number.transformer.ts` | `common/transformers/bigint-number.transformer.ts` |
| `client.entity.ts` | `modules/clients/entities/client.entity.ts` |
| `provider.entity.ts` | `modules/providers/entities/provider.entity.ts` |
| `provider-photo.entity.ts` | `modules/providers/entities/provider-photo.entity.ts` |
| `service.entity.ts` | `modules/providers/entities/service.entity.ts` |
| `working-hours.entity.ts` | `modules/providers/entities/working-hours.entity.ts` |
| `exception.entity.ts` | `modules/providers/entities/exception.entity.ts` |
| `reservation.entity.ts` | `modules/reservations/entities/reservation.entity.ts` |
| `reservation-line-item.entity.ts` | `modules/reservations/entities/reservation-line-item.entity.ts` |
| `dispute.entity.ts` | `modules/reservations/entities/dispute.entity.ts` |
| `payment.entity.ts` | `modules/payments/entities/payment.entity.ts` |
| `payout.entity.ts` | `modules/payouts/entities/payout.entity.ts` |
| `payout-line-item.entity.ts` | `modules/payouts/entities/payout-line-item.entity.ts` |
| `notification.entity.ts` | `modules/notifications/entities/notification.entity.ts` |
| `otp-code.entity.ts` | `modules/auth/entities/otp-code.entity.ts` |
| `refresh-token.entity.ts` | `modules/auth/entities/refresh-token.entity.ts` |
| `admin.entity.ts` | `modules/admin/entities/admin.entity.ts` |
| `1700000000000-AddExclusionConstraints.ts` | `database/migrations/1700000000000-AddExclusionConstraints.ts` (verbatim — see 1.3) |
| `data-source.ts` | **Do not copy.** §B.2.1 already wrote the app version; only lift its explicit entity list into `src/database/entities.ts` (next step). |

Design facts these entities encode (already decided — do not "fix" them):

- **OTP codes are a Postgres table** (`otp_codes`: hashed code, attempts, consumedAt) — not Redis. Redis holds only rate-limit counters (Phase 5).
- **`Dispute` is its own table**, unique per reservation, with `resolution: upheld | overturned` — not columns on Reservation.
- **`WorkingHours` allows N rows per provider+day** (zero rows = closed that day; a lunch break = two rows). There is deliberately no `isClosed` flag, and the `no_overlapping_working_hours` exclusion constraint keeps rows from contradicting each other.
- **Money columns are always Rial** (`priceRial`, `amountRial`, `bigint` + transformer).
- **Snapshots**: `ReservationLineItem` copies name/duration/price at booking; historical reservations are immune to later service edits. `Service` rows are soft-deleted (`active=false`), never removed.
- **Deletion policy**: financial/audit rows (`Reservation`, `Payment`, `Payout`, `Dispute`) are `RESTRICT`; provider-owned config (`photos`, `working_hours`, `exceptions`) cascades; `RefreshToken` cascades (disposable session artifact). This is intentional per-table reasoning, not inconsistency.
- The `Exception` entity is availability-domain "exception" (day off / custom block), **not** a JS error type. When both meanings appear in one file, alias the import: `import { Exception as AvailabilityException } from '...'`.

### 1.2 Three approved additions (make them while copying, so the initial migration is generated once)

1. **`preferredLang` on `Client` and `Provider`** — drives SMS language (HTTP language comes from the request; SMS has no request context):

```ts
// In common/enums/index.ts:
export enum Language {
  EN = 'en',
  FA = 'fa',
}

// On Client and Provider entities:
/**
 * Language for SMS and other out-of-band messages sent to this user.
 * HTTP responses use the per-request resolved language instead — this
 * column exists because queue processors have no request to resolve from.
 */
@Column({ type: 'enum', enum: Language, default: Language.FA })
preferredLang: Language;
```

2. **Extend `NotificationTemplate`** in `common/enums/index.ts` with the product flows the base enum is missing:

```ts
export enum NotificationTemplate {
  OTP_CODE = 'otp_code',
  RESERVATION_CONFIRMED = 'reservation_confirmed',
  RESERVATION_CANCELLED = 'reservation_cancelled',
  REMINDER_24H = 'reminder_24h',
  REMINDER_2H = 'reminder_2h',
  PAYOUT_SENT = 'payout_sent',
  // Additions — needed by admin approval (Phase 15), outcome recording
  // (Phase 11) and the paid-but-hold-expired edge case (Phase 12):
  PROVIDER_APPROVED = 'provider_approved',
  NO_SHOW_RECORDED = 'no_show_recorded',
  PAYMENT_ISSUE_APOLOGY = 'payment_issue_apology',
}
```

3. **`gatewayVerificationRef` on `Payment`** — Zarinpal has *two* identifiers: the pre-payment `Authority` (stored in `gatewayReference`, unique, used for verify calls and callback idempotency) and the post-verify `ref_id` (the receipt number the user sees on their bank statement). Auditing disputes without the receipt number is painful, so store both:

```ts
/**
 * The gateway's post-verification receipt id (Zarinpal ref_id). Set in the
 * same transaction that marks the payment succeeded. gatewayReference above
 * remains the pre-payment Authority used for verify + idempotency.
 */
@Column({ type: 'varchar', length: 100, nullable: true })
gatewayVerificationRef: string | null;
```

### 1.3 `src/database/entities.ts` + migrations

`entities.ts`: the explicit array from `docs/entities/data-source.ts` (all 16 classes), imported from their new `src/modules/**` paths. Comment it the same way the sample does — the explicit list is what makes a forgotten entity a compile error.

Then, in order:

1. `yarn build && yarn migration:generate src/database/migrations/InitialSchema` — generates all tables/enums/FKs/indexes/checks from the entities. **Read the generated SQL before committing**: verify snake_case names, all 16 tables, the `@Check` constraints present, and no `DROP` statements (an empty DB generate should be pure `CREATE`).
2. Copy `1700000000000-AddExclusionConstraints.ts` verbatim. Its timestamp (1700000000000) is older than your generated migration's timestamp, which would make TypeORM run it *first* and fail — **rename the file and class timestamp to now + 1 minute** so it runs *after* `InitialSchema`. Contents stay byte-identical: `btree_gist` extension, the custom `timerange` type, `no_overlapping_reservations` (provider + tstzrange overlap, WHERE status IN held/confirmed), `no_overlapping_working_hours`.
3. `yarn migration:run` against the compose Postgres. Then `yarn migration:revert` twice to prove both `down()` paths, then run again.

### 1.4 Seed script — `src/database/seeds/seed-admin.ts`

A standalone script (run via `yarn seed:admin`) that initializes `AppDataSource`, then upserts `admins` by phone from `ADMIN_SEED_PHONE`/`ADMIN_SEED_NAME` (E.164-normalized), and exits 0. Idempotent: running it twice yields one row. Log what happened (`created` vs `already exists`) — this script is also your smoke test that the data source config works outside Nest.

### 1.5 Constraint verification tests — write them NOW, not in the test phase

`test/db/exclusion-constraint.spec.ts` (jest + testcontainers Postgres, run migrations in `beforeAll`):

- Insert a `held` reservation 10:00–11:00 for provider A → inserting an overlapping `held` **and** an overlapping `confirmed` row for A both throw Postgres error `23P01`.
- An overlapping row with status `cancelled_client` **succeeds** (the WHERE clause exempts terminal states).
- An **adjacent** row 11:00–12:00 succeeds — `tstzrange` defaults to half-open `[)`, so touching endpoints don't overlap. Assert this explicitly; the whole slot model assumes `[)`.
- Same overlap for provider B succeeds (constraint is per-provider).
- `working_hours`: two overlapping ranges for the same provider+day throw `23P01`; same ranges on different days succeed; adjacent ranges (13:00–15:00 after 09:00–13:00) succeed.

### ✅ Phase 1 Definition of Done

- [ ] `yarn migration:run` from an empty DB succeeds; revert × N cleanly unwinds; re-run succeeds
- [ ] `\d reservations` in psql shows `no_overlapping_reservations`; `\d working_hours` shows `no_overlapping_working_hours`
- [ ] Exclusion-constraint spec passes all cases in 1.5
- [ ] `yarn seed:admin` idempotently creates the admin
- [ ] `grep -r "synchronize: true" src/` returns nothing
- [ ] App still boots with the full entity list registered

---

## Phase 2 — Repositories (one per entity, the only TypeORM-touching layer)

**Goal:** all 16 repository classes exist with the exact methods below, each module wires `TypeOrmModule.forFeature([...])` + exports its repositories, and services built in later phases never import TypeORM.

### 2.1 The pattern (write this one in full first — it is the template for all 16)

`src/modules/clients/repositories/client.repository.ts`:

```ts
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Client } from '../entities/client.entity';
import { Language } from '../../../common/enums';

/**
 * The ONLY class allowed to touch TypeORM for the clients table. Services
 * depend on these intent-named methods, never on Repository<Client> — which
 * keeps query details swappable and makes services trivially unit-testable
 * with a plain object mock.
 *
 * Transaction rule: mutating methods accept an optional EntityManager so a
 * service can compose several repositories inside one
 * dataSource.transaction(async (em) => ...). Repositories never BEGIN/COMMIT
 * themselves — orchestration is a service concern.
 */
@Injectable()
export class ClientRepository {
  constructor(
    @InjectRepository(Client) private readonly repo: Repository<Client>,
  ) {}

  /** Transaction-aware accessor: the em's repo inside a transaction, the default repo otherwise. */
  private scoped(em?: EntityManager): Repository<Client> {
    return em ? em.getRepository(Client) : this.repo;
  }

  findById(id: string): Promise<Client | null> {
    return this.repo.findOne({ where: { id } });
  }

  /** phone must already be E.164-normalized (common/utils/phone.util.ts) — enforced by callers. */
  findByPhone(phone: string): Promise<Client | null> {
    return this.repo.findOne({ where: { phone } });
  }

  /** First-OTP-verification signup path: creates the row with the verified timestamp in one write. */
  createVerified(phone: string, preferredLang: Language, em?: EntityManager): Promise<Client> {
    const client = this.scoped(em).create({
      phone,
      preferredLang,
      phoneVerifiedAt: new Date(),
    });
    return this.scoped(em).save(client);
  }

  async updateProfile(
    id: string,
    patch: Partial<Pick<Client, 'name' | 'preferredLang'>>,
  ): Promise<Client> {
    await this.repo.update({ id }, patch);
    return this.repo.findOneOrFail({ where: { id } });
  }
}
```

Register per module (example `clients.module.ts`):

```ts
@Module({
  imports: [TypeOrmModule.forFeature([Client])],
  providers: [ClientRepository],
  exports: [ClientRepository], // other modules import ClientsModule, never re-register the entity
})
export class ClientsModule {}
```

In Phase 2, create every module file with **only** `forFeature` + repositories (controllers/services come in their own phases). This makes the repository layer compilable and testable immediately.

### 2.2 Full repository method catalog

Implement exactly these (signatures abridged to essentials; all mutators take trailing `em?: EntityManager`). Where a method's SQL is non-obvious it is spelled out.

**`ClientRepository`** (clients) — as above: `findById`, `findByPhone`, `createVerified`, `updateProfile`.

**`ProviderRepository`** (providers)
- `findById(id)`, `findByPhone(phone)`, `findByUsername(username)`
- `findApprovedByUsername(username)` — `WHERE username = $1 AND status = 'approved'`; the public module and hold creation use ONLY this variant, so pending/suspended providers are invisible by construction
- `findByIdWithProfile(id)` — relations: `photos` (ordered by `sortOrder`), used by `/providers/me`
- `existsByUsername(username): Promise<boolean>` — cheap `EXISTS` for the pre-insert check (the unique index remains the real guarantee)
- `createVerified(phone, preferredLang, em?)` — status defaults `pending`; `displayName` starts as the phone's last 4 digits placeholder (profile completion overwrites it)
- `updateProfile(id, patch: Partial<Pick<Provider,'displayName'|'category'|'bio'|'address'|'preferredLang'>>)`
- `setUsername(id, username, em?)` — plain update; the service enforces set-once + blocklist before calling
- `updateStatus(id, status, em?)` — used by admin approve/suspend
- `findPagedByStatus(status, page, limit): Promise<[Provider[], number]>` — admin review queue

**`ProviderPhotoRepository`** (providers)
- `listByProvider(providerId)` — ordered by `sortOrder ASC`
- `countByProvider(providerId)` — for the `UPLOAD_MAX_PHOTOS` cap
- `nextSortOrder(providerId)` — `COALESCE(MAX(sort_order)+1, 0)`
- `insert(data, em?)`, `findOwned(photoId, providerId)`, `remove(photoId, em?)`

**`ServiceRepository`** (providers)
- `listByProvider(providerId, opts?: { activeOnly?: boolean })`
- `findOwned(id, providerId)` — id + providerId in the WHERE; ownership enforced by the query, not by a later comparison
- `findActiveOwnedByIds(ids: string[], providerId)` — hold creation: returns rows only if **every** id is active and owned; the service compares `result.length === ids.length` and throws `SERVICE_NOT_AVAILABLE` otherwise
- `insert(data, em?)`, `update(id, patch, em?)`
- `deactivate(id, em?)` — sets `active = false`; **there is no delete method on purpose** (line-item history references services forever)

**`WorkingHoursRepository`** (providers)
- `listByProvider(providerId)` — ordered `(dayOfWeek, startTime)`
- `listByProviderAndDay(providerId, dayOfWeek)`
- `replaceAllForProvider(providerId, rows, em)` — `em` **required**, not optional: delete-all + insert-all is only correct inside the transaction the service opens; make the signature force it

**`ExceptionRepository`** (providers)
- `listUpcoming(providerId, fromDate)` — `date >= $2` ordered by date
- `listByDate(providerId, isoDate)` — availability computation input
- `insert(data, em?)`, `findOwned(id, providerId)`, `remove(id, em?)`

**`ReservationRepository`** (reservations)
- `findById(id)`, `findByIdWithDetails(id)` — relations: `lineItems`, `payment`, `dispute`, `provider`, `client` (the detail endpoint + ownership guard entity)
- `lockById(id, em)` — `findOne` with `{ lock: { mode: 'pessimistic_write' } }`; **every status-mutating flow loads through this inside its transaction** so hold-expiry jobs and payment callbacks can't interleave
- `insertHold(data, em)` — inserts the `held` row (with `holdExpiresAt`, snapshot totals). The caller catches Postgres `23P01` from this call — that is the race-condition backstop working as designed, translated to `SLOT_UNAVAILABLE` by the filter
- `save(reservation, em?)` — persists state-machine output (status, cancelledBy/At, outcomeRecordedAt)
- `findManyOverlapping(providerId, startUtc, endUtc, statuses = [held, confirmed])` — `tstzrange` overlap via `start_time < $end AND end_time > $start`; availability input + working-hours-change warnings
- `listForProviderCalendar(providerId, { from, to, status?, page, limit })`
- `listForClient(clientId, { status?, page, limit })` — ordered `startTime DESC`, relations `provider`, `lineItems`
- `findPayableInPeriod(periodStartIso, periodEndIso)` — the payout aggregation query, spelled out because it encodes the product's money rules:
  ```sql
  SELECT r.* FROM reservations r
  LEFT JOIN disputes d ON d.reservation_id = r.id
  WHERE r.status IN ('completed', 'no_show_client')   -- provider keeps 100% on client no-show (core guarantee)
    AND r.end_time >= $1 AND r.end_time < $2
    AND NOT EXISTS (SELECT 1 FROM payout_line_items pli WHERE pli.reservation_id = r.id)  -- never pay twice
    AND (d.id IS NULL OR (d.status = 'resolved' AND d.resolution = 'upheld'))
    -- open disputes wait for the next run; overturned disputes are excluded forever (manual refund path)
  ORDER BY r.provider_id, r.end_time
  ```
- `getMetrics({ from, to })` — one grouped query returning counts by status + bookings created; Phase 15 shapes it into the KPI response

**`ReservationLineItemRepository`** (reservations)
- `insertMany(items, em)` — always transactional with the hold insert
- `listByReservation(reservationId)`

**`DisputeRepository`** (reservations)
- `findByReservationId(reservationId)`
- `insert(data, em?)` — unique index on reservationId is the second line of defense behind `DISPUTE_ALREADY_EXISTS`
- `listOpenPaged(page, limit)` — relations: reservation → provider/client/payment (admin needs full context)
- `resolve(id, resolution, adminId, em?)` — sets `status='resolved'`, `resolution`, `resolvedByAdminId`, `resolvedAt`

**`PaymentRepository`** (payments)
- `findById(id)`, `findByReservationId(reservationId)`
- `findByGatewayReference(authority)` — the callback's idempotency lookup
- `insertForReservation(data, em?)` — one payment row per reservation (unique index)
- `updateForRetriedSession(id, newAuthority, em?)` — a failed attempt reuses the row with a fresh Authority (per the entity's design comment)
- `markSucceeded(id, verificationRef, em)` — sets `status='succeeded'`, `gatewayVerificationRef`, `verifiedAt`; `em` required (always part of the confirm transaction)
- `markFailed(id, em?)`
- `getSuccessRate({ from, to })` — for admin metrics

**`PayoutRepository`** (payouts)
- `findByIdWithLineItems(id)`
- `findByProviderAndPeriod(providerId, periodStart, periodEnd)` — idempotency check for the aggregation run
- `listByProviderPaged(providerId, page, limit)`
- `listByPeriod(periodStart, periodEnd, status?)` — admin preview
- `insertWithLineItems(payout, items, em)` — one transaction: payout + its line items + denormalized `totalAmountRial`
- `markPaid(id, em?)` — sets `status='paid'`, `paidAt`; no-op (return current row) if already paid

**`PayoutLineItemRepository`** (payouts)
- `existsForReservation(reservationId)`, `listByPayout(payoutId)`
(inserts happen through `PayoutRepository.insertWithLineItems` — line items never exist without their payout)

**`NotificationRepository`** (notifications)
- `insertPending(data, em?)` — returns the row whose id becomes the SMS job's deterministic jobId
- `markSent(id)`, `markFailed(id)`
- `listByRecipientPaged(recipientType, recipientId, page, limit)`

**`OtpCodeRepository`** (auth)
- `findActive(phone, purpose, now)` — `consumed_at IS NULL AND expires_at > $now`, newest first
- `insert(data, em?)`
- `invalidateActive(phone, purpose, em?)` — marks previous active codes consumed; requesting a new code kills the old one (single-active-code policy)
- `incrementAttempts(id)` — atomic `SET attempts = attempts + 1 RETURNING attempts` (two parallel wrong guesses must both count)
- `markConsumed(id, em?)`
- `countRequestsSince(phone, since)` — per-phone rate limiting straight off the table (`created_at >= since`)

**`RefreshTokenRepository`** (auth)
- `findValidByHash(tokenHash, now)` — `revoked_at IS NULL AND expires_at > $now`
- `findByHash(tokenHash)` — includes revoked; needed to *detect* reuse of a rotated token
- `insertFor(subjectType, subjectId, tokenHash, expiresAt, em?)` — populates exactly the one FK column matching subjectType (the DB CHECK enforces it)
- `revoke(id, em?)`
- `revokeAllForSubject(subjectType, subjectId, em?)` — the "rotated token reused → kill the whole family" hammer, and logout-everywhere

**`AdminRepository`** (admin)
- `findActiveByPhone(phone)` — the auth gate: OTP with role=admin only proceeds if this returns a row
- `findById(id)`

### ✅ Phase 2 Definition of Done

- [ ] 16 repository classes at the §D paths; every module file exists with `forFeature` + providers + exports
- [ ] `grep -rn "getRepository\|createQueryBuilder\|InjectRepository" src/modules --include="*.service.ts"` returns nothing (and stays that way through every later phase)
- [ ] App boots with all modules imported in `app.module.ts`
- [ ] Smoke integration spec: `ClientRepository.createVerified` + `findByPhone` round-trips against testcontainers Postgres; `ReservationRepository.insertHold` + `findManyOverlapping` agree with each other

---
## Phase 3 — i18n & Error Infrastructure (English + Farsi from the first endpoint)

**Goal:** every user-facing string the API will ever emit flows through one translation system; the error envelope is final; validation errors are localized. This lands **before** any feature endpoint so no hardcoded message ever exists to clean up.

### 3.1 Install & register

```bash
yarn add nestjs-i18n
```

In `app.module.ts`:

```ts
import { AcceptLanguageResolver, HeaderResolver, I18nModule, QueryResolver } from 'nestjs-i18n';
import { join } from 'node:path';

I18nModule.forRootAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    fallbackLanguage: config.get('i18n.defaultLang', 'fa'),
    loaderOptions: {
      // __dirname is dist/ at runtime — nest-cli assets (§B.2.2) copies the JSON there.
      path: join(__dirname, 'i18n'),
      watch: config.get('app.isDev'),
    },
  }),
  resolvers: [
    // Priority order — first match wins:
    new QueryResolver(['lang']),      // ?lang=en — explicit, easiest to test
    new HeaderResolver(['x-lang']),   // set by our own frontend
    AcceptLanguageResolver,           // browser default
  ],
}),
```

### 3.2 Translation files — `src/i18n/{en,fa}/`

Four namespaces per language. Initial content:

- `errors.json` — one key per §E catalog code, values from the §E table. Flat keys: `{ "SLOT_UNAVAILABLE": "...", ... }`.
- `validation.json` — reusable field-rule messages with placeholders: `required`, `string`, `phone` ("must be a valid Iranian phone number" / «شماره موبایل معتبر نیست»), `minLength`/`maxLength` (`{constraints.0}`), `positiveInt`, `isoDate`, `futureDate`, `enum`. DTOs reference these — never inline text.
- `sms.json` — one key per `NotificationTemplate` value; full message bodies with `{placeholders}`. Farsi copy is the primary copy (write it first, English mirrors it). Example — `fa/sms.json`:
  ```jsonc
  {
    "otp_code": "کد تأیید وقتی: {code}",
    "reservation_confirmed": "رزرو شما برای {providerName} در {time} تأیید شد. تلفن: {counterpartPhone}",
    "reservation_cancelled": "رزرو {time} لغو شد. {detail}",
    "reminder_24h": "یادآوری: فردا ساعت {time} نوبت دارید ({providerName}).",
    "reminder_2h": "یادآوری: امروز ساعت {time} نوبت دارید ({providerName}).",
    "payout_sent": "تسویه دوره {periodStart} تا {periodEnd} به مبلغ {amount} ریال انجام شد.",
    "provider_approved": "پروفایل شما تأیید شد! صفحه شما فعال است: {profileUrl}",
    "no_show_recorded": "برای رزرو {time} عدم حضور ثبت شد. در صورت اعتراض از داشبورد اقدام کنید.",
    "payment_issue_apology": "پرداخت شما دریافت شد اما رزرو به مشکل خورد. تیم پشتیبانی به‌زودی با شما تماس می‌گیرد."
  }
  ```
  All times rendered **Tehran-local** by the caller before templating (Phase 13's renderer does this — templates only ever see final strings).
- `common.json` — small shared strings (e.g. `rebookFree` used inside cancellation SMS detail).

**Parity test** (write now): a jest spec that loads both locale directories and asserts the *key sets are identical* per namespace, and that every `{placeholder}` appearing in `en` also appears in `fa` and vice versa. This makes "forgot the Farsi translation" a CI failure, not a production surprise.

### 3.3 `DomainException` + error codes

`src/common/exceptions/error-codes.ts` — every §E code as a const object + union type:

```ts
/** Single source of truth for machine-readable error codes (§E of the roadmap). */
export const ErrorCodes = {
  VALIDATION_ERROR: { status: 400 },
  UNAUTHORIZED: { status: 401 },
  OTP_INVALID: { status: 401 },
  // ... every §E row ...
  INTERNAL_SERVER_ERROR: { status: 500 },
} as const;

export type ErrorCode = keyof typeof ErrorCodes;
```

`src/common/exceptions/domain.exception.ts`:

```ts
import { HttpException } from '@nestjs/common';
import { ErrorCode, ErrorCodes } from './error-codes';

/**
 * The only exception business code is allowed to throw for expected failures.
 * Carries a stable code (what frontends switch on) and optional i18n args
 * (interpolated into the translated message, e.g. { minutes: 180 }).
 * The message text itself lives ONLY in i18n/{lang}/errors.json — throwing
 * code never contains user-facing English or Farsi.
 */
export class DomainException extends HttpException {
  constructor(
    public readonly code: ErrorCode,
    public readonly args?: Record<string, string | number>,
  ) {
    super({ code, args }, ErrorCodes[code].status);
  }
}
```

Usage everywhere later: `throw new DomainException('CANCEL_WINDOW_CLOSED', { minutes: windowMinutes })`.

### 3.4 Rewrite `AllExceptionsFilter` (replaces the existing file)

Behavior contract — implement exactly, keep the existing class name/registration:

1. Resolve language: `I18nContext.current(host)?.lang ?? DEFAULT_LANG` (works because the filter runs inside the i18n middleware scope; no constructor injection needed).
2. **`DomainException`** → status from the code; body `{ error: { code, message: i18n.t('errors.' + code, { lang, args }) } }`.
3. **`I18nValidationException`** (thrown by the pipe in 3.5) → 400, code `VALIDATION_ERROR`, `message` = translated generic line, `details` = the per-field translated messages array.
4. **Postgres `23P01`** → by `exception.constraint`: `no_overlapping_reservations` → `SLOT_UNAVAILABLE` (409); `no_overlapping_working_hours` → `WORKING_HOURS_OVERLAP` (422). This mapping is critical: the constraint firing under a booking race is an *expected, graceful* outcome, never a 500.
5. **Postgres `23505`** → username index → `USERNAME_TAKEN` (409); anything else → log + `INTERNAL_SERVER_ERROR`.
6. **TypeORM `EntityNotFoundError`** → `NOT_FOUND` (404).
7. **Other `HttpException`** (thrown by Nest guards etc.) → map status → nearest catalog code (401 → `UNAUTHORIZED`, 403 → `FORBIDDEN`, 404 → `NOT_FOUND`, 429 → `TOO_MANY_REQUESTS`), translated message.
8. **Everything else** → 500 `INTERNAL_SERVER_ERROR`; log the full exception + stack + request id; the response body carries only the generic translated message — internals never leak.

Unit-test the filter directly with mocked hosts: one test per branch above, plus "fa is the default when no language headers are present" and "`?lang=en` flips the message to English".

### 3.5 Validation pipe & DTO messages

In `main.ts`, replace the plain `ValidationPipe` with:

```ts
import { I18nValidationPipe } from 'nestjs-i18n';

app.useGlobalPipes(
  new I18nValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
);
```

(Do **not** also register `I18nValidationExceptionFilter` — our own filter owns the envelope, branch 3.4.3.)

DTO decorators from now on always carry a message key:

```ts
import { i18nValidationMessage as t } from 'nestjs-i18n';

@IsString({ message: t('validation.string') })
@Length(3, 30, { message: t('validation.length') })
username: string;
```

### 3.6 `@ApiErrorResponses(...)` Swagger helper

`src/common/decorators/api-error-responses.decorator.ts`: an `applyDecorators` helper that, given catalog codes, emits `@ApiResponse` entries grouped by status with the envelope schema and the codes listed in the description. Every controller method from Phase 5 onward declares its failure modes: `@ApiErrorResponses('SLOT_UNAVAILABLE', 'HOLD_EXPIRED', 'UNAUTHORIZED')`.

### ✅ Phase 3 Definition of Done

- [ ] `GET /api/v1/health` with `Accept-Language: en` vs no header: force an error (hit an unknown route) → same `code`, English vs Farsi `message`
- [ ] Locale parity spec green (identical key sets + placeholder sets across en/fa, all four namespaces)
- [ ] Filter unit tests cover every branch in 3.4, including both 23P01 constraint names
- [ ] A DTO validation failure returns `VALIDATION_ERROR` with translated `details[]` in both languages
- [ ] `grep -rn "throw new BadRequestException\|throw new ConflictException" src/modules` → nothing (DomainException only in business code)

---

## Phase 4 — Common Infrastructure Completion (auth plumbing, guards, utils, mocks, storage)

**Goal:** every cross-cutting piece the feature modules need exists and is unit-tested, and the app runs fully with mock adapters — no external accounts needed for anything until real gateway/SMS integration (Phases 12–13).

### 4.1 JWT strategy — `src/common/strategies/jwt.strategy.ts`

The `JwtAuthGuard` exists but no strategy is registered, so auth currently cannot work. Standard `passport-jwt` strategy: bearer extraction, `JWT_ACCESS_SECRET`, and `validate(payload)` returning the typed payload.

`src/common/interfaces/jwt-payload.interface.ts`:

```ts
/** Shape signed into every access token and attached to request.user. */
export interface JwtPayload {
  sub: string;                                  // Client/Provider/Admin row id
  role: 'client' | 'provider' | 'admin';        // drives RolesGuard
  phone: string;                                // E.164 — convenience for logging/SMS, never displayed cross-party
}
```

Register the strategy in a small `CommonAuthModule` (or directly in `AuthModule` in Phase 5 — either is fine; keep it in one place).

### 4.2 `OwnershipGuard` + `@CheckOwnership()` — `src/common/guards/ownership.guard.ts`

Generic guard parameterized via reflector metadata:

```ts
@CheckOwnership({
  entity: Reservation,
  // Who counts as an owner, per role. The guard checks the field matching
  // request.user.role — a client owns via clientId, a provider via providerId.
  ownerFields: { client: 'clientId', provider: 'providerId' },
  param: 'id',           // route param holding the resource id
})
```

Behavior: load the row by primary key via the request-scoped `EntityManager`(`DataSource`) — the guard is the one sanctioned exception to "only repositories touch TypeORM," because it must stay generic across entities; 404 `NOT_FOUND` if absent; compare the owner field for the caller's role (admin always passes); 403 `FORBIDDEN_NOT_OWNER` on mismatch; on success attach the loaded entity to `request.ownedResource` so the handler/service doesn't re-fetch. Unit-test: owner passes, other-user 403, missing row 404, admin bypass, role without a mapped field → 403.

### 4.3 Utils (all pure, all exhaustively unit-tested)

**`common/utils/phone.util.ts`**
- `normalizeIranPhone(input: string): string` — accepts `0912...`, `912...`, `98912...`, `+98912...`, `0098912...`, with spaces/dashes/Persian digits (`۰۹۱۲...`) tolerated; returns E.164 `+98912...`; throws `DomainException('VALIDATION_ERROR')`-compatible error for non-Iranian/invalid input. **Persian-digit normalization matters** — real users paste them.
- `toLocalIranFormat(e164: string): string` — `+98912...` → `0912...` (Kavenegar's expected format; used only inside SMS adapters).
- Test matrix: every accepted form → same E.164; garbage, short, non-Iranian country codes → reject.

**`common/utils/crypto.util.ts`**
- `hashWithPepper(value: string): string` — sha256(value + OTP_PEPPER) hex; used for OTP codes AND refresh tokens (same threat model: DB leak must not yield usable secrets).
- `constantTimeEquals(a, b)` — `crypto.timingSafeEqual` wrapper (length-safe).
- `generateOtpCode(length)` — `crypto.randomInt` digits, never `Math.random`.
- `generateRefreshToken()` — 48 random bytes, base64url.

**`common/dto/pagination.query.ts` + `paginated.response.ts`** — per §C.8, with i18n validation messages.

### 4.4 Mock adapters (bound now; real ones swap in later with zero call-site changes)

- `modules/notifications/adapters/mock-sms.provider.ts` — implements `SmsProvider`; logs `[MOCK SMS to +98…]: <rendered text>` at `log` level. The OTP E2E flow reads the code from these logs in dev.
- `modules/payments/adapters/mock-payment.provider.ts` — implements `PaymentProvider`; `createSession` returns `{ authority: 'MOCK-' + uuid, redirectUrl: PUBLIC_BASE_URL + '/api/v1/payments/callback/mock?Authority=...&Status=OK' }` so the full checkout loop is drivable in tests by just following the redirect; `verify` succeeds for authorities it issued (in-memory set), with test hooks to force `{ ok: false, transient: true }` and hard failures.
- Bindings (in the payments/notifications modules once they exist; for now a `MocksModule` is acceptable):
  ```ts
  { provide: SMS_PROVIDER, useClass: config.sms.provider === 'kavenegar' ? KavenegarSmsProvider : MockSmsProvider }
  ```
  — selected once at module wiring, driven by `SMS_PROVIDER`/`PAYMENT_PROVIDER` env.

### 4.5 `StoragePort` — `src/common/interfaces/storage.port.ts`

```ts
/**
 * Abstraction over photo storage so local disk (v1) can become S3-compatible
 * object storage later without touching photos.service or the controller.
 */
export interface StoragePort {
  /** Persists the buffer, returns a public URL path (e.g. /uploads/{providerId}/{uuid}.webp). */
  save(input: { buffer: Buffer; providerId: string; ext: 'jpg' | 'png' | 'webp' }): Promise<{ url: string }>;
  remove(url: string): Promise<void>;
}
export const STORAGE_PORT = Symbol('STORAGE_PORT');
```

`LocalDiskStorage` implementation: writes under `UPLOAD_DIR/{providerId}/{uuid}.{ext}` (creates dirs), URL = `/uploads/...` (served by §B.2.4); `remove` unlinks, tolerating already-gone files (idempotent). Path-traversal safety: the filename is always a server-generated UUID — client-supplied names are never used.

### ✅ Phase 4 Definition of Done

- [ ] Phone util: full matrix green, incl. Persian digits
- [ ] Crypto util: hash stable across restarts w/ same pepper, different with different pepper; OTP codes uniform-length digits
- [ ] OwnershipGuard unit tests: all five cases in 4.2
- [ ] JWT strategy: a hand-signed token authenticates against a protected dummy route; wrong secret/expired → 401 `UNAUTHORIZED` envelope
- [ ] App boots with mocks bound; no Kavenegar/Zarinpal keys anywhere in dev config

---
## Phase 5 — Auth Module (OTP + JWT for all three roles)

**Goal:** passwordless OTP login working end-to-end with the mock SMS provider for client, provider, and admin; refresh rotation with family revocation; rate limits that make the OTP endpoint useless for SMS-bombing.

### 5.1 Endpoints

| Method | Path | Body → Result | Notes |
| --- | --- | --- | --- |
| POST | `/v1/auth/otp/request` | `{ phone, role: 'client'\|'provider'\|'admin' }` → `{ expiresInSeconds }` | Throttled per-IP (throttler) AND per-phone (5.3). Same 200 shape whether or not the phone exists — no account enumeration. |
| POST | `/v1/auth/otp/verify` | `{ phone, role, code }` → `{ accessToken, refreshToken, profileComplete: boolean, role }` | Creates the Client/Provider row on first verification. `profileComplete` tells the frontend to route providers into onboarding (false until displayName + username + ≥1 service + ≥1 working-hours row exist). |
| POST | `/v1/auth/refresh` | `{ refreshToken }` → new `{ accessToken, refreshToken }` | Rotation: old token revoked, new pair issued, reuse detection (5.4). |
| POST | `/v1/auth/logout` | `{ refreshToken }` → 204 | Revokes that refresh token. Access token simply expires (15 min TTL). |

### 5.2 OTP flow — `otp.service.ts` (single responsibility: codes only)

**Request:**
1. `normalizeIranPhone(phone)`.
2. Resend cooldown: `findActive(phone, purpose, now)` → a row exists (still unconsumed and under `OTP_TTL_SECONDS` old) → `DomainException('OTP_COOLDOWN')`. This is what makes "only one new code every 2 minutes" real — the cooldown window is exactly the TTL, so a code can only be replaced once it has expired.
3. Per-phone limit: `OtpCodeRepository.countRequestsSince(phone, now − 1h)` ≥ `THROTTLE_OTP_PER_PHONE_PER_HOUR` → `DomainException('OTP_RATE_LIMITED')`. (Counted from the table — no Redis needed for this; the rows are already there.)
4. `role='admin'` → `AdminRepository.findActiveByPhone` must return a row; **if not, return the same success response without sending anything** (no admin-phone oracle).
5. Generate code (`OTP_LENGTH` digits), `insert({ phone, purpose, codeHash: hashWithPepper(code), expiresAt: now + OTP_TTL_SECONDS })`.
6. Send via `NotificationsService.sendOtp(phone, code, lang)` — the facade enqueues through the SMS path once the queue exists (Phase 10); until then it calls the mock provider inline behind the same signature, so **call sites never change**. `lang` = request-resolved language (this is pre-signup; there's no stored preference yet).

All three steps 2, 3, and 5 run inside one transaction serialized by a per-phone Postgres advisory lock (`pg_advisory_xact_lock(hashtext(phone))`) — see `otp.service.ts`'s `issue()` doc comment for why (closes a real concurrency race, not a theoretical one).

**Verify:**
1. Normalize; `findActive(phone, purpose, now)` → none → `OTP_EXPIRED`.
2. `incrementAttempts` first, then compare — a failed compare must always cost an attempt even if the caller disconnects.
3. `constantTimeEquals(hashWithPepper(code), row.codeHash)` — match → `markConsumed`, succeed regardless of attempt count (continue to 5.4). A consumed code can never verify again (replay-proof).
4. Mismatch → if this was the `OTP_MAX_ATTEMPTS`-th wrong guess (`attempts >= OTP_MAX_ATTEMPTS`), `markConsumed` in the same call → `OTP_MAX_ATTEMPTS` (a correct code can never be submitted for this row again). Otherwise → `OTP_INVALID`, code stays live for another try.

### 5.3 Rate limiting (defense in depth — spec §12)

- `ThrottlerModule` global with a high default; `@Throttle()` override on `/auth/otp/*`: `THROTTLE_OTP_PER_IP_PER_HOUR` per IP (Fastify `trustProxy` is already on, so the real client IP is used behind the reverse proxy).
- Per-phone limiting is 5.2-step-2 (DB-counted) — two independent layers, so neither a botnet with many IPs nor one IP cycling phones gets free SMS.
- Throttler rejections surface as `OTP_RATE_LIMITED` / `TOO_MANY_REQUESTS` through the filter (map `ThrottlerException` explicitly on the OTP routes).

### 5.4 Sessions — `auth.service.ts`

- **On successful verify:** find-or-create the subject row (`createVerified(phone, requestLang)` for client/provider — the request's resolved language becomes the initial `preferredLang`; admin must already exist). Sign the access JWT (`JwtPayload`, 15 min). Generate a refresh token, store `hashWithPepper(token)` via `insertFor(...)` (30 d), return the raw token once.
- **Refresh:** `findByHash(hash)`. Unknown → `REFRESH_TOKEN_INVALID`. **Known but revoked → reuse of a rotated token: someone replayed it — `revokeAllForSubject(...)` and 401** (the family-kill rule). Valid → revoke old, issue new pair (rotation), all inside one transaction.
- Providers are created with `status='pending'`: they can use every `/providers/me/*` route to build their profile, but stay invisible on `/public/*` until admin approval (enforced structurally in Phase 9 by `findApprovedByUsername`).

### ✅ Phase 5 Definition of Done

- [ ] Full happy path with mock SMS: request (code in logs) → verify → JWT works on a guarded route; runs for all three roles
- [ ] Wrong code ×`OTP_MAX_ATTEMPTS` locks the code (a correct code on that same attempt still succeeds); expired code rejected; replay of a consumed code rejected; requesting a new code while the previous one is still active is rejected with `OTP_COOLDOWN`
- [ ] Refresh rotation works; reusing a rotated token revokes the whole family (subsequent valid token also 401s)
- [ ] Supertest loop: 6th OTP request for one phone within an hour → 429 `OTP_RATE_LIMITED`; 21st from one IP → 429
- [ ] `/auth/otp/request` responds identically for existing/non-existing phones and for non-admin phones with `role=admin`

---

## Phase 6 — Clients Module

**Goal:** the small client-facing surface. Deliberately thin — one controller, one service.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/v1/clients/me` | `{ id, phone, name, preferredLang, createdAt }` |
| PATCH | `/v1/clients/me` | Update `name` (optional, ≤120 chars) and/or `preferredLang` (`en\|fa`) — changing it switches future SMS language |
| GET | `/v1/clients/me/reservations?status=&page=&limit=` | Paginated history via `ReservationRepository.listForClient`, newest first |

**The contact-exchange rule lives in the response DTO** (`client-reservation.response.ts`): it includes provider `displayName`/`username`/`address` always, but the mapper sets `providerPhone` **only when** `status ∈ {confirmed, completed, no_show_client, no_show_provider}` — never for `held` or cancelled states. This mapper is reused by the reservation detail endpoint in Phase 11, so the rule exists in exactly one place. All routes `@Roles('client')`.

Note: this endpoint lists reservations before Phase 11 exists to create them — fine; it returns an empty list until then. Building it now completes the module while it is open on the workbench.

### ✅ Phase 6 Definition of Done

- [ ] Provider token on `/clients/me` → 403 `FORBIDDEN`
- [ ] DTO-mapper unit test: `held`/`cancelled_*` payloads contain no `providerPhone`; `confirmed`+ do
- [ ] PATCH validates lang against the enum with a translated validation error

---

## Phase 7 — Providers Module (self-service: profile, photos, services, hours, exceptions)

**Goal:** a provider can build a complete, bookable profile. All routes `@Roles('provider')` under `/v1/providers/me/...`; ownership is inherent (everything keys off `request.user.sub`), so `OwnershipGuard` is only needed where an `:id` could belong to someone else (`photos/:photoId`, `services/:id`, `exceptions/:id` — enforced via `findOwned(id, providerId)` repository queries instead of the guard; both are acceptable, pick the repo-query style here since the queries exist anyway).

### 7.1 Profile & username — `providers.service.ts`

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/v1/providers/me` | Full own profile incl. photos (sorted), `status`, `subscriptionStatus`, `profileComplete` |
| PATCH | `/v1/providers/me` | Update `displayName`, `category` (enum), `bio` (≤2000), `address`, `preferredLang`. **`username` is NOT in this DTO.** |
| POST | `/v1/providers/me/username` | `{ username }` — set-once. Rules: lowercase `^[a-z0-9_]{3,30}$` (DTO regex), blocklist (`admin`, `api`, `www`, `support`, `vaghty`, `auth`, `public`, `payments`, `health`, `docs`, `me`, `app`…) → `USERNAME_RESERVED`; already set → `USERNAME_ALREADY_SET`; taken (via `existsByUsername`, unique index as backstop → filter maps 23505) → `USERNAME_TAKEN`. |

Set-once rationale (comment it in code): the username is a public URL that providers print on Instagram bios and business cards — silently changing it breaks every link in the wild. V1 changes go through the admin by hand.

### 7.2 Photos — `photos.service.ts`

| Method | Path | Behavior |
| --- | --- | --- |
| POST | `/v1/providers/me/photos` | Multipart upload (one file). Pipeline: count < `UPLOAD_MAX_PHOTOS` else `PHOTO_LIMIT_REACHED` → read buffer (multipart already caps at 5 MB; oversize → `FILE_TOO_LARGE`) → **magic-byte sniff** (`ffd8` jpeg / `8950` png / `RIFF....WEBP`) — extension and Content-Type are attacker-controlled, bytes are not; mismatch → `INVALID_FILE_TYPE` → `StoragePort.save` → insert row with `nextSortOrder`. Returns the photo row. |
| DELETE | `/v1/providers/me/photos/:photoId` | `findOwned` (404 if not yours) → delete row → `StoragePort.remove` (row first: a dangling file is harmless, a dangling DB URL is a broken image). |

### 7.3 Services — `services.service.ts`

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/v1/providers/me/services` | Own services, active and inactive (the owner sees everything; the public sees only active) |
| POST | `/v1/providers/me/services` | `{ name (≤120), durationMin, priceRial }` — server-side bounds regardless of DTO: `5 ≤ durationMin ≤ 480`, integer; `priceRial ≥ 0`, integer (spec §12: no absurd values) |
| PATCH | `/v1/providers/me/services/:id` | Same validation; edits **never** touch historical reservations (line-item snapshots guarantee it — comment this at the call site) |
| DELETE | `/v1/providers/me/services/:id` | `deactivate` — soft only. Route returns 204; the row stays forever. |

### 7.4 Working hours — `working-hours.service.ts`

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/v1/providers/me/working-hours` | All rows grouped by `dayOfWeek` 0–6 (0=Sunday, per the entity comment) |
| PUT | `/v1/providers/me/working-hours` | **Bulk replace of the entire weekly template.** Body: `{ ranges: [{ dayOfWeek: 0-6, startTime: 'HH:mm', endTime: 'HH:mm' }, ...] }` — a day may appear 0..N times (0 rows = closed; two rows = split day / lunch break). |

PUT algorithm (all inside one `dataSource.transaction`):
1. Validate each range: `startTime < endTime`, valid `HH:mm`, `dayOfWeek` 0–6.
2. Validate no two ranges for the same day overlap (sort by start, adjacent-pair check) → `WORKING_HOURS_OVERLAP`. The DB exclusion constraint is the backstop; checking first gives a clean error instead of a rolled-back insert.
3. `WorkingHoursRepository.replaceAllForProvider(providerId, rows, em)` — delete + insert atomically; a crash mid-way must never leave a half-replaced week.
4. Compute **warnings** (do not block — real providers change hours; existing paid bookings stand, per the product decision): `ReservationRepository.findManyOverlapping` for future `confirmed` reservations, filter those no longer inside any new range for their weekday, return `warnings: [{ reservationId, startTime }]` in the response so the UI can surface them.

### 7.5 Exceptions (one-off overrides) — `exceptions.service.ts`

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/v1/providers/me/exceptions` | Upcoming only (`date ≥ today` Tehran) |
| POST | `/v1/providers/me/exceptions` | `{ date, type: 'day_off'\|'custom_block', startTime?, endTime?, note? }`. `day_off` ⇒ times must be null; `custom_block` ⇒ both times required, `start < end`. Past dates (Tehran-local "today" comparison, not UTC — comment why: a Tehran evening is already "tomorrow" in UTC) → `EXCEPTION_IN_PAST`. Same non-blocking `warnings` for conflicting confirmed bookings as 7.4. |
| DELETE | `/v1/providers/me/exceptions/:id` | `findOwned` → remove |

### 7.6 Reservation calendar (read-only here; mutations are Phase 11)

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/v1/providers/me/reservations?from=&to=&status=&page=&limit=` | `listForProviderCalendar`. Response DTO applies the same contact-exchange rule as Phase 6 (client phone only for `confirmed`+ states) via a shared mapper. |

(`GET /v1/providers/me/payouts` belongs to this URL family but ships with the payouts module — Phase 14.)

### ✅ Phase 7 Definition of Done

- [ ] Every route rejects a client JWT (403) and a foreign provider's resource ids (404)
- [ ] Username: set-once enforced; blocklist enforced; duplicate → `USERNAME_TAKEN` even under concurrent set (unique index test)
- [ ] Photo upload rejects: renamed `.exe` (magic bytes), 6 MB file, 13th photo; accepts jpeg/png/webp; files land under `UPLOAD_DIR/{providerId}/` and are served at `/uploads/...`
- [ ] Working-hours PUT: overlapping ranges → 422 before touching the DB; kill-mid-transaction test leaves the old template fully intact; split-day (2 ranges) round-trips
- [ ] Service "delete" leaves the row (`active=false`) and existing line-item references intact

---

## Phase 8 — Availability Module (the slot math — highest-risk logic in the app)

**Goal:** a pure, exhaustively-tested calculator, wrapped by a thin service. The calculator has **zero** Nest/TypeORM imports — plain data in, plain data out. This isolation is deliberate: this is the logic that, if wrong, silently sells slots that don't exist or hides slots that do.

### 8.1 `common/utils/interval.util.ts` (pure helpers, built first)

`Interval = { start: DateTime; end: DateTime }` (luxon, UTC), **half-open `[start, end)`** everywhere — matching the DB's `tstzrange` default, so app math and constraint math can never disagree at boundaries. Functions: `subtract(base: Interval[], cut: Interval[]): Interval[]`, `mergeOverlapping(list)`, `containsInterval(container[], candidate)`, `firstFitting(free[], durationMin, notBefore)`. Unit-test each with edge/touching/contained/spanning cases.

### 8.2 `availability.calculator.ts`

```ts
export interface ComputeDayInput {
  /** Calendar date being viewed, YYYY-MM-DD, interpreted in the provider's timezone (Asia/Tehran). */
  date: string;
  /** Weekly template rows for ALL days (calculator picks the matching weekday; 0=Sunday). */
  weeklyRanges: { dayOfWeek: number; startTime: string; endTime: string }[];
  /** Exceptions whose `date` equals the input date. */
  exceptions: { startTime: string | null; endTime: string | null; type: 'day_off' | 'custom_block' }[];
  /** held + confirmed reservations overlapping the day, as UTC instants. */
  reservations: { startUtc: Date; endUtc: Date }[];
  bufferMin: number;       // cleanup gap appended after each reservation
  minLeadMin: number;      // nothing bookable sooner than now + this
  horizonDays: number;     // nothing bookable after today + this
  nowUtc: Date;            // ALWAYS injected — Date.now() inside = untestable
}

export interface DayAvailability {
  open: UtcInterval[];   // template minus day-offs/custom blocks (what the calendar renders as the workday)
  busy: UtcInterval[];   // reservations + buffers, merged, clipped to open
  free: UtcInterval[];   // open − busy − lead-time cutoff; [) semantics
}
```

Algorithm (each step is a pure function call, in this order):
1. Resolve the weekday of `date` **in Asia/Tehran** and collect its template ranges; convert each `HH:mm` to a UTC interval on that date via luxon `Asia/Tehran` zone math (never numeric ±3:30 — comment this).
2. Exceptions: any `day_off` ⇒ `open = []`, done. Each `custom_block` subtracts its range from `open`.
3. `busy` = merge(reservations, each end-extended by `bufferMin`), clipped to `open`. Reservations spanning midnight clip to the queried day's portion.
4. `free` = `open − busy`, then subtract `[−∞, nowUtc + minLeadMin)`.
5. If `date` (Tehran) > today (Tehran) + `horizonDays` ⇒ `free = []` (open/busy still returned so the UI can show *why* it's not bookable).

`validateSlot(input, startUtc, durationMin): boolean` — recompute the day, check `[start, start+duration)` fits inside one `free` interval. This is the application-level check; the DB exclusion constraint stays the last line of defense under races.

`findNextAvailable(fetchDayInputs, durationMin, fromUtc)` — scan day by day from `fromUtc` to the horizon; return the first free-interval start fitting the duration, else `null`.

### 8.3 `availability.service.ts`

Thin wrapper owning the repository fetches: gets working hours (`WorkingHoursRepository.listByProvider`), exceptions (`ExceptionRepository.listByDate`), reservations (`ReservationRepository.findManyOverlapping` for the day ± 1 day to catch midnight-spanners), config values, calls the calculator. Exposes `computeDay(providerId, date)`, `validateSlot(providerId, startUtc, durationMin)`, `findNextAvailable(providerId, durationMin)`. Rejects dates in the past or beyond horizon with `DATE_OUT_OF_RANGE`.

### 8.4 Unit-test matrix (ALL of these, against the pure calculator)

- [ ] Plain day, one template range, no bookings → one free block = the whole range
- [ ] Day with zero template rows → everything empty (closed)
- [ ] Split day (09–13, 15–20) → two free blocks; a duration spanning the 13–15 gap → `validateSlot` false
- [ ] `day_off` exception kills an otherwise open day
- [ ] `custom_block` splits a single range into two
- [ ] Reservation + buffer: back-to-back booking blocked with `bufferMin=15`, allowed with `0`
- [ ] Slot exactly filling a free interval → allowed (the `[)` boundary case); ending 1 min past closing → rejected
- [ ] Lead time hides the next N minutes only; horizon: `today+horizon` bookable, `+horizon+1` not
- [ ] **Tehran offset**: a 20:00 Tehran booking on date D is stored as 16:30 UTC — assert exact UTC instants (the +3:30 half-hour offset is itself the test)
- [ ] Reservation spanning midnight appears (clipped) in both days' `busy`
- [ ] `findNextAvailable` skips a fully-booked today and lands on tomorrow's opening; returns null when horizon-bound

### ✅ Phase 8 Definition of Done

- [ ] `grep -n "from '@nestjs\|from 'typeorm" src/modules/availability/availability.calculator.ts src/common/utils/interval.util.ts` → nothing
- [ ] 100% branch coverage on calculator + interval utils (enforce in jest config)
- [ ] Full 8.4 matrix green

---

## Phase 9 — Public Module (no auth — powers `vaghty.com/:username`)

**Goal:** the three public read endpoints, safe to scrape, leaking nothing.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/v1/public/providers/:username` | Via `findApprovedByUsername` **only** → pending/suspended/unknown are an identical 404 `PROVIDER_NOT_FOUND` (no status oracle). Returns: username, displayName, category, bio, address, photos (sorted URLs), **active** services (id, name, durationMin, priceRial). **No phone, no status, no subscription fields** — enforced by the response DTO having no such properties. |
| GET | `/v1/public/providers/:username/availability?date=YYYY-MM-DD` | Validates date format + `DATE_OUT_OF_RANGE`; returns `{ date, open[], busy[], free[] }` as UTC ISO instants (frontend renders Tehran-local). Backed by `AvailabilityService.computeDay`. Held reservations count as busy — a slot in someone's checkout is not offerable. |
| GET | `/v1/public/providers/:username/next-available?durationMin=` | `{ startTime } \| { startTime: null }` via `findNextAvailable`. `durationMin` validated 5–480. |

Rules:
- **Profile response cached 60 s** (in-memory `Map` with expiry is fine for one instance; keyed by username; invalidated on admin suspend — Phase 15 calls `PublicCacheService.invalidate(username)`). **Availability is never cached** — staleness here = booking collisions and support tickets.
- Light throttling on all three (e.g. 60/min/IP) — public scraping surface.
- These endpoints power Instagram-bio links; keep the profile payload complete enough for a rich link preview (the SSR frontend consumes exactly this).

### ✅ Phase 9 Definition of Done

- [ ] Pending → 404; after admin approval (Phase 15 E2E revisits) → 200; suspended → 404 again
- [ ] `JSON.stringify` of every public response asserted to not contain `phone` (a literal test, per spec §12)
- [ ] Availability output matches the Phase 8 calculator for a seeded fixture (template + exception + reservation)
- [ ] Inactive services absent from the profile payload

---
## Phase 10 — Queue Module (BullMQ: everything slow, delayed, or repeated)

**Goal:** five queues registered, typed producer services other modules depend on (never raw BullMQ), idempotent processors. Redis connection from `REDIS_URL` via `@nestjs/bullmq`'s `forRootAsync`.

### 10.1 `queue.constants.ts` — names and deterministic job ids

```ts
export const QUEUES = {
  HOLD_EXPIRY: 'hold-expiry',
  SMS: 'sms-notifications',
  REMINDERS: 'reminders',
  PAYMENT_VERIFICATION: 'payment-verification',
  PAYOUTS: 'payouts',
  OUTCOME_DEFAULT: 'outcome-default',
} as const;

/**
 * Deterministic jobIds are the dedupe/cancellation mechanism:
 * - adding the same id twice is a no-op (BullMQ dedupes) → double-enqueue safe
 * - reminders can be REMOVED by id when a reservation is cancelled
 */
export const jobIds = {
  holdExpiry: (reservationId: string) => `hold:${reservationId}`,
  reminder: (reservationId: string, kind: 't24' | 't2') => `rem:${reservationId}:${kind}`,
  smsForNotification: (notificationId: string) => `sms:${notificationId}`,
  outcomeDefault: (reservationId: string) => `outcome:${reservationId}`,
  paymentVerify: (paymentId: string) => `payverify:${paymentId}`,
};
```

### 10.2 Producers (thin, typed, injectable)

One class per queue in `producers/`: `HoldExpiryProducer.schedule(reservationId, delayMs)`, `.cancel(reservationId)`; `RemindersProducer.scheduleBoth(reservationId, startTimeUtc)` (computes T-24h/T-2h delays, **skips any reminder whose fire time is already past** — a booking made 90 min ahead gets no T-2h job for a time in the past), `.cancelBoth(reservationId)`; `SmsProducer.enqueue(notificationId)`; `PaymentVerificationProducer.scheduleRetry(paymentId)`; `OutcomeDefaultProducer.schedule(reservationId, endTimeUtc)`. Producers only add/remove jobs — no business logic.

### 10.3 Processors — behavior contracts (every one checks current DB state first; jobs are at-least-once, state is truth)

| Queue | Payload | Processor behavior | Options |
| --- | --- | --- | --- |
| `hold-expiry` | `{ reservationId }` | In one transaction: `lockById`; **if still `held`** → state machine `held → cancelled_client` (`cancelledBy=client`, i.e. the hold lapsed), release the Redis slot lock. Any other status → no-op (payment won the race — the normal case). | delay = `HOLD_TTL_SECONDS`·1000, jobId `hold:{id}` |
| `sms-notifications` | `{ notificationId }` | Load Notification row; already `sent` → no-op. Render via the bilingual registry (Phase 13) with the recipient's `preferredLang`; call `SmsProvider.sendTemplate`; `markSent`. Throw on provider failure → BullMQ retries. | attempts 5, exponential backoff 30 s; final failure → `markFailed` + error log |
| `reminders` | `{ reservationId, kind }` | Reservation still `confirmed` → create Notification row (reminder template, client recipient) + enqueue SMS. Else no-op (cancelled after scheduling — jobs are also removed on cancel, this is belt-and-braces). | delay from `startTime`; jobId `rem:{id}:{kind}` |
| `payment-verification` | `{ paymentId }` | Re-run the verify routine (Phase 12.4 — same code path as the callback, idempotent). Transient failure → rethrow (backoff retry). Hard failure → `markFailed`. | attempts 6, exponential backoff 60 s |
| `payouts` | `{ periodStart, periodEnd }` | Phase 14 aggregation. Creates `pending` payouts only — **never moves money**. | repeatable cron `PAYOUT_CRON` |
| `outcome-default` | `{ reservationId }` | If still `confirmed` and `endTime` passed → state machine `confirmed → completed` (spec §6: silence defaults to completed, so an unresponsive provider still gets paid). Else no-op. | delay = `endTime + OUTCOME_WINDOW_HOURS − now`; jobId `outcome:{id}` |

Cross-cutting: processors that mutate reservations do it inside `dataSource.transaction` with `lockById`; a `QueueHealthIndicator` (Redis ping + per-queue counts) plugs into `/health` in §G. Workers close gracefully on shutdown (Nest lifecycle hooks — BullMQ workers drain in-flight jobs).

### ✅ Phase 10 Definition of Done

- [ ] Hold-expiry integration test (short TTL): flips a stale `held` row, no-ops a `confirmed` one
- [ ] Reminder jobs exist with deterministic ids after scheduling and are gone after `cancelBoth`; near-term booking produces only the feasible reminder
- [ ] SMS processor retries: mock provider fails twice then succeeds → row ends `sent`, 3 attempts recorded
- [ ] Double-enqueue with the same jobId → single job

---

## Phase 11 — Reservations Module (the core loop)

**Goal:** hold → confirm → outcome lifecycle with the three-layer no-double-booking defense (availability check → Redis lock → Postgres exclusion constraint), every transition through one state machine, every business rule from the spec explicit.

### 11.1 `reservation-state.machine.ts` — the only place `status` changes

```ts
/**
 * Every legal status transition in one table. ANY status mutation anywhere in
 * the codebase goes through transition() — an ad-hoc `reservation.status = X`
 * assignment is a bug by definition (grep for it in review).
 *
 *   held      → confirmed            (verified payment)
 *   held      → cancelled_client     (hold expiry, early release)
 *   confirmed → completed            (provider outcome / outcome-default job)
 *   confirmed → no_show_client       (provider outcome)
 *   confirmed → no_show_provider     (client report)
 *   confirmed → cancelled_client     (client cancel/reschedule, window-checked by the SERVICE, not here)
 *   confirmed → cancelled_provider   (provider cancel, anytime)
 *   cancelled_client → confirmed     (ONE special case: verify succeeded after hold expiry — Phase 12.5)
 */
export class ReservationStateMachine {
  private static readonly ALLOWED: Record<ReservationStatus, ReservationStatus[]> = { /* table above */ };

  /** Mutates and returns the entity; throws DomainException('INVALID_STATE_TRANSITION') otherwise. */
  transition(reservation: Reservation, to: ReservationStatus, ctx?: { cancelledBy?: CancelledBy; now?: Date }): Reservation { ... }
}
```

It also stamps the side fields that belong to a transition (`cancelledBy`, `cancelledAt`, `outcomeRecordedAt`) so they can never be set inconsistently with the status. Unit tests: every allowed edge passes; every other (from,to) pair throws.

### 11.2 `slot-lock.service.ts` — the ephemeral Redis layer

```ts
/** SET slot:{providerId}:{startIsoUtc} {reservationId} NX EX {HOLD_TTL_SECONDS} */
acquire(providerId, startUtc, reservationId): Promise<boolean>
/** Delete only if the value matches reservationId (Lua compare-and-del) — never release someone else's lock. */
release(providerId, startUtc, reservationId): Promise<void>
```

Why both Redis **and** the DB row: Redis absorbs the checkout-window contention cheaply and expires by itself; the DB exclusion constraint is the correctness guarantee that survives Redis restarts/flushes. Neither alone is sufficient; comment this in the file header.

### 11.3 `POST /v1/reservations` — hold creation (implement this sequence exactly)

Input `{ providerUsername, serviceIds: string[] (1..10, unique), startTime: ISO }`, `@Roles('client')`.

1. `findApprovedByUsername` → `PROVIDER_NOT_FOUND` (suspended providers get no new holds, structurally).
2. `ServiceRepository.findActiveOwnedByIds(serviceIds, provider.id)`; any missing → `SERVICE_NOT_AVAILABLE`. Sum `durationMin` → `totalDurationMin`, `priceRial` → `totalPriceRial` (snapshot values captured now).
3. `AvailabilityService.validateSlot(provider.id, startUtc, totalDurationMin)` → `SLOT_UNAVAILABLE` if the slot isn't inside a free interval (also enforces lead time + horizon).
4. `slotLock.acquire(...)` with a pre-generated reservation UUID → `false` → `SLOT_UNAVAILABLE` (someone's checkout is in flight).
5. In one transaction: `insertHold` (status `held`, `holdExpiresAt = now + HOLD_TTL_SECONDS`, totals) + `ReservationLineItemRepository.insertMany` (name/duration/price snapshots). **Catch `23P01`** → release the Redis lock → rethrow (filter → 409 `SLOT_UNAVAILABLE`); this is the constraint backstop catching the race the availability check missed.
6. `HoldExpiryProducer.schedule(id, HOLD_TTL_SECONDS·1000)`.
7. Return `{ id, status: 'held', expiresAt, totalPriceRial, totalDurationMin }`.
8. Any failure after step 4 releases the lock in a `finally`.

### 11.4 Remaining endpoints

| Method | Path | Auth | Behavior |
| --- | --- | --- | --- |
| GET | `/v1/reservations/:id` | `@CheckOwnership` (client or provider of the row) | `findByIdWithDetails` mapped through the shared DTO mapper (Phase 6) — counterpart phone **only** for `confirmed`+ states. |
| POST | `/v1/reservations/:id/confirm` | client owner | Must be `held` and `holdExpiresAt > now` else `HOLD_EXPIRED`. Delegates to `PaymentsService.createSession(reservation)` → `{ redirectUrl }`. **Idempotent**: a second call while a session is pending returns the same session's URL (repo: `findByReservationId`). *Build note:* for this phase, implement `PaymentsService.createSession` minimally — insert the `pending` Payment row and call the **mock** `PaymentProvider` (Phase 4) for the redirect URL; Phase 12 completes the service without changing this call site. |
| DELETE | `/v1/reservations/:id` | client owner | Early release, only from `held`: transition `cancelled_client`, cancel the hold-expiry job, release the Redis lock. 204. |
| POST | `/v1/reservations/:id/cancel` | client **or** provider owner | **Client**: only from `confirmed`, and only while `now < startTime − CANCEL_WINDOW_MINUTES`, else `CANCEL_WINDOW_CLOSED` (product decision: inside the window the client is simply blocked — no forfeit; refunds are a manual admin matter in V1, comment this). On success: `cancelled_client`, `RemindersProducer.cancelBoth`, cancel outcome-default job, notify provider (SMS). **Provider**: anytime from `confirmed` → `cancelled_provider`, same job cleanup, notify client with the rebook-free message (`common.rebookFree` inside the cancelled template's `{detail}`). |
| POST | `/v1/reservations/:id/reschedule` | client owner | `{ newStartTime }`. Only from `confirmed`, same cancel-window rule on the **old** start time. In ONE transaction: validate the new slot (availability + services still active); new total must equal the paid amount else `RESCHEDULE_PRICE_MISMATCH` (same services ⇒ same snapshots carried over); insert the new reservation directly as `confirmed` **re-linking the existing Payment row to it** (money already moved — no second checkout); old reservation → `cancelled_client`. Then move reminder + outcome jobs (cancel old ids, schedule new). The exclusion constraint protects the new row against races (catch `23P01` → `SLOT_UNAVAILABLE`, transaction rolls back, old booking intact). |
| PATCH | `/v1/reservations/:id/outcome` | provider owner | `{ outcome: 'completed' \| 'no_show_client' }`. Only from `confirmed`; `now > endTime` else `OUTCOME_TOO_EARLY`; `now < endTime + OUTCOME_WINDOW_HOURS` else `OUTCOME_WINDOW_CLOSED`. Transition + stamp `outcomeRecordedAt`; cancel the outcome-default job. `no_show_client` → SMS the client (`no_show_recorded`) so they know to dispute. |
| POST | `/v1/reservations/:id/dispute` | client owner | `{ reason (10..1000 chars) }`. Only when status `no_show_client` → else `DISPUTE_NOT_ALLOWED`; existing dispute → `DISPUTE_ALREADY_EXISTS`. Creates the Dispute row (`open`). No automation — it flags for admin (Phase 15). While open, the reservation is excluded from payouts (the Phase 2 aggregation SQL already does this). |
| POST | `/v1/reservations/:id/report-provider-no-show` | client owner | Only from `confirmed`, only after `endTime`. → `no_show_provider`. Client-friendly by design (they only gain a free rebooking, not money — spec §6 accepts self-report). Job cleanup as usual. |

Note on `reschedule` re-linking payment: `Payment.reservationId` is unique, so re-pointing it to the new reservation row inside the transaction keeps the one-payment-per-reservation invariant while preserving the payment history (comment this in the service).

### ✅ Phase 11 Definition of Done

- [ ] State machine: full legal/illegal matrix unit-tested
- [ ] **The non-negotiable race test:** 20 parallel `POST /reservations` for the same slot against real Postgres → exactly one 201, nineteen 409 `SLOT_UNAVAILABLE`, zero 500s, exactly one row in the DB. Green 10 consecutive runs.
- [ ] Hold expiry E2E (2 s TTL): hold → wait → `cancelled_client`, Redis lock gone, slot bookable again
- [ ] Cancel-window boundary: 1 min outside → OK; 1 min inside → 409 `CANCEL_WINDOW_CLOSED` (fake the clock — `now` is injectable)
- [ ] Reschedule: keeps the payment, rejects a different-total service set, moves reminder jobs (assert by jobId), old slot freed, races on the new slot roll back cleanly
- [ ] Outcome window: too early / in window / too late all behave; outcome-default job completes an unmarked reservation
- [ ] Contact exchange asserted per status on `GET /:id`

---

## Phase 12 — Payments Module (Zarinpal behind the interface)

**Goal:** real money flows through `PaymentProvider` with server-to-server verification only; every path (happy, duplicate, transient, expired-hold) is idempotent and tested with the mock first, then against the Zarinpal sandbox.

### 12.1 `currency.util.ts` — the 10× firewall

```ts
/**
 * THE only place amounts convert for the gateway. Zarinpal's API modes differ
 * on Rial vs Toman — sending Rial where Toman is expected silently charges 10×
 * (or 1/10th). Internally EVERYTHING is Rial; this converts at the last edge.
 */
export function toGatewayAmount(amountRial: number, unit: 'IRR' | 'TMN'): number {
  if (unit === 'IRR') return amountRial;
  if (amountRial % 10 !== 0) throw new Error(`Rial amount ${amountRial} not Toman-divisible`);
  return amountRial / 10;
}
```

Unit tests for both units + the indivisible case, and a lint-style test that greps the payments module for gateway `amount` fields flowing anywhere except through this function.

### 12.2 `ZarinpalPaymentProvider implements PaymentProvider`

REST (payment request + verify endpoints), sandbox switched by `ZARINPAL_SANDBOX`. `createSession` → POST payment request (amount via `toGatewayAmount`, callback `PUBLIC_BASE_URL + '/api/v1/payments/callback/zarinpal'`, description with the reservation id) → `{ authority, redirectUrl }`. `verify` mapping — this classification drives the retry queue, get it exactly right:
- HTTP success + gateway "verified" code → `{ ok: true, refId }`
- Gateway's **"already verified"** code for the same authority → `{ ok: true, refId }` — it means *we* verified it before; treating it as failure would break idempotent re-verification
- Network error / timeout / 5xx → `{ ok: false, transient: true }` (retryable)
- Explicit decline / amount mismatch → `{ ok: false, transient: false }` (final)

5 s HTTP timeouts. Log request/response with amounts and authority (no card data ever transits our servers — the gateway hosts the payment page).

### 12.3 Session creation — `PaymentsService.createSession(reservation)`

Called by `POST /reservations/:id/confirm`. If no Payment row: `insertForReservation({ reservationId, gateway, amountRial: totalPriceRial, gatewayReference: authority, status: 'pending' })` after a `createSession` call. If a `pending` row exists: reuse — return a fresh/same redirect (on a new gateway session, `updateForRetriedSession` swaps in the new authority; the old authority simply dies unverified). If `succeeded`: `INVALID_STATE_TRANSITION` (paying twice is structurally impossible).

### 12.4 Callback — `GET|POST /v1/payments/callback/:gateway` (public, throttled, param-validated)

The single most security-sensitive flow (spec §12: **never** trust the redirect). Sequence:

1. Parse `Authority` + `Status` (strict DTO). `findByGatewayReference(authority)` → unknown → log warning, redirect to `FRONTEND_PAYMENT_FAILURE_URL` (no oracle about our internals).
2. Payment already `succeeded` → **idempotent no-op** → redirect to success URL (gateways re-call callbacks; users refresh).
3. `Status !== 'OK'` (user aborted on the gateway page) → `markFailed` → redirect failure URL. The hold keeps ticking — the client may confirm again (12.3 retried-session path) until it expires.
4. Otherwise `verify(authority, amountRial→gateway units)` server-to-server:
   - **success** → the confirm routine (12.5)  → redirect success URL.
   - **transient** → `PaymentVerificationProducer.scheduleRetry(paymentId)` → redirect to success URL variant meaning "pending — we'll SMS you" (frontend handles the nuance; money-truth arrives by SMS after the retry succeeds).
   - **hard failure** → `markFailed` → redirect failure URL.

### 12.5 The confirm routine (one function, called by callback AND retry processor — idempotent by construction)

In ONE transaction: `lockById(reservationId)`; if reservation already `confirmed` → return (idempotency under the lock); `markSucceeded(paymentId, refId, em)`; state machine `held → confirmed`. After commit: cancel hold-expiry job, release Redis slot lock, create + enqueue both confirmation Notifications (client gets provider phone, provider gets client phone — **this is the contact-exchange moment**, and the SMS dedupes via the Notification-row jobIds), `RemindersProducer.scheduleBoth`, `OutcomeDefaultProducer.schedule`.

**Edge case — verify succeeds after the hold expired** (client paid at minute 9:59, gateway called back at 10:01, expiry job already flipped the row): reservation is `cancelled_client` with money captured. Policy: attempt re-confirm — state machine allows the special `cancelled_client → confirmed` edge, protected by the exclusion constraint. If the insert-back violates `23P01` (someone took the slot in between): keep payment `succeeded`, create an **open Dispute row** (`reason: system: paid-but-slot-lost`) so it lands in the admin queue for a manual refund, SMS the client `payment_issue_apology`. Test both branches explicitly.

### 12.6 Lookup

`GET /v1/payments/:id` — owner (via the reservation's client/provider) or admin: status, amountRial, gateway, refs, verifiedAt.

### ✅ Phase 12 Definition of Done

- [ ] Mock-gateway E2E: confirm → follow redirect → callback → reservation `confirmed`, payment `succeeded`, 2 SMS jobs, 2 reminders, outcome-default job scheduled
- [ ] Duplicate callback (same authority, twice) → one confirmation, one SMS set, second call redirects success without side effects
- [ ] Transient verify → retry job → eventually confirmed (mock: fail-transient twice, then succeed)
- [ ] Expired-hold-but-paid: both sub-branches (slot still free → re-confirmed; slot taken → dispute + apology SMS, payment stays succeeded)
- [ ] `toGatewayAmount` tests green; grep-test proves no bypass
- [ ] Manual (document in `docs/zarinpal-sandbox.md`): one real sandbox round-trip with `PAYMENT_PROVIDER=zarinpal`, zero code changes

---
## Phase 13 — Notifications Module (bilingual SMS behind the interface)

**Goal:** every SMS in the product flows through one typed, bilingual template registry with a database audit trail; Kavenegar is a drop-in behind `SMS_PROVIDER=kavenegar`.

### 13.1 `sms-templates.ts` — the typed bilingual registry

```ts
/**
 * Compile-time map from template → its required params. Rendering
 * reservation_confirmed without counterpartPhone is a TYPE error, not a
 * runtime "undefined" in a customer's SMS. The actual copy lives in
 * i18n/{lang}/sms.json (Phase 3) — this file only declares shapes.
 */
export interface SmsTemplateParams {
  [NotificationTemplate.OTP_CODE]: { code: string };
  [NotificationTemplate.RESERVATION_CONFIRMED]: { providerName: string; time: string; counterpartPhone: string };
  [NotificationTemplate.RESERVATION_CANCELLED]: { time: string; detail: string };
  [NotificationTemplate.REMINDER_24H]: { providerName: string; time: string };
  [NotificationTemplate.REMINDER_2H]: { providerName: string; time: string };
  [NotificationTemplate.PAYOUT_SENT]: { periodStart: string; periodEnd: string; amount: string };
  [NotificationTemplate.PROVIDER_APPROVED]: { profileUrl: string };
  [NotificationTemplate.NO_SHOW_RECORDED]: { time: string };
  [NotificationTemplate.PAYMENT_ISSUE_APOLOGY]: Record<string, never>;
}

renderSms<T extends NotificationTemplate>(template: T, lang: Language, params: SmsTemplateParams[T]): string
```

`renderSms` pulls `sms.{template}` from the i18n service with an explicit `lang` override. All `time` params are pre-rendered **Tehran-local** strings (`DateTime.setZone('Asia/Tehran').setLocale(lang)`, Persian digits acceptable for `fa`); amounts pre-formatted with thousands separators. Templates never see raw Dates or numbers.

### 13.2 `notifications.service.ts` — the facade every module calls

```ts
/** Creates the audit row + enqueues the send. The ONLY public API for sending SMS. */
notify<T extends NotificationTemplate>(input: {
  recipientType: AuthSubjectType; recipientId: string;
  phone: string;                    // E.164; resolved by the caller from its already-loaded entity
  template: T; params: SmsTemplateParams[T];
}): Promise<void>   // insertPending → SmsProducer.enqueue(jobId sms:{notificationId})

/** OTP is special: pre-signup there is no recipient row; sent directly (no Notification row), lang from the request. */
sendOtp(phone: string, code: string, lang: Language): Promise<void>
```

The SMS **processor** (Phase 10) does the actual render at send time: loads the Notification row, loads the recipient's current `preferredLang` (Client/Provider repo by `recipientType`), renders, sends, marks. Rendering at send time (not enqueue time) means a user who switches language gets subsequent messages in the new language even for already-queued sends.

### 13.3 `KavenegarSmsProvider implements SmsProvider`

- `sendOtp` → Kavenegar **verify/lookup API** (template-based OTP line — deliverable to numbers with promotional-SMS blocking, which is common in Iran; comment this).
- `sendTemplate` → the regular send API with the pre-rendered body.
- Phones converted E.164 → `09…` via `toLocalIranFormat` **at this adapter edge only**. 5 s timeouts; provider errors → thrown → queue retry/backoff handles it (the adapter never retries internally — one retry owner).

### ✅ Phase 13 Definition of Done

- [ ] Snapshot tests: every template × both languages renders with fixture params — no `{unreplaced}` placeholders, `fa` output is real Persian, times Tehran-local
- [ ] `preferredLang=en` client receives English SMS bodies end-to-end through the queue (mock provider capture)
- [ ] Provider hard-failure → attempts exhausted → Notification row `failed`
- [ ] Type error (not runtime error) when a template param is missing — verified by a `@ts-expect-error` compile test
- [ ] Manual checklist committed as `docs/sms-manual-qa.md`: each critical template delivered to a real Iranian number with `SMS_PROVIDER=kavenegar`, zero code changes

---

## Phase 14 — Payouts Module (aggregate, review, mark paid)

**Goal:** the money-out loop: a cron aggregates payable reservations into `pending` payouts; the admin reviews and marks them paid after making the real bank transfers manually (V1 moves money outside the system; the platform records it).

### 14.1 Aggregation — `payouts.service.ts` `runAggregation(periodStart, periodEnd)`

Driven by the `payouts` repeatable job (`PAYOUT_CRON`, e.g. 1st and 15th at 03:00), also callable ad hoc. Steps:

1. `ReservationRepository.findPayableInPeriod(...)` — the Phase 2 SQL. Business rules it encodes (comment them at the call site too): `completed` **and** `no_show_client` both pay (provider keeps 100% on client no-shows — the product's core guarantee); provider cancellations and provider no-shows never pay; open disputes wait for the next run; **overturned** disputes are excluded forever (admin refunds the client manually); a reservation appears in at most one payout ever (`NOT EXISTS payout_line_items` + the unique index as the hard guarantee).
2. Group by provider; per provider, skip if `findByProviderAndPeriod` already exists (idempotent re-runs), else `insertWithLineItems(payout(pending), items, em)` in one transaction, `totalAmountRial` = sum of line items.
3. Log a summary (providers, reservations, totals). **No SMS at aggregation** — nothing has been paid yet.

### 14.2 Endpoints

| Method | Path | Auth | Behavior |
| --- | --- | --- | --- |
| GET | `/v1/admin/payouts?periodStart=&periodEnd=&status=` | admin | Preview: payouts with line items (reservation, date, amount) — what the admin is about to transfer |
| POST | `/v1/admin/payouts/run` | admin | `{ periodStart, periodEnd }` → triggers 14.1 synchronously (admin wants the result now); returns the created/existing payouts |
| POST | `/v1/admin/payouts/:id/mark-paid` | admin | After the real bank transfer: `markPaid` (idempotent — already `paid` returns unchanged), then `notify(payout_sent)` to the provider with period + amount |
| GET | `/v1/providers/me/payouts?page=&limit=` | provider | Own payout history with line items (the Phase 7 URL-family straggler, delivered here where its data exists) |

### ✅ Phase 14 Definition of Done

- [ ] Fixture set with every status + an open and an overturned dispute → only the correct reservations aggregate; totals match snapshots
- [ ] Running aggregation twice for the same period creates nothing new
- [ ] Constraint test: forcing the same reservation into two payouts violates the unique index (structural double-payout impossibility)
- [ ] mark-paid: idempotent; provider receives `payout_sent` SMS in their `preferredLang`

---

## Phase 15 — Admin Module (approval, disputes, oversight, metrics)

**Goal:** the minimal panel API: everything the human admin does at launch. All routes `@Roles('admin')`.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/v1/admin/providers?status=&page=&limit=` | Review queue via `findPagedByStatus` (default `pending`), full profiles incl. photos |
| PATCH | `/v1/admin/providers/:id/approve` | Only from `pending` (else `INVALID_STATE_TRANSITION`) → `approved`; SMS `provider_approved` with their public URL; invalidate the public profile cache entry |
| PATCH | `/v1/admin/providers/:id/suspend` | From `approved` → `suspended`. Effects (each already structural, assert in tests): public page 404s (cache invalidated + `findApprovedByUsername`), no new holds (11.3 step 1). **Existing confirmed bookings stand** — the admin resolves them by hand; suspension must never strand a paying client silently (comment this). |
| GET | `/v1/admin/disputes?page=&limit=` | `listOpenPaged` with full context: reservation, line items, both parties (phones included — admin sees all), payment |
| PATCH | `/v1/admin/disputes/:id/resolve` | `{ resolution: 'upheld' \| 'overturned', note? }` → `DisputeRepository.resolve(...)`. **Money semantics (the part worth reading twice):** the reservation stays `no_show_client` either way — the dispute records *who was right*, not a new attendance fact. `upheld` (provider was right) ⇒ the reservation becomes payable again at the next aggregation (the SQL admits upheld). `overturned` (client was right) ⇒ permanently excluded from payouts; admin refunds manually; the provider's no-show credibility takes the hit in metrics. Both branches tested through the payout aggregation. |
| GET | `/v1/admin/reservations?from=&to=&status=&providerId=&page=` | Read-only oversight list |
| GET | `/v1/admin/payments?status=&from=&to=&page=` | Read-only oversight list |
| GET | `/v1/admin/metrics?from=&to=` | The day-one KPIs (spec §13), one `metrics.service.ts` with plain SQL aggregates: bookings created; completion rate (`completed / terminal-state count`); no-show rate both directions; payment success rate (`succeeded / all payments`); provider cancellation count per provider (the fraud-watch signal, spec §6); open dispute count. Shapes from `ReservationRepository.getMetrics` + `PaymentRepository.getSuccessRate`. |

Admin OTP auth already works (Phase 5); there is no admin UI in this repo — these endpoints + Swagger are the V1 panel.

### ✅ Phase 15 Definition of Done

- [ ] E2E arc: provider signs up → public 404 → approve → public 200 + SMS → suspend → public 404, existing confirmed reservation untouched, new hold → `PROVIDER_NOT_FOUND`
- [ ] Both dispute resolutions verified through payout aggregation (upheld pays, overturned never pays)
- [ ] Metrics endpoint returns hand-computed numbers for a seeded fixture set
- [ ] Every route 403s for client/provider tokens

---
## §G — Phase 16: Cross-Cutting Hardening Pass

Work the list top to bottom; record the security sweep in `docs/security-review.md`.

- **Health** — upgrade `health.controller.ts`: liveness (`GET /v1/health` — process up) vs readiness (`GET /v1/health/ready` — Postgres `SELECT 1`, Redis `PING`, every BullMQ queue reachable + paused=false). Wire `docker-compose` healthcheck to readiness.
- **Swagger completeness** — every DTO documented, bearer scheme on every authed route, the §E envelope schema defined once and referenced by `@ApiErrorResponses`, example values on the booking-flow DTOs (this doubles as the frontend's contract).
- **Throttler audit** — OTP routes (Phase 5 numbers), payment callback (e.g. 30/min/IP), public routes (60/min/IP); everything else generous defaults. Supertest each limit.
- **Security sweep, item by item against `docs/vaghty.md` §12:**
  - No confirmation path trusts redirect params — grep proves `Status`/`Authority` only reach decisions through `verify()` (12.4).
  - OTP rate limits per phone + per IP tested (Phase 5 DoD re-run).
  - **Route-table meta-test:** walk all registered routes (Nest's router explorer) and assert every non-`/public`, non-`/auth`, non-`/health`, non-callback route carries `JwtAuthGuard` + a roles/ownership requirement. New unguarded endpoints fail CI by construction.
  - Price/duration server-side bounds (7.3) re-verified.
  - Phone exposure: the Phase 6/9/11 DTO assertions run against every response fixture; no `phone` in public payloads, counterpart phones only in `confirmed`+ states.
  - Helmet on, CORS locked to `CORS_ORIGIN` in production, JWT TTLs 15 min/30 d, HTTPS termination documented as the reverse proxy's job.
- **Log redaction** — extend `LoggingInterceptor`/logger serializers: phones logged as `+98…last4`, OTP codes and refresh tokens never logged (assert by grepping captured test logs for a known seeded code).
- **Graceful shutdown** — `enableShutdownHooks` already on: verify BullMQ workers drain (in-flight job finishes, no new pulls), DB/Redis connections close; SIGTERM test in compose.
- **i18n final check** — locale-parity spec still green; spot-check `fa` responses for real Persian (no machine-garbled text) with a native read-through.

---

## §H — Phase 17: Test-Suite Completion & Load Testing

Most tests already exist phase-by-phase; this phase closes gaps, adds the journey specs, and locks thresholds. Layout: unit specs live next to sources (`*.spec.ts`), integration in `test/int/`, journeys in `test/e2e/`, all against **testcontainers** Postgres + Redis (no shared state; per-suite containers, per-test truncation).

- **Unit (target: 100% branch on the money/time/state kernel)** — availability calculator + interval utils (Phase 8 matrix), state machine, cancel/outcome window math, `toGatewayAmount`, phone normalization, crypto utils, SMS template rendering ×2 languages, locale parity, DTO mappers (contact-exchange rule).
- **Integration** — the Phase-1 constraint specs; the Phase-11 race (20 parallel holds); duplicate payment callback; hold-expiry lifecycle; OTP flows incl. both throttle layers; refresh-token family kill; working-hours transactional replace; payout aggregation idempotency + dispute exclusion; queue processor no-op idempotency.
- **Backend E2E — the two journey specs (Supertest, mock providers):**
  1. *Golden path:* provider OTP signup → profile + username + services + hours → admin approve (SMS) → client OTP → public profile + availability → hold (expiry job exists) → confirm → mock-gateway callback → confirmed + both SMS + reminders + outcome-default scheduled → outcome `completed` → payout aggregation → mark-paid (SMS) → metrics reflect 1/1 completion.
  2. *Adversarial path:* second client races the same slot (409) → cancel outside window (OK, jobs removed) → rebook → cancel inside window (409) → reschedule (payment carried) → provider no-show report → dispute lifecycle both resolutions → suspended provider's public page 404s while their confirmed booking stands.
- **Load/concurrency** (`scripts/load/`, autocannon or k6, against compose): 50 simultaneous holds on one slot → exactly one 201; availability endpoint sustained load p95 < 200 ms locally; OTP endpoint under load never exceeds configured send counts.
- **Coverage gates in jest config** (CI-enforced): 100% branch on `availability.calculator`, `interval.util`, `reservation-state.machine`, `currency.util`; ≥85% lines overall on `src/modules`.
- **Manual QA checklist** → `docs/manual-qa.md`: real Zarinpal sandbox round-trip, real Kavenegar SMS (both languages), booking from a real mobile browser, Persian/RTL rendering of SMS and API messages, restore-from-backup drill.

### ✅ Phase 17 Definition of Done

- [ ] `yarn test` + `yarn test:int` + `yarn test:e2e` deterministic-green (no sleeps except real-timer queue tests with short TTLs)
- [ ] Race test green 10/10; coverage gates pass; load scripts committed with observed numbers in the README of `scripts/load/`

---

## §I — Phase 18: CI/CD & Deployment Readiness

- **`.gitlab-ci.yml`** — stages: `lint` → `unit` → `integration+e2e` (services: `postgres:16-alpine`, `redis:7-alpine`; or testcontainers with DinD — pick one and document it) → `build` → `deploy` (manual gate). `node:20-slim` base with Corepack-enabled Yarn; `yarn install --immutable` everywhere (lockfile drift fails the pipeline); cache `.yarn/cache` keyed on `yarn.lock`.
- **`Dockerfile` (multi-stage)** — builder: install (immutable) → `yarn build` (nest build → `dist/` incl. i18n JSON via the §B.2.2 assets config — **verify `dist/i18n/` exists in the image**); runner: `node:20-slim`, production `node_modules` only, non-root user, `NODE_ENV=production`, entrypoint `node dist/main.js`.
- **Release order** — migrations run as a release step (`yarn migration:run`) **before** the new container takes traffic; never auto-sync, never migrate-on-boot.
- **Production notes** (commit as `docs/runbook.md`):
  - Fastify behind a TLS-terminating reverse proxy (Caddy/Nginx); `trustProxy` is already on.
  - `uploads/` on a persisted, backed-up volume; Postgres nightly `pg_dump`; **Redis AOF persistence on** — BullMQ delayed jobs (reminders, hold expiries, outcome defaults) must survive a Redis restart.
  - Runbook procedures: re-run a payout aggregation, replay a failed payment verification (enqueue `payverify:{id}`), resolve a paid-but-slot-lost dispute, rotate `OTP_PEPPER`/JWT secrets (invalidates sessions — comms plan), restore from backup.
- **Seeds & bootstrap** — fresh machine: `docker compose up -d` → `yarn install` → `yarn build` → `yarn migration:run` → `yarn seed:admin` → `yarn start:dev` = demo-able system on mocks, zero external accounts.

### ✅ Phase 18 Definition of Done

- [ ] CI pipeline green end-to-end on a merge request
- [ ] Image runs the full mock-mode E2E via `docker compose --profile full up`
- [ ] Flipping `PAYMENT_PROVIDER=zarinpal` + `SMS_PROVIDER=kavenegar` with real sandbox keys requires **zero code changes**
- [ ] `docs/runbook.md` + `docs/security-review.md` + `docs/manual-qa.md` committed

---

## §J — Milestones, Demo Order & Scope Fence

| Milestone | Phases | Demo-able as |
| --- | --- | --- |
| M1 — Foundation | §B, 1–4 | Schema + constraints proven, repositories, i18n envelope (errors in fa/en), mocks booting |
| M2 — Identity | 5 | OTP login for all three roles, refresh rotation |
| M3 — Provider side | 6–7 | A provider builds a complete bookable profile |
| M4 — Public view | 8–9 | Live availability math on a public page |
| M5 — **The demo** | 10–12 | **Full paid booking end-to-end on the mock gateway: hold → pay → confirmed → SMS both ways → reminders** |
| M6 — Money & trust | 13–15 | Real SMS adapter, no-shows, disputes, payouts, admin panel API |
| M7 — Ship-ready | 16–18 | Hardened, tested, CI-green, deployable |

**M5 is the "working demo fast" target.** Everything after it is launch-required but not demo-required. Two tests are non-negotiable regardless of pace: the exclusion-constraint spec (Phase 1) and the 20-parallel-holds race (Phase 11) — they protect the one promise the product cannot break: **no double-booking, ever**.

### Deliberately out of scope for V1 (restated — do not build)

Search/discovery/directory, reviews/ratings, multi-staff calendars, recurring bookings, native push, waitlists, provider analytics dashboards, subscription billing enforcement, automated refunds, split payments, doctor/medical verticals. Each has an obvious home in this module structure later; V1 ships without them.

---

*End of roadmap. If an instruction here ever contradicts `docs/entities/*` (schema) or `docs/tech.md` (endpoints), those win for their domain — and this file should be updated in the same commit that resolves the conflict.*
