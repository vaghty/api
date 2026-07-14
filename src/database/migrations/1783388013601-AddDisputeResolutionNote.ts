import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 15: PATCH /admin/disputes/:id/resolve accepts an optional admin
 * note alongside the resolution — without a column to hold it, that text
 * would silently vanish on every call. Nullable: a resolution with no note,
 * and every dispute resolved before this migration, has none.
 */
export class AddDisputeResolutionNote1783388013601 implements MigrationInterface {
  name = 'AddDisputeResolutionNote1783388013601';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE disputes ADD COLUMN resolution_note text NULL;`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE disputes DROP COLUMN resolution_note;`,
    );
  }
}
