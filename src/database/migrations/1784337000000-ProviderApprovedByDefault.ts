import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Providers are now 'approved' by default — there is no admin-approval gate to
 * go public. TypeORM applies the DB column default (not the entity default) on
 * the OTP-signup insert, which omits `status`, so the column default itself
 * must change. Also flips any existing 'pending' rows to 'approved' so nobody
 * is stranded behind the retired gate. 'suspended' remains the admin disable
 * switch and is untouched.
 */
export class ProviderApprovedByDefault1784337000000
  implements MigrationInterface
{
  name = 'ProviderApprovedByDefault1784337000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "providers" ALTER COLUMN "status" SET DEFAULT 'approved'`,
    );
    await queryRunner.query(
      `UPDATE "providers" SET "status" = 'approved' WHERE "status" = 'pending'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "providers" ALTER COLUMN "status" SET DEFAULT 'pending'`,
    );
  }
}
