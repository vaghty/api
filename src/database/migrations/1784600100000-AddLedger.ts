import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The double-entry ledger: accounts, entry headers, and signed postings.
 *
 * Two database-level guarantees are the reason this migration is hand-written
 * rather than generated, and they are the difference between a ledger and a
 * table of numbers:
 *
 * 1. **Entries balance, checked at COMMIT.** A DEFERRABLE INITIALLY DEFERRED
 *    constraint trigger re-sums each entry's legs at commit time. Deferred is
 *    essential — legs are inserted one statement at a time, so a per-statement
 *    check would fire on a half-written entry. Because postings store an
 *    accounting-signed amount, the check is a join-free SUM = 0 that no
 *    application bug can argue with.
 *
 * 2. **Postings are append-only, enforced not merely documented.** A second
 *    trigger rejects UPDATE and DELETE outright. A mistaken posting is
 *    corrected with a compensating entry; history is never edited. A ledger
 *    that can be rewritten is not evidence.
 *
 * Requires PostgreSQL 15+ for `UNIQUE NULLS NOT DISTINCT` (docker-compose
 * pins postgres:16-alpine). Without it, every platform singleton's NULL
 * owner_id would count as distinct and the unique index would happily permit
 * a second REVENUE_COMMISSION account — silently splitting revenue in two.
 */
