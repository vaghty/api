import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Creates `platform_settings`, the append-only history of every admin-tunable
 * money rule (rates, caps, cancellation windows) introduced by the
 * deposit/commission pivot — see docs/api-gap.md §4.1.
 *
 * The table replaces the never-migrated single-`fee_rial` design, so there is
 * no data to carry over and no DROP to perform: `digital_wallets`,
 * `wallet_ledger_entries` and the old `platform_settings` were declared as
 * entities but never registered in `src/database/entities.ts` and never
 * appeared in a migration, so they have never existed in any database.
 *
 * No default rows are inserted. PlatformSettingsService falls back to
 * PLATFORM_SETTING_DEFINITIONS when a key has no row, so an empty table is a
 * valid, fully-priced state — and every row that does exist then genuinely
 * represents a deliberate human change rather than a seeded placeholder.
 *
 * `created_by_admin_id` is nullable to leave room for values written by
 * automated migrations or scripts; API writes always carry their author.
 */
export class AddPlatformSettings1784600000000 implements MigrationInterface {
  name = 'AddPlatformSettings1784600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."platform_settings_key_enum" AS ENUM(` +
        `'guarantee_fee_rate_bp', ` +
        `'guarantee_fee_cap_rial', ` +
        `'commission_rate_bp', ` +
        `'min_deposit_floor_bp', ` +
        `'cancel_far_hours', ` +
        `'cancel_near_hours', ` +
        `'cancel_mid_penalty_bp', ` +
        `'dispute_window_hours', ` +
        `'instant_settlement_fee_bp', ` +
        `'provider_compensation_rate_bp', ` +
        `'no_show_window_days', ` +
        `'no_show_strikes_to_max_floor')`,
    );
    await queryRunner.query(
      `CREATE TABLE "platform_settings" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"key" "public"."platform_settings_key_enum" NOT NULL, ` +
        `"value" bigint NOT NULL, ` +
        `"created_by_admin_id" uuid, ` +
        `"note" character varying(255), ` +
        `CONSTRAINT "PK_platform_settings" PRIMARY KEY ("id"))`,
    );
    // (key, created_at) is exactly the DISTINCT ON ... ORDER BY the repository
    // uses to resolve "the current value of every key" in one pass.
    await queryRunner.query(
      `CREATE INDEX "IDX_platform_settings_key_created_at" ON "platform_settings" ("key", "created_at") `,
    );
    // RESTRICT, not SET NULL: the audit trail must keep naming the admin who
    // changed a money rule even after their account is removed.
    await queryRunner.query(
      `ALTER TABLE "platform_settings" ADD CONSTRAINT "FK_platform_settings_created_by_admin" ` +
        `FOREIGN KEY ("created_by_admin_id") REFERENCES "admins"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "platform_settings" DROP CONSTRAINT "FK_platform_settings_created_by_admin"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_platform_settings_key_created_at"`,
    );
    await queryRunner.query(`DROP TABLE "platform_settings"`);
    await queryRunner.query(`DROP TYPE "public"."platform_settings_key_enum"`);
  }
}
