/**
 * Entity/schema parity check — the safe replacement for `migration:generate`.
 *
 * WHY THIS EXISTS
 * ---------------
 * The obvious parity check is "run `yarn migration:generate` and assert the
 * result is empty". In this codebase that check is both unachievable and
 * actively dangerous, and Day 1 of the MVP plan proved it:
 *
 *   1. TypeORM does not know about `EXCLUDE USING gist`. The generated
 *      migration DROPPED `no_overlapping_reservations` and
 *      `no_overlapping_working_hours` — the database-level guarantee that two
 *      clients cannot book the same slot. Running that output would have
 *      silently removed the single most important constraint in the system.
 *
 *   2. Constraints created with explicit names in migrations
 *      (`CHK_reservations_deposit_rial`) do not match the hash names TypeORM
 *      derives from `@Check()` decorators, so it proposes dropping and
 *      recreating ~32 constraints on every run. Pure churn, forever.
 *
 * So the generated output can never be empty, which means "is it empty?" can
 * never be a signal. This script asks the narrower question that actually
 * matters — *is anything the code depends on missing from the database?* — and
 * it emits no DDL, so it can never damage anything.
 *
 * It earned its place immediately: it found that
 * `notifications_template_enum` was missing `settlement_requested`, which made
 * every درخواست تسویه request roll back with a 22P02. See migration
 * 1787250100000.
 *
 * Usage:  yarn schema:parity          (exit 0 = parity, 1 = drift)
 */
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dataSourceOptions } from '../../src/database/data-source';

interface Drift {
  severity: 'error' | 'warn';
  what: string;
  detail: string;
}

const drift: Drift[] = [];
const record = (severity: Drift['severity'], what: string, detail: string) =>
  drift.push({ severity, what, detail });

/**
 * EXCLUDE constraints are invisible to TypeORM metadata — they exist only as
 * raw SQL inside migrations. They are therefore checked by name, explicitly,
 * because nothing else in the toolchain will ever notice their absence.
 */
const REQUIRED_EXCLUSION_CONSTRAINTS = [
  'no_overlapping_reservations',
  'no_overlapping_working_hours',
];

/**
 * Likewise for the ledger's integrity triggers: a deferred CONSTRAINT TRIGGER
 * is not entity metadata, and losing one would remove the guarantee that an
 * unbalanced journal entry cannot commit even if the service layer is bypassed.
 */
const REQUIRED_TRIGGERS = [
  'trg_ledger_postings_balanced',
  'trg_ledger_postings_append_only',
];

