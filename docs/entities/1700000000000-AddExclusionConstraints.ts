import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Run this AFTER the auto-generated migrations that create the base tables
 * (`typeorm migration:generate` handles those fine). Only these two
 * constraints need to be hand-written, since neither is expressible through
 * TypeORM's decorators.
 */
export class AddExclusionConstraints1700000000000 implements MigrationInterface {
  name = 'AddExclusionConstraints1700000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Needed for EXCLUDE constraints that mix an equality check
    // (provider_id WITH =) with a range-overlap check (WITH &&) in the same
    // GiST index — plain GiST doesn't support the `=` operator on scalar
    // types without it.
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS btree_gist;`);

    // Postgres ships tstzrange/tsrange/daterange/numeric ranges but no range
    // type over plain `time`, so working-hours overlap needs a custom one.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'timerange') THEN
          CREATE TYPE timerange AS RANGE (subtype = time);
        END IF;
      END$$;
    `);

    // A provider can never have two CONFIRMED or HELD reservations whose time
    // ranges overlap. This is the constraint the whole booking flow leans on
    // — see the architecture doc for why it lives at the database layer and
    // not just in application logic.
    await queryRunner.query(`
      ALTER TABLE reservations
        ADD CONSTRAINT no_overlapping_reservations
        EXCLUDE USING gist (
          provider_id WITH =,
          tstzrange(start_time, end_time) WITH &&
        )
        WHERE (status IN ('confirmed', 'held'));
    `);

    // A provider can't define two overlapping open-hour ranges on the same
    // day of the week (e.g. accidentally double-booking their own lunch
    // break across two WorkingHours rows).
    await queryRunner.query(`
      ALTER TABLE working_hours
        ADD CONSTRAINT no_overlapping_working_hours
        EXCLUDE USING gist (
          provider_id WITH =,
          day_of_week WITH =,
          timerange(start_time, end_time) WITH &&
        );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE working_hours DROP CONSTRAINT no_overlapping_working_hours;`);
    await queryRunner.query(`ALTER TABLE reservations DROP CONSTRAINT no_overlapping_reservations;`);
    await queryRunner.query(`DROP TYPE IF EXISTS timerange;`);
    // Deliberately not dropping btree_gist — other constraints or later
    // migrations may depend on it, and dropping an extension is rarely what
    // a down-migration should actually do.
  }
}
