# Uranium API — Entities & Schema (v1)

21 files: 16 entities, the shared enum/base-entity/transformer utilities they depend on, the hand-written migration for the two exclusion constraints, and the `DataSource` config that wires it all together.

## Install

```bash
npm install typeorm typeorm-naming-strategies pg reflect-metadata
npm install -D @types/node
```

`pg` is the Postgres driver TypeORM needs at runtime. `reflect-metadata` needs one `import 'reflect-metadata'` at your app's entry point (`main.ts`) for the decorators to work at all — easy to forget and the failure mode is confusing (metadata-related errors at startup with no obvious cause) if you do.

## Drop-in

Copy `src/common`, `src/database`, and `src/modules/*/entities` into the matching paths of the project structure from the architecture doc. Everything here uses relative imports, so it should slot in without path changes as long as the folder layout matches.

## Wiring order

1. `npx typeorm migration:generate src/database/migrations/InitialSchema -d src/database/data-source.ts` — auto-generates the base tables from the entities above.
2. Run that migration.
3. Run `1700000000000-AddExclusionConstraints.ts` (already written, in `src/database/migrations/`) — this is the one migration that can't be auto-generated, since Postgres exclusion constraints aren't expressible through TypeORM's decorators.
4. From here on, `migration:generate` picks up any further entity changes normally; the exclusion constraints just need to survive being carried forward (they will, since they're plain SQL in a migration TypeORM already knows ran).

## A note on how these were checked

No network access in the sandbox that built these means no way to `npm install` the real TypeORM package to type-check against. Rather than skip verification, I wrote a throwaway ambient type stub covering the exact TypeORM surface these files use (decorators, `MigrationInterface`, `DataSource`), and ran `tsc --noEmit` against all 21 files together. That caught a handful of real things worth knowing before you trust this blind:

- Every cross-file relation (`Reservation.client`, `Provider.services`, etc.) resolves against the actual property names on the actual other class — not just "this looks plausible."
- The circular imports (`Client` ↔ `Reservation`, `Provider` ↔ six other entities, `Reservation` ↔ `Payment`/`Dispute`/`ReservationLineItem`) all resolve cleanly under TypeORM's `() => Entity` deferred-reference pattern, which is what makes circular entity references safe at runtime in the first place.
- Composite index and `@Check()` column references were cross-checked by hand against what `SnakeNamingStrategy` actually produces from each camelCase property (a type-checker won't catch a raw SQL string referencing a column that doesn't exist — that part was manual).

This isn't a substitute for running it against a real Postgres instance — it's the offline equivalent of "does this compile," which is the floor, not the ceiling, for "bulletproof."
