import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Admin refunds to the original card, and per-client booking credibility.
 *
 * Two unrelated features in one migration because both are small additive
 * tables with no interaction — splitting them would add a migration without
 * adding safety.
 */
export class AddRefundsAndCredibility1784600600000 implements MigrationInterface {
  name = 'AddRefundsAndCredibility1784600600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."refund_requests_status_enum" AS ENUM(` +
        `'pending', 'succeeded', 'failed')`,
    );
    await queryRunner.query(
      `CREATE TABLE "refund_requests" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"payment_id" uuid NOT NULL, ` +
        `"client_id" uuid NOT NULL, ` +
        `"amount_rial" bigint NOT NULL, ` +
        `"wage_rial" bigint NOT NULL DEFAULT 0, ` +
        `"status" "public"."refund_requests_status_enum" NOT NULL DEFAULT 'pending', ` +
        `"gateway_refund_id" character varying(64), ` +
        `"requested_by_admin_id" uuid NOT NULL, ` +
        `"reason" character varying(255), ` +
        `CONSTRAINT "CHK_refund_requests_amount" CHECK ("amount_rial" > 0), ` +
        `CONSTRAINT "PK_refund_requests" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_refund_requests_payment" ON "refund_requests" ("payment_id")`,
    );
    // RESTRICT: money leaving on someone's authority must keep naming them.
    await queryRunner.query(
      `ALTER TABLE "refund_requests" ADD CONSTRAINT "FK_refund_requests_admin" ` +
        `FOREIGN KEY ("requested_by_admin_id") REFERENCES "admins"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."client_credibility_tier_enum" AS ENUM(` +
        `'new', 'good', 'watch', 'restricted', 'suspended')`,
    );
    await queryRunner.query(
      `CREATE TABLE "client_credibility" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"client_id" uuid NOT NULL, ` +
        `"tier" "public"."client_credibility_tier_enum" NOT NULL DEFAULT 'new', ` +
        `"no_show_count" integer NOT NULL DEFAULT 0, ` +
        `"late_cancel_count" integer NOT NULL DEFAULT 0, ` +
        `"completed_count" integer NOT NULL DEFAULT 0, ` +
        `"effective_min_deposit_bp" integer NOT NULL DEFAULT 0, ` +
        `"last_recalculated_at" TIMESTAMP WITH TIME ZONE, ` +
        `CONSTRAINT "CHK_client_credibility_floor" ` +
        `CHECK ("effective_min_deposit_bp" >= 0 AND "effective_min_deposit_bp" <= 10000), ` +
        `CONSTRAINT "PK_client_credibility" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_client_credibility_client" ON "client_credibility" ("client_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "client_credibility" ADD CONSTRAINT "FK_client_credibility_client" ` +
        `FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "client_credibility"`);
    await queryRunner.query(
      `DROP TYPE "public"."client_credibility_tier_enum"`,
    );
    await queryRunner.query(`DROP TABLE "refund_requests"`);
    await queryRunner.query(`DROP TYPE "public"."refund_requests_status_enum"`);
  }
}
