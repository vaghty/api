import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The deposit model's schema: a per-service deposit floor, the full pricing
 * snapshot on each reservation, and the three attribution tables that decide
 * whether a booking owes the first-booking commission.
 *
 * Every reservation column is added with a default matching the platform
 * default, so existing rows stay valid and readable rather than needing a
 * backfill. They are all snapshots by design — settlement must never re-read
 * live settings, or an admin changing a rate on Tuesday would silently
 * re-price a booking sold on Monday.
 *
 * `booking_fee_rial` is deliberately left in place. It stops being written,
 * but historical rows carry real money in it and dropping the column would
 * destroy the only record of what those bookings actually charged.
 */
export class AddDepositsAndAttribution1784600300000 implements MigrationInterface {
  name = 'AddDepositsAndAttribution1784600300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── Per-service deposit floor (layer two of the three-layer rule) ────
    await queryRunner.query(
      `ALTER TABLE "services" ADD COLUMN "deposit_floor_bp" integer NOT NULL DEFAULT 3000`,
    );
    await queryRunner.query(
      `ALTER TABLE "services" ADD CONSTRAINT "CHK_services_deposit_floor_bp" ` +
        `CHECK ("deposit_floor_bp" >= 0 AND "deposit_floor_bp" <= 10000)`,
    );

    // ── Reservation pricing snapshot ─────────────────────────────────────
    await queryRunner.query(
      `CREATE TYPE "public"."reservations_remainder_status_enum" AS ENUM(` +
        `'not_due', 'pending', 'paid_online', 'settled_offline', 'waived')`,
    );
    await queryRunner.query(`
      ALTER TABLE "reservations"
        ADD COLUMN "deposit_floor_bp" integer NOT NULL DEFAULT 3000,
        ADD COLUMN "deposit_rial" bigint NOT NULL DEFAULT 0,
        ADD COLUMN "guarantee_fee_rial" bigint NOT NULL DEFAULT 0,
        ADD COLUMN "remainder_rial" bigint NOT NULL DEFAULT 0,
        ADD COLUMN "remainder_status" "public"."reservations_remainder_status_enum" NOT NULL DEFAULT 'not_due',
        ADD COLUMN "commission_rate_bp" integer NOT NULL DEFAULT 0,
        ADD COLUMN "commission_applies" boolean NOT NULL DEFAULT false,
        ADD COLUMN "cancel_far_hours" integer NOT NULL DEFAULT 48,
        ADD COLUMN "cancel_near_hours" integer NOT NULL DEFAULT 24,
        ADD COLUMN "cancel_mid_penalty_bp" integer NOT NULL DEFAULT 5000,
        ADD COLUMN "dispute_window_hours" integer NOT NULL DEFAULT 24,
        ADD COLUMN "provider_compensation_rate_bp" integer NOT NULL DEFAULT 1000,
        ADD COLUMN "settlement_settled_at" TIMESTAMP WITH TIME ZONE
    `);
    await queryRunner.query(`
      ALTER TABLE "reservations"
        ADD CONSTRAINT "CHK_reservations_deposit_rial" CHECK ("deposit_rial" >= 0),
        ADD CONSTRAINT "CHK_reservations_guarantee_fee_rial" CHECK ("guarantee_fee_rial" >= 0),
        ADD CONSTRAINT "CHK_reservations_remainder_rial" CHECK ("remainder_rial" >= 0),
        ADD CONSTRAINT "CHK_reservations_deposit_floor_bp"
          CHECK ("deposit_floor_bp" >= 0 AND "deposit_floor_bp" <= 10000)
    `);