export class AddLedger1784600100000 implements MigrationInterface {
  name = 'AddLedger1784600100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."ledger_accounts_type_enum" AS ENUM(` +
        `'asset', 'liability', 'revenue', 'expense')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."ledger_accounts_owner_type_enum" AS ENUM(` +
        `'client', 'provider', 'platform', 'reservation')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."ledger_accounts_kind_enum" AS ENUM(` +
        `'cash_vandar', ` +
        `'cash_in_transit', ` +
        `'client_wallet', ` +
        `'provider_wallet', ` +
        `'escrow', ` +
        `'revenue_guarantee_fee', ` +
        `'revenue_commission', ` +
        `'revenue_instant_settlement', ` +
        `'revenue_subscription', ` +
        `'revenue_visibility', ` +
        `'expense_gateway_wage', ` +
        `'expense_settlement_wage', ` +
        `'expense_compensation')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."ledger_transactions_kind_enum" AS ENUM(` +
        `'booking_capture', ` +
        `'remainder_capture', ` +
        `'escrow_release', ` +
        `'cancellation_settlement', ` +
        `'provider_fault_refund', ` +
        `'compensation', ` +
        `'wallet_applied_to_booking', ` +
        `'payout', ` +
        `'payout_reversal', ` +
        `'card_refund', ` +
        `'gateway_wage', ` +
        `'manual_adjustment', ` +
        `'subscription_charge', ` +
        `'visibility_charge')`,
    );

    // ── Accounts ────────────────────────────────────────────────────────
    await queryRunner.query(
      `CREATE TABLE "ledger_accounts" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"kind" "public"."ledger_accounts_kind_enum" NOT NULL, ` +
        `"type" "public"."ledger_accounts_type_enum" NOT NULL, ` +
        `"owner_type" "public"."ledger_accounts_owner_type_enum" NOT NULL, ` +
        `"owner_id" uuid, ` +
        `"balance_rial" bigint NOT NULL DEFAULT 0, ` +
        `"allow_negative" boolean NOT NULL DEFAULT false, ` +
        `CONSTRAINT "CHK_ledger_accounts_balance_non_negative" ` +
        `CHECK ("balance_rial" >= 0 OR "allow_negative" = true), ` +
        `CONSTRAINT "PK_ledger_accounts" PRIMARY KEY ("id"))`,
    );
    // NULLS NOT DISTINCT: platform singletons share a NULL owner_id and must
    // still collide with each other. See the class comment.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_ledger_accounts_identity" ` +
        `ON "ledger_accounts" ("kind", "owner_type", "owner_id") NULLS NOT DISTINCT`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_ledger_accounts_owner" ON "ledger_accounts" ("owner_type", "owner_id") `,
    );

    // ── Entry headers ───────────────────────────────────────────────────
    await queryRunner.query(
      `CREATE TABLE "ledger_transactions" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"kind" "public"."ledger_transactions_kind_enum" NOT NULL, ` +
        `"idempotency_key" character varying(160) NOT NULL, ` +
        `"reservation_id" uuid, ` +
        `"payment_id" uuid, ` +
        `"payout_id" uuid, ` +
        `"occurred_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"description" character varying(255), ` +
        `CONSTRAINT "PK_ledger_transactions" PRIMARY KEY ("id"))`,
    );
    // The load-bearing index of the money layer: it is what makes re-posting
    // a business event a no-op instead of a double-spend.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_ledger_transactions_idempotency_key" ` +
        `ON "ledger_transactions" ("idempotency_key")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_ledger_transactions_reservation" ON "ledger_transactions" ("reservation_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_ledger_transactions_occurred_at" ON "ledger_transactions" ("occurred_at") `,
    );

    // ── Postings ────────────────────────────────────────────────────────
    await queryRunner.query(
      `CREATE TABLE "ledger_postings" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"transaction_id" uuid NOT NULL, ` +
        `"account_id" uuid NOT NULL, ` +
        `"amount_rial" bigint NOT NULL, ` +
        `CONSTRAINT "CHK_ledger_postings_amount_non_zero" CHECK ("amount_rial" <> 0), ` +
        `CONSTRAINT "PK_ledger_postings" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_ledger_postings_transaction" ON "ledger_postings" ("transaction_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_ledger_postings_account_created_at" ON "ledger_postings" ("account_id", "created_at") `,
    );
    // RESTRICT on both: deleting an account or an entry that has postings
    // would destroy the audit trail the ledger exists to be.
    await queryRunner.query(
      `ALTER TABLE "ledger_postings" ADD CONSTRAINT "FK_ledger_postings_transaction" ` +
        `FOREIGN KEY ("transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "ledger_postings" ADD CONSTRAINT "FK_ledger_postings_account" ` +
        `FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    // ── Guarantee 1: entries balance, verified at COMMIT ────────────────
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION assert_ledger_entry_balanced()
      RETURNS trigger AS $$
      DECLARE
        leg_total bigint;
        leg_count integer;
      BEGIN
        SELECT COALESCE(SUM(amount_rial), 0), COUNT(*)
          INTO leg_total, leg_count
          FROM ledger_postings
         WHERE transaction_id = NEW.transaction_id;

        IF leg_count < 2 THEN
          RAISE EXCEPTION
            'ledger entry % has % leg(s); double-entry requires at least 2',
            NEW.transaction_id, leg_count
            USING ERRCODE = 'check_violation';
        END IF;

        IF leg_total <> 0 THEN
          RAISE EXCEPTION
            'ledger entry % is unbalanced; legs sum to % but must sum to 0',
            NEW.transaction_id, leg_total
            USING ERRCODE = 'check_violation';
        END IF;

        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER trg_ledger_postings_balanced
      AFTER INSERT ON ledger_postings
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION assert_ledger_entry_balanced();
    `);

    // ── Guarantee 2: postings are append-only ───────────────────────────
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION reject_ledger_posting_mutation()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION
          'ledger_postings is append-only; correct a mistake with a compensating entry, never by % ',
          TG_OP
          USING ERRCODE = 'check_violation';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await queryRunner.query(`
      CREATE TRIGGER trg_ledger_postings_append_only
      BEFORE UPDATE OR DELETE ON ledger_postings
      FOR EACH ROW EXECUTE FUNCTION reject_ledger_posting_mutation();
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_ledger_postings_append_only ON "ledger_postings"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS reject_ledger_posting_mutation()`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_ledger_postings_balanced ON "ledger_postings"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS assert_ledger_entry_balanced()`,
    );
    await queryRunner.query(
      `ALTER TABLE "ledger_postings" DROP CONSTRAINT "FK_ledger_postings_account"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ledger_postings" DROP CONSTRAINT "FK_ledger_postings_transaction"`,
    );
    await queryRunner.query(`DROP TABLE "ledger_postings"`);
    await queryRunner.query(`DROP TABLE "ledger_transactions"`);
    await queryRunner.query(`DROP TABLE "ledger_accounts"`);
    await queryRunner.query(
      `DROP TYPE "public"."ledger_transactions_kind_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."ledger_accounts_kind_enum"`);
    await queryRunner.query(
      `DROP TYPE "public"."ledger_accounts_owner_type_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."ledger_accounts_type_enum"`);
  }
}
