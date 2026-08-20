import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The tables real payouts need: a verified destination account per provider,
 * our mirror of each Vandar settlement, and a raw log of their undocumented
 * webhook.
 *
 * `payouts.total_amount_rial` keeps its `>= 0` check. What changes is where
 * the number comes from — the provider's wallet balance rather than a sum of
 * reservation prices — and that is application logic, not schema.
 */
export class AddPayoutAccountsAndSettlements1784600500000 implements MigrationInterface {
  name = 'AddPayoutAccountsAndSettlements1784600500000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "provider_payout_accounts" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"provider_id" uuid NOT NULL, ` +
        `"iban" character varying(26) NOT NULL, ` +
        `"national_code" character varying(20), ` +
        `"owner_name" character varying(160), ` +
        `"bank_name" character varying(120), ` +
        `"verified_at" TIMESTAMP WITH TIME ZONE, ` +
        `"verification_error" character varying(255), ` +
        `CONSTRAINT "PK_provider_payout_accounts" PRIMARY KEY ("id"))`,
    );
    // One destination per provider: multiple accounts would mean choosing at
    // payout time, and a wrong choice sends real money to the wrong bank.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_provider_payout_accounts_provider" ` +
        `ON "provider_payout_accounts" ("provider_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "provider_payout_accounts" ADD CONSTRAINT "FK_provider_payout_accounts_provider" ` +
        `FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."vandar_settlements_status_enum" AS ENUM(` +
        `'PENDING', 'DONE', 'CANCELED', 'RETURNED')`,
    );
    await queryRunner.query(
      `CREATE TABLE "vandar_settlements" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"payout_id" uuid NOT NULL, ` +
        `"track_id" character varying(64) NOT NULL, ` +
        `"gateway_settlement_id" character varying(64), ` +
        `"amount_rial" bigint NOT NULL, ` +
        `"wage_rial" bigint NOT NULL DEFAULT 0, ` +
        `"status" "public"."vandar_settlements_status_enum" NOT NULL DEFAULT 'PENDING', ` +
        `"is_instant" boolean NOT NULL DEFAULT false, ` +
        `"receipt_url" character varying(255), ` +
        `"last_polled_at" TIMESTAMP WITH TIME ZONE, ` +
        `"reconciled_at" TIMESTAMP WITH TIME ZONE, ` +
        `CONSTRAINT "PK_vandar_settlements" PRIMARY KEY ("id"))`,
    );
    // One settlement per payout, and one per track_id — the same guarantee
    // Vandar makes on their side, enforced on ours too so a duplicated job
    // fails locally rather than relying on the gateway to catch it.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_vandar_settlements_payout" ON "vandar_settlements" ("payout_id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_vandar_settlements_track" ON "vandar_settlements" ("track_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "vandar_settlements" ADD CONSTRAINT "FK_vandar_settlements_payout" ` +
        `FOREIGN KEY ("payout_id") REFERENCES "payouts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE TABLE "vandar_webhook_events" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"track_id" character varying(64), ` +
        `"payload" jsonb NOT NULL, ` +
        `"processed_at" TIMESTAMP WITH TIME ZONE, ` +
        `CONSTRAINT "PK_vandar_webhook_events" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_vandar_webhook_events_track" ON "vandar_webhook_events" ("track_id")`,
    );

    // A payout is no longer a calendar window. It drains whatever a provider
    // is owed right now, so start and end are the same day and the strict
    // `period_end > period_start` check no longer describes anything real.
    // Relaxed rather than dropped: the columns still record when a payout
    // covered a genuine period, for the historical rows that did.
    await queryRunner.query(`
      DO $$
      DECLARE conname_found text;
      BEGIN
        SELECT c.conname INTO conname_found
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
         WHERE t.relname = 'payouts'
           AND c.contype = 'c'
           AND pg_get_constraintdef(c.oid) LIKE '%period_end%period_start%';
        IF conname_found IS NOT NULL THEN
          EXECUTE format('ALTER TABLE payouts DROP CONSTRAINT %I', conname_found);
        END IF;
      END $$;
    `);
    await queryRunner.query(
      `ALTER TABLE "payouts" ADD CONSTRAINT "CHK_payouts_period_order" ` +
        `CHECK ("period_end" >= "period_start")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payouts" DROP CONSTRAINT "CHK_payouts_period_order"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payouts" ADD CONSTRAINT "CHK_payouts_period_strict" ` +
        `CHECK ("period_end" > "period_start")`,
    );
    await queryRunner.query(`DROP TABLE "vandar_webhook_events"`);
    await queryRunner.query(`DROP TABLE "vandar_settlements"`);
    await queryRunner.query(
      `DROP TYPE "public"."vandar_settlements_status_enum"`,
    );
    await queryRunner.query(`DROP TABLE "provider_payout_accounts"`);
  }
}
