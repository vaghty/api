import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Day 3's two schema changes, in one migration.
 *
 * They are unrelated in purpose and related in cost: both touch tables that
 * are already live, and splitting them into two files would make a reviewer
 * reconcile two migrations against the same day's work for no benefit.
 *
 * ── 1. `provider_photos.variants` (D3-T06) ──────────────────────────────
 * WebP derivatives keyed by role — `{ thumb, card, full }` — generated at
 * upload and served via `srcset`. The gallery currently ships
 * full-resolution originals to phones, which is the largest single
 * performance defect in the client-facing product.
 *
 * NULLABLE, permanently. Every row that exists today predates derivatives,
 * and a photo whose source was narrower than 800px legitimately carries only
 * `thumb`. `url` remains the field that is always present, so nothing has to
 * be backfilled for the gallery to keep working — this is a progressive
 * enhancement, not a migration of meaning.
 *
 * ── 2. `IDX_reservations_provider_client` (D3-T04) ──────────────────────
 * Covering index for Day 4's CRM aggregation (B4/B5: "every client this
 * provider has seen, with counts and totals"). The INCLUDE columns are
 * exactly the three that aggregation reads, so it is an index-only scan and
 * never touches the heap.
 *
 * The task as originally written also called for `(provider_id, start_time)`.
 * That index ALREADY EXISTS as `IDX_61da871d4a11a94dbcb1b5c9dd`, verified
 * against the live schema before this migration was written; creating a
 * duplicate would have cost write throughput on the busiest table in the
 * system in exchange for nothing.
 *
 * Both statements are IF NOT EXISTS, so a re-run is a no-op rather than an
 * error.
 */
export class AddPhotoVariantsAndCrmIndex1787336000000
  implements MigrationInterface
{
  name = 'AddPhotoVariantsAndCrmIndex1787336000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "provider_photos" ADD COLUMN IF NOT EXISTS "variants" jsonb`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_reservations_provider_client" ` +
        `ON "reservations" ("provider_id", "client_id") ` +
        `INCLUDE ("status", "start_time", "total_price_rial")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_reservations_provider_client"`,
    );
    await queryRunner.query(
      `ALTER TABLE "provider_photos" DROP COLUMN IF EXISTS "variants"`,
    );
  }
}
