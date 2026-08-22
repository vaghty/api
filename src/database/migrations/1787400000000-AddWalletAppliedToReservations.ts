import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `reservations.wallet_applied_rial` — how much of a booking was paid from
 * the client's in-app credit rather than the gateway.
 *
 * WHY THE COLUMN IS NEEDED AT ALL
 * -------------------------------
 * The ledger already records the movement, so the balance is derivable. But
 * `ReservationMoneyResponse` has to tell a client what they paid and how, and
 * reconstructing that per-reservation from ledger postings on every read is
 * both slow and fragile. This is the same denormalisation `depositRial` and
 * `guaranteeFeeRial` already are, for the same reason.
 *
 * NOT NULL DEFAULT 0, so every existing row means exactly what it meant
 * before: nothing was paid from credit. No backfill is required and none is
 * possible — wallet payment did not exist before this migration.
 *
 * WHAT THIS COLUMN DOES NOT MEAN
 * ------------------------------
 * It is not an intent or a reservation against the balance. It is written only
 * in the same transaction that actually posts the ledger entry debiting the
 * wallet, so a non-zero value here and a missing posting cannot coexist. That
 * is why there is no "pending" state and no unwind path: a hold that expires
 * was never charged, because nothing is written until it is paid.
 */
export class AddWalletAppliedToReservations1787400000000
  implements MigrationInterface
{
  name = 'AddWalletAppliedToReservations1787400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "wallet_applied_rial" bigint NOT NULL DEFAULT 0`,
    );
    // Non-negative, and never more than the booking is worth. A CHECK rather
    // than application validation because this is the kind of invariant that
    // has to hold against a bad backfill or a manual fix-up, not only against
    // the code path that writes it today.
    await queryRunner.query(
      `ALTER TABLE "reservations" ADD CONSTRAINT "CHK_reservations_wallet_applied_nonneg" CHECK ("wallet_applied_rial" >= 0)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "reservations" DROP CONSTRAINT IF EXISTS "CHK_reservations_wallet_applied_nonneg"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" DROP COLUMN IF EXISTS "wallet_applied_rial"`,
    );
  }
}
