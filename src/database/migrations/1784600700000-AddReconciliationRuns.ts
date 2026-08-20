import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The nightly reconciliation verdict, one row per day.
 *
 * `run_date` is unique because a day has exactly one answer: re-running the
 * check overwrites that day's verdict rather than appending a second opinion.
 * Without the constraint, a retried job would leave two rows and the
 * readiness probe would have to guess which one is current.
 */
export class AddReconciliationRuns1784600700000 implements MigrationInterface {
  name = 'AddReconciliationRuns1784600700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."reconciliation_runs_status_enum" AS ENUM(` +
        `'pending', 'matched', 'mismatch', 'unavailable')`,
    );
    await queryRunner.query(
      `CREATE TABLE "reconciliation_runs" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"run_date" date NOT NULL, ` +
        `"status" "public"."reconciliation_runs_status_enum" NOT NULL DEFAULT 'pending', ` +
        `"ledger_cash_rial" bigint, ` +
        `"gateway_balance_rial" bigint, ` +
        `"difference_rial" bigint, ` +
        `"escrow_outstanding_rial" bigint NOT NULL DEFAULT 0, ` +
        `"client_liability_rial" bigint NOT NULL DEFAULT 0, ` +
        `"provider_liability_rial" bigint NOT NULL DEFAULT 0, ` +
        `"invariants_healthy" boolean NOT NULL DEFAULT true, ` +
        `"findings" jsonb, ` +
        `"completed_at" TIMESTAMP WITH TIME ZONE, ` +
        `CONSTRAINT "PK_reconciliation_runs" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_reconciliation_runs_date" ON "reconciliation_runs" ("run_date")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "reconciliation_runs"`);
    await queryRunner.query(
      `DROP TYPE "public"."reconciliation_runs_status_enum"`,
    );
  }
}
