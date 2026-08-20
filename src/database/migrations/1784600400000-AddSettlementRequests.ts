import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The «درخواست تسویه» pay-link, plus the payment-table change it forces.
 *
 * A booking can now be captured twice — the deposit at booking and the
 * remainder at the chair — so the unique index on `payments.reservation_id`
 * has to become (reservation_id, purpose). That still guarantees exactly one
 * deposit per booking and at most one remainder, which is the invariant that
 * actually mattered; "one payment per reservation" was only ever a proxy for
 * it that happened to hold while bookings were paid in full.
 *
 * Existing rows are all deposits, so the new column's default backfills them
 * correctly with no data migration.
 */
export class AddSettlementRequests1784600400000 implements MigrationInterface {
  name = 'AddSettlementRequests1784600400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."payments_purpose_enum" AS ENUM('deposit', 'remainder')`,
    );
    await queryRunner.query(
      `ALTER TABLE "payments" ADD COLUMN "purpose" "public"."payments_purpose_enum" ` +
        `NOT NULL DEFAULT 'deposit'`,
    );
    // The old uniqueness came from a @OneToOne relation, so it is a CONSTRAINT
    // backed by an index — dropping the index directly is refused. TypeORM
    // named it by hash, so it is found rather than assumed.
    await queryRunner.query(`
      DO $$
      DECLARE conname_found text;
      BEGIN
        SELECT c.conname INTO conname_found
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY (c.conkey)
         WHERE t.relname = 'payments'
           AND c.contype = 'u'
           AND array_length(c.conkey, 1) = 1
           AND a.attname = 'reservation_id';
        IF conname_found IS NOT NULL THEN
          EXECUTE format('ALTER TABLE payments DROP CONSTRAINT %I', conname_found);
        END IF;
      END $$;
    `);
    await queryRunner.query(
      `ALTER TABLE "payments" ADD CONSTRAINT "UQ_payments_reservation_purpose" ` +
        `UNIQUE ("reservation_id", "purpose")`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."settlement_requests_status_enum" AS ENUM(` +
        `'pending', 'paid', 'expired', 'cancelled')`,
    );
    await queryRunner.query(
      `CREATE TABLE "settlement_requests" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"reservation_id" uuid NOT NULL, ` +
        `"requested_by_provider_id" uuid NOT NULL, ` +
        `"amount_rial" bigint NOT NULL, ` +
        `"status" "public"."settlement_requests_status_enum" NOT NULL DEFAULT 'pending', ` +
        `"expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, ` +
        `"payment_id" uuid, ` +
        `CONSTRAINT "CHK_settlement_requests_amount" CHECK ("amount_rial" > 0), ` +
        `CONSTRAINT "PK_settlement_requests" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_settlement_requests_reservation" ON "settlement_requests" ("reservation_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "settlement_requests" ADD CONSTRAINT "FK_settlement_requests_reservation" ` +
        `FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "settlement_requests" ADD CONSTRAINT "FK_settlement_requests_provider" ` +
        `FOREIGN KEY ("requested_by_provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "settlement_requests"`);
    await queryRunner.query(
      `DROP TYPE "public"."settlement_requests_status_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payments" DROP CONSTRAINT "UQ_payments_reservation_purpose"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_payments_reservation" ON "payments" ("reservation_id")`,
    );
    await queryRunner.query(`ALTER TABLE "payments" DROP COLUMN "purpose"`);
    await queryRunner.query(`DROP TYPE "public"."payments_purpose_enum"`);
  }
}