    // ── Attribution ──────────────────────────────────────────────────────
    await queryRunner.query(
      `CREATE TABLE "provider_known_clients" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"provider_id" uuid NOT NULL, ` +
        `"phone" character varying(20) NOT NULL, ` +
        `"label" character varying(120), ` +
        `"registered_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"revoked_at" TIMESTAMP WITH TIME ZONE, ` +
        `CONSTRAINT "PK_provider_known_clients" PRIMARY KEY ("id"))`,
    );
    // Unique per (provider, phone) so a re-import cannot create a second row
    // with a fresher registered_at and reset the anti-abuse window.
    await queryRunner.query(
      `ALTER TABLE "provider_known_clients" ADD CONSTRAINT "UQ_provider_known_client_phone" ` +
        `UNIQUE ("provider_id", "phone")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_provider_known_clients_phone" ON "provider_known_clients" ("phone")`,
    );
    await queryRunner.query(
      `ALTER TABLE "provider_known_clients" ADD CONSTRAINT "FK_provider_known_clients_provider" ` +
        `FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE TABLE "provider_deeplinks" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"provider_id" uuid NOT NULL, ` +
        `"token" character varying(64) NOT NULL, ` +
        `"label" character varying(120), ` +
        `"click_count" integer NOT NULL DEFAULT 0, ` +
        `"revoked_at" TIMESTAMP WITH TIME ZONE, ` +
        `CONSTRAINT "PK_provider_deeplinks" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_provider_deeplinks_token" ON "provider_deeplinks" ("token")`,
    );
    await queryRunner.query(
      `ALTER TABLE "provider_deeplinks" ADD CONSTRAINT "FK_provider_deeplinks_provider" ` +
        `FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."booking_attributions_source_enum" AS ENUM(` +
        `'catalog', 'deeplink', 'direct', 'shared', 'provider_manual')`,
    );
    await queryRunner.query(
      `CREATE TABLE "booking_attributions" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"reservation_id" uuid NOT NULL, ` +
        `"source" "public"."booking_attributions_source_enum" NOT NULL, ` +
        `"deeplink_id" uuid, ` +
        `"campaign_ref" character varying(120), ` +
        `"first_touch_at" TIMESTAMP WITH TIME ZONE, ` +
        `"captured_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "PK_booking_attributions" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_booking_attributions_reservation" ON "booking_attributions" ("reservation_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "booking_attributions" ADD CONSTRAINT "FK_booking_attributions_reservation" ` +
        `FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "booking_attributions"`);
    await queryRunner.query(
      `DROP TYPE "public"."booking_attributions_source_enum"`,
    );
    await queryRunner.query(`DROP TABLE "provider_deeplinks"`);
    await queryRunner.query(`DROP TABLE "provider_known_clients"`);
    await queryRunner.query(`
      ALTER TABLE "reservations"
        DROP CONSTRAINT "CHK_reservations_deposit_floor_bp",
        DROP CONSTRAINT "CHK_reservations_remainder_rial",
        DROP CONSTRAINT "CHK_reservations_guarantee_fee_rial",
        DROP CONSTRAINT "CHK_reservations_deposit_rial"
    `);
    await queryRunner.query(`
      ALTER TABLE "reservations"
        DROP COLUMN "settlement_settled_at",
        DROP COLUMN "provider_compensation_rate_bp",
        DROP COLUMN "dispute_window_hours",
        DROP COLUMN "cancel_mid_penalty_bp",
        DROP COLUMN "cancel_near_hours",
        DROP COLUMN "cancel_far_hours",
        DROP COLUMN "commission_applies",
        DROP COLUMN "commission_rate_bp",
        DROP COLUMN "remainder_status",
        DROP COLUMN "remainder_rial",
        DROP COLUMN "guarantee_fee_rial",
        DROP COLUMN "deposit_rial",
        DROP COLUMN "deposit_floor_bp"
    `);
    await queryRunner.query(
      `DROP TYPE "public"."reservations_remainder_status_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "services" DROP CONSTRAINT "CHK_services_deposit_floor_bp"`,
    );
    await queryRunner.query(
      `ALTER TABLE "services" DROP COLUMN "deposit_floor_bp"`,
    );
  }
}
