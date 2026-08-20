import { MigrationInterface, QueryRunner } from 'typeorm';

export class SyncPendingEntityColumns1784336458321 implements MigrationInterface {
  name = 'SyncPendingEntityColumns1784336458321';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // NOTE: TypeORM's generator does not understand the hand-written GiST
    // EXCLUDE constraints (no_overlapping_working_hours /
    // no_overlapping_reservations) and tried to DROP them. Those DROPs were
    // removed by hand — this migration is purely additive and must never
    // touch the exclusion constraints that protect against double-booking.
    await queryRunner.query(
      `ALTER TABLE "services" ADD "is_full_price" boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `ALTER TABLE "providers" ADD "referred_by_id" uuid`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."payments_escrow_status_enum" AS ENUM('held', 'released', 'refunded')`,
    );
    await queryRunner.query(
      `ALTER TABLE "payments" ADD "escrow_status" "public"."payments_escrow_status_enum" NOT NULL DEFAULT 'held'`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" ADD "booking_fee_rial" bigint NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" ADD "cancellation_reason" character varying(500)`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" ADD "settlement_provider_payable_rial" bigint`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" ADD "settlement_platform_fee_rial" bigint`,
    );
    await queryRunner.query(
      `ALTER TABLE "clients" ADD "marketing_consent" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(`ALTER TABLE "clients" ADD "referred_by_id" uuid`);
    await queryRunner.query(
      `ALTER TYPE "public"."payments_gateway_enum" RENAME TO "payments_gateway_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."payments_gateway_enum" AS ENUM('zarinpal', 'idpay', 'zibal', 'vandar')`,
    );
    await queryRunner.query(
      `ALTER TABLE "payments" ALTER COLUMN "gateway" TYPE "public"."payments_gateway_enum" USING "gateway"::"text"::"public"."payments_gateway_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."payments_gateway_enum_old"`);
    await queryRunner.query(
      `ALTER TABLE "providers" ADD CONSTRAINT "FK_976c202fe35201c916737398e7c" FOREIGN KEY ("referred_by_id") REFERENCES "providers"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "clients" ADD CONSTRAINT "FK_ae7e8415f251f874a42ea1a97e7" FOREIGN KEY ("referred_by_id") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "clients" DROP CONSTRAINT "FK_ae7e8415f251f874a42ea1a97e7"`,
    );
    await queryRunner.query(
      `ALTER TABLE "providers" DROP CONSTRAINT "FK_976c202fe35201c916737398e7c"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."payments_gateway_enum_old" AS ENUM('zarinpal', 'idpay', 'zibal')`,
    );
    await queryRunner.query(
      `ALTER TABLE "payments" ALTER COLUMN "gateway" TYPE "public"."payments_gateway_enum_old" USING "gateway"::"text"::"public"."payments_gateway_enum_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."payments_gateway_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."payments_gateway_enum_old" RENAME TO "payments_gateway_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "clients" DROP COLUMN "referred_by_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "clients" DROP COLUMN "marketing_consent"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" DROP COLUMN "settlement_platform_fee_rial"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" DROP COLUMN "settlement_provider_payable_rial"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" DROP COLUMN "cancellation_reason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" DROP COLUMN "booking_fee_rial"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payments" DROP COLUMN "escrow_status"`,
    );
    await queryRunner.query(`DROP TYPE "public"."payments_escrow_status_enum"`);
    await queryRunner.query(
      `ALTER TABLE "providers" DROP COLUMN "referred_by_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "services" DROP COLUMN "is_full_price"`,
    );
    // (Exclusion-constraint re-adds removed — up() never dropped them.)
  }
}