async function main(): Promise<void> {
  const ds = new DataSource({ ...dataSourceOptions, logging: false });
  await ds.initialize();

  try {
    // ── 1. Tables ────────────────────────────────────────────────────────
    const liveTables = new Set(
      (
        await ds.query<{ table_name: string }[]>(
          `SELECT table_name FROM information_schema.tables
            WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
        )
      ).map((r) => r.table_name),
    );

    for (const meta of ds.entityMetadatas) {
      if (!liveTables.has(meta.tableName)) {
        record('error', `table ${meta.tableName}`, 'declared by an entity, missing from the database');
      }
    }

    // ── 2. Columns ───────────────────────────────────────────────────────
    const liveColumns = await ds.query<
      { table_name: string; column_name: string; is_nullable: string }[]
    >(
      `SELECT table_name, column_name, is_nullable
         FROM information_schema.columns WHERE table_schema = 'public'`,
    );
    const columnKey = (t: string, c: string) => `${t}.${c}`;
    const liveColumnSet = new Map(
      liveColumns.map((r) => [columnKey(r.table_name, r.column_name), r]),
    );

    for (const meta of ds.entityMetadatas) {
      if (!liveTables.has(meta.tableName)) continue;
      for (const col of meta.columns) {
        const live = liveColumnSet.get(columnKey(meta.tableName, col.databaseName));
        if (!live) {
          record(
            'error',
            `column ${meta.tableName}.${col.databaseName}`,
            'declared by an entity, missing from the database',
          );
          continue;
        }
        // Nullability is the one column property worth asserting: a column the
        // code treats as NOT NULL but the database allows NULL on will fail at
        // read time with a type error rather than at write time.
        const liveNullable = live.is_nullable === 'YES';
        if (liveNullable !== col.isNullable) {
          record(
            'warn',
            `column ${meta.tableName}.${col.databaseName}`,
            `nullability differs — entity says ${col.isNullable ? 'NULL' : 'NOT NULL'}, database says ${liveNullable ? 'NULL' : 'NOT NULL'}`,
          );
        }
      }
    }

    // ── 3. Enum labels — the check that found the real bug ───────────────
    // A label present in TypeScript but absent from the Postgres type is not a
    // warning: any insert using it fails with 22P02 and rolls back the whole
    // transaction it sits in.
    // One row per label, grouped in JS. Deliberately NOT `array_agg`: the pg
    // driver hands a text[] back as the raw literal '{a,b,c}' unless the column
    // type is registered, and `new Set('{a,b,c}')` silently becomes a set of
    // single CHARACTERS — which reports every label as missing. That false
    // positive cost a debugging cycle; grouping here cannot go wrong.
    const liveEnumRows = await ds.query<{ typname: string; enumlabel: string }[]>(
      `SELECT t.typname, e.enumlabel
         FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
         JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public'`,
    );
    const liveEnumMap = new Map<string, Set<string>>();
    for (const row of liveEnumRows) {
      let set = liveEnumMap.get(row.typname);
      if (!set) {
        set = new Set<string>();
        liveEnumMap.set(row.typname, set);
      }
      set.add(row.enumlabel);
    }

    for (const meta of ds.entityMetadatas) {
      for (const col of meta.columns) {
        if (col.type !== 'enum' || !col.enum) continue;
        const typeName = `${meta.tableName}_${col.databaseName}_enum`;
        const live = liveEnumMap.get(typeName);
        if (!live) {
          record('warn', `enum ${typeName}`, 'no matching Postgres type found (may use a custom enumName)');
          continue;
        }
        for (const value of col.enum as string[]) {
          if (!live.has(String(value))) {
            record(
              'error',
              `enum ${typeName}`,
              `code declares '${String(value)}' but the database type does not have it — inserts using it fail with 22P02`,
            );
          }
        }
      }
    }

    // ── 4. Exclusion constraints (invisible to TypeORM) ──────────────────
    const liveExclusions = new Set(
      (
        await ds.query<{ conname: string }[]>(
          `SELECT conname FROM pg_constraint WHERE contype = 'x'`,
        )
      ).map((r) => r.conname),
    );
    for (const name of REQUIRED_EXCLUSION_CONSTRAINTS) {
      if (!liveExclusions.has(name)) {
        record(
          'error',
          `exclusion constraint ${name}`,
          'MISSING — double-booking protection is not enforced by the database',
        );
      }
    }

    // ── 5. Ledger integrity triggers ─────────────────────────────────────
    const liveTriggers = new Set(
      (
        await ds.query<{ tgname: string }[]>(
          `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal`,
        )
      ).map((r) => r.tgname),
    );
    for (const name of REQUIRED_TRIGGERS) {
      if (!liveTriggers.has(name)) {
        record('error', `trigger ${name}`, 'MISSING — ledger integrity is not enforced at COMMIT');
      }
    }

    // ── 6. Pending migrations ────────────────────────────────────────────
    if (await ds.showMigrations()) {
      record('error', 'migrations', 'there are unapplied migrations — run `yarn migration:run`');
    }
  } finally {
    await ds.destroy();
  }

  // ── Report ─────────────────────────────────────────────────────────────
  const errors = drift.filter((d) => d.severity === 'error');
  const warnings = drift.filter((d) => d.severity === 'warn');

  if (drift.length === 0) {
    console.log('✅ schema parity: entities, enums, exclusion constraints and triggers all match the database');
    process.exit(0);
  }

  for (const d of errors) console.error(`❌ ${d.what}: ${d.detail}`);
  for (const d of warnings) console.warn(`⚠️  ${d.what}: ${d.detail}`);
  console.error(`\n${errors.length} error(s), ${warnings.length} warning(s)`);
  process.exit(errors.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('schema-parity failed to run:', err);
  process.exit(1);
});
