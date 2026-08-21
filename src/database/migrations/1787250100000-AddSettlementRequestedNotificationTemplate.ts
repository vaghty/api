import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the missing `settlement_requested` value to notifications_template_enum.
 *
 * WHY THIS EXISTS
 * ---------------
 * `NotificationTemplate.SETTLEMENT_REQUESTED` was added to the enum in
 * `src/common/enums/index.ts` during F6 (the درخواست تسویه remainder flow) and
 * is written by `SettlementRequestService.request()`
 * (settlement-request.service.ts:95) — but no migration ever added the value to
 * the Postgres type. The database had 11 labels; the code has 12.
 *
 * The effect was not a warning. Postgres rejects an unknown enum label with
 * 22P02, and the notification insert happens INSIDE the settlement-request
 * transaction, so the whole request-settlement call rolled back. The remainder
 * flow could never have worked against a real database.
 *
 * Found by the Day 1 entity/schema parity check (docs/mvp/00-master-10-day-plan.md
 * D1-T05) immediately after `AddReconciliationRuns` and `AddRevenueLines` were
 * applied. See docs/mvp/04-technical-debt-and-hardening.md for the parity
 * tooling this replaced.
 *
 * ADD VALUE IF NOT EXISTS is safe inside a transaction on PostgreSQL 12+ as
 * long as the new label is not itself used in the same transaction — it is not.
 * It is also idempotent, so a re-run against a database that already has the
 * label is a no-op rather than an error.
 */
export class AddSettlementRequestedNotificationTemplate1787250100000
  implements MigrationInterface
{
  name = 'AddSettlementRequestedNotificationTemplate1787250100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."notifications_template_enum" ADD VALUE IF NOT EXISTS 'settlement_requested'`,
    );
  }

  public async down(): Promise<void> {
    // PostgreSQL cannot remove a value from an enum type. Reversing this would
    // mean recreating the type and rewriting every dependent column, which is a
    // strictly worse outcome than leaving an unused label in place — the label
    // is inert unless a row references it.
    //
    // Deliberately a no-op rather than a thrown error: `migration:revert`
    // walking back past this point must not be blocked by a step whose only
    // side effect is additive and harmless.
  }
}
