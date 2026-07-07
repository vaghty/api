import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1783387893601 implements MigrationInterface {
  name = 'InitialSchema1783387893601';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "provider_photos" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "provider_id" uuid NOT NULL, "url" character varying(500) NOT NULL, "sort_order" integer NOT NULL DEFAULT '0', CONSTRAINT "PK_f1f71bc58ec10fc6f8e48ed8073" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_82b3e611e78cf12a2d8bd2a99f" ON "provider_photos" ("provider_id", "sort_order") `,
    );
    await queryRunner.query(
      `CREATE TABLE "services" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "provider_id" uuid NOT NULL, "name" character varying(120) NOT NULL, "duration_min" integer NOT NULL, "price_rial" bigint NOT NULL, "active" boolean NOT NULL DEFAULT true, CONSTRAINT "CHK_4c06c039e5f925ec981e0dc792" CHECK ("price_rial" >= 0), CONSTRAINT "CHK_311cbeb60381573e438a799165" CHECK ("duration_min" > 0), CONSTRAINT "PK_ba2d347a3168a296416c6c5ccb2" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "working_hours" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "provider_id" uuid NOT NULL, "day_of_week" smallint NOT NULL, "start_time" TIME NOT NULL, "end_time" TIME NOT NULL, CONSTRAINT "CHK_8ad17f4e5f8b209df768e672a7" CHECK ("end_time" > "start_time"), CONSTRAINT "PK_5f84d2fa3953367fe9d704d8df6" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_41598e061f5983b87c14ab8ca4" ON "working_hours" ("provider_id", "day_of_week") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."exceptions_type_enum" AS ENUM('day_off', 'custom_block')`,
    );
    await queryRunner.query(
      `CREATE TABLE "exceptions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "provider_id" uuid NOT NULL, "date" date NOT NULL, "start_time" TIME, "end_time" TIME, "type" "public"."exceptions_type_enum" NOT NULL DEFAULT 'custom_block', "note" character varying(255), CONSTRAINT "CHK_b6096f1480bf31ae3d1fa9049d" CHECK (("start_time" IS NULL AND "end_time" IS NULL) OR ("end_time" > "start_time")), CONSTRAINT "PK_30e436ef146011cd8a1a758069c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_9ea421fc16dab383dc81c9b635" ON "exceptions" ("provider_id", "date") `,
    );
    await queryRunner.query(
      `CREATE TABLE "payout_line_items" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "payout_id" uuid NOT NULL, "reservation_id" uuid NOT NULL, "amount_rial" bigint NOT NULL, CONSTRAINT "PK_a9e30f6d4214113a242fcae4541" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_723f1c64f0175b3d9a4beafdd3" ON "payout_line_items" ("reservation_id") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."payouts_status_enum" AS ENUM('pending', 'paid')`,
    );
    await queryRunner.query(
      `CREATE TABLE "payouts" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "provider_id" uuid NOT NULL, "period_start" date NOT NULL, "period_end" date NOT NULL, "total_amount_rial" bigint NOT NULL, "status" "public"."payouts_status_enum" NOT NULL DEFAULT 'pending', "paid_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "CHK_6a0446427fdb4ebb229ae687a2" CHECK ("total_amount_rial" >= 0), CONSTRAINT "CHK_9d7c9d7009c0af3a4e941c5cad" CHECK ("period_end" > "period_start"), CONSTRAINT "PK_76855dc4f0a6c18c72eea302e87" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_ee870c115116d2a6e22755d870" ON "payouts" ("provider_id", "period_start", "period_end") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."providers_status_enum" AS ENUM('pending', 'approved', 'suspended')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."providers_subscription_status_enum" AS ENUM('trialing', 'active', 'expired', 'suspended')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."providers_preferred_lang_enum" AS ENUM('en', 'fa')`,
    );
    await queryRunner.query(
      `CREATE TABLE "providers" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "username" character varying(40) NOT NULL, "phone" character varying(20) NOT NULL, "phone_verified_at" TIMESTAMP WITH TIME ZONE, "display_name" character varying(120) NOT NULL, "category" character varying(30) NOT NULL DEFAULT 'other', "bio" text, "address" character varying(255), "status" "public"."providers_status_enum" NOT NULL DEFAULT 'pending', "subscription_status" "public"."providers_subscription_status_enum" NOT NULL DEFAULT 'trialing', "preferred_lang" "public"."providers_preferred_lang_enum" NOT NULL DEFAULT 'fa', CONSTRAINT "CHK_6fca6bb658590bbe8c80cd42aa" CHECK ("category" IN ('barber', 'tattoo_artist', 'makeup_artist', 'other')), CONSTRAINT "PK_af13fc2ebf382fe0dad2e4793aa" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_adfd567f5946d614b08f7ceba6" ON "providers" ("username") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_9252857cdfb0a6c23a0bc38684" ON "providers" ("phone") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_e0fc818fbf9f1beca06f05f373" ON "providers" ("status") `,
    );
    await queryRunner.query(
      `CREATE TABLE "reservation_line_items" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "reservation_id" uuid NOT NULL, "service_id" uuid NOT NULL, "service_name_snapshot" character varying(120) NOT NULL, "duration_min_snapshot" integer NOT NULL, "price_rial_snapshot" bigint NOT NULL, CONSTRAINT "CHK_c62076543f433af65055ab7ed4" CHECK ("price_rial_snapshot" >= 0), CONSTRAINT "CHK_a340ef99bf9e8e71ef151798ed" CHECK ("duration_min_snapshot" > 0), CONSTRAINT "PK_74cd6a3d220823164e7c0967699" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "admins" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "phone" character varying(20) NOT NULL, "name" character varying(120) NOT NULL, "active" boolean NOT NULL DEFAULT true, CONSTRAINT "PK_e3b38270c97a854c48d2e80874e" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_bacf1cabdd51dca73d1a57ea66" ON "admins" ("phone") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."disputes_status_enum" AS ENUM('open', 'resolved')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."disputes_resolution_enum" AS ENUM('upheld', 'overturned')`,
    );
    await queryRunner.query(
      `CREATE TABLE "disputes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "reservation_id" uuid NOT NULL, "raised_by_client_id" uuid NOT NULL, "reason" text NOT NULL, "status" "public"."disputes_status_enum" NOT NULL DEFAULT 'open', "resolution" "public"."disputes_resolution_enum", "resolved_by_admin_id" uuid, "resolved_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "REL_53838b21e5c54fb25357a49df9" UNIQUE ("reservation_id"), CONSTRAINT "PK_3c97580d01c1a4b0b345c42a107" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_53838b21e5c54fb25357a49df9" ON "disputes" ("reservation_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_0ea46f4f2225f38d127063c367" ON "disputes" ("status") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."payments_gateway_enum" AS ENUM('zarinpal', 'idpay', 'zibal')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."payments_status_enum" AS ENUM('pending', 'succeeded', 'failed', 'refunded')`,
    );
    await queryRunner.query(
      `CREATE TABLE "payments" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "reservation_id" uuid NOT NULL, "gateway" "public"."payments_gateway_enum" NOT NULL, "amount_rial" bigint NOT NULL, "gateway_reference" character varying(100) NOT NULL, "gateway_verification_ref" character varying(100), "status" "public"."payments_status_enum" NOT NULL DEFAULT 'pending', "verified_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "REL_9ed5ff4942e09edfd44ee0ccf0" UNIQUE ("reservation_id"), CONSTRAINT "CHK_755223d8b1cdea21336753e71f" CHECK ("amount_rial" >= 0), CONSTRAINT "PK_197ab7af18c93fbb0c9b28b4a59" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_9ed5ff4942e09edfd44ee0ccf0" ON "payments" ("reservation_id") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_660a0d6acc197c5b61c12088f6" ON "payments" ("gateway_reference") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_32b41cdb985a296213e9a928b5" ON "payments" ("status") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."reservations_status_enum" AS ENUM('held', 'confirmed', 'completed', 'no_show_client', 'no_show_provider', 'cancelled_client', 'cancelled_provider')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."reservations_cancelled_by_enum" AS ENUM('client', 'provider')`,
    );
    await queryRunner.query(
      `CREATE TABLE "reservations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "provider_id" uuid NOT NULL, "client_id" uuid NOT NULL, "start_time" TIMESTAMP WITH TIME ZONE NOT NULL, "end_time" TIMESTAMP WITH TIME ZONE NOT NULL, "total_price_rial" bigint NOT NULL, "total_duration_min" integer NOT NULL, "status" "public"."reservations_status_enum" NOT NULL DEFAULT 'held', "hold_expires_at" TIMESTAMP WITH TIME ZONE, "cancelled_by" "public"."reservations_cancelled_by_enum", "cancelled_at" TIMESTAMP WITH TIME ZONE, "outcome_recorded_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "CHK_fb64a43508de48c30f8f44a982" CHECK ("total_price_rial" >= 0), CONSTRAINT "CHK_bde9f398fb82e1b9d13cf2344d" CHECK ("end_time" > "start_time"), CONSTRAINT "PK_da95cef71b617ac35dc5bcda243" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_c42f5dcdd13d6e63ee44b4cb23" ON "reservations" ("status") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_eb7027e899ba8bd29f5bee3953" ON "reservations" ("client_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_61da871d4a11a94dbcb1b5c9dd" ON "reservations" ("provider_id", "start_time") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."clients_preferred_lang_enum" AS ENUM('en', 'fa')`,
    );
    await queryRunner.query(
      `CREATE TABLE "clients" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "phone" character varying(20) NOT NULL, "phone_verified_at" TIMESTAMP WITH TIME ZONE, "name" character varying(120), "preferred_lang" "public"."clients_preferred_lang_enum" NOT NULL DEFAULT 'fa', CONSTRAINT "PK_f1ab7cf3a5714dbc6bb4e1c28a4" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_aa22377d7d3e794ae4cd39cd9e" ON "clients" ("phone") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."notifications_recipient_type_enum" AS ENUM('client', 'provider', 'admin')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."notifications_channel_enum" AS ENUM('sms')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."notifications_template_enum" AS ENUM('otp_code', 'reservation_confirmed', 'reservation_cancelled', 'reminder_24h', 'reminder_2h', 'payout_sent', 'provider_approved', 'no_show_recorded', 'payment_issue_apology')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."notifications_status_enum" AS ENUM('pending', 'sent', 'failed')`,
    );
    await queryRunner.query(
      `CREATE TABLE "notifications" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "recipient_type" "public"."notifications_recipient_type_enum" NOT NULL, "recipient_id" uuid NOT NULL, "channel" "public"."notifications_channel_enum" NOT NULL DEFAULT 'sms', "template" "public"."notifications_template_enum" NOT NULL, "payload" jsonb NOT NULL DEFAULT '{}', "status" "public"."notifications_status_enum" NOT NULL DEFAULT 'pending', "sent_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_6a72c3c0f683f6462415e653c3a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_92f5d3a7779be163cbea7916c6" ON "notifications" ("status") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_be1d4584603bd532130ea3b152" ON "notifications" ("recipient_type", "recipient_id") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."otp_codes_purpose_enum" AS ENUM('client_login', 'provider_login', 'admin_login')`,
    );
    await queryRunner.query(
      `CREATE TABLE "otp_codes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "phone" character varying(20) NOT NULL, "purpose" "public"."otp_codes_purpose_enum" NOT NULL, "code_hash" character varying(255) NOT NULL, "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "attempts" smallint NOT NULL DEFAULT '0', "consumed_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_9d0487965ac1837d57fec4d6a26" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_4c318cbb3e55832043d8cfbc50" ON "otp_codes" ("phone", "purpose") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."refresh_tokens_subject_type_enum" AS ENUM('client', 'provider', 'admin')`,
    );
    await queryRunner.query(`CREATE TABLE "refresh_tokens" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "subject_type" "public"."refresh_tokens_subject_type_enum" NOT NULL, "client_id" uuid, "provider_id" uuid, "admin_id" uuid, "token_hash" character varying(255) NOT NULL, "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "revoked_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "CHK_e155ffa47c4d9ed6f41232dab7" CHECK (
  ("subject_type" = 'client'   AND "client_id"   IS NOT NULL AND "provider_id" IS NULL     AND "admin_id" IS NULL) OR
  ("subject_type" = 'provider' AND "provider_id" IS NOT NULL AND "client_id"   IS NULL     AND "admin_id" IS NULL) OR
  ("subject_type" = 'admin'    AND "admin_id"    IS NOT NULL AND "client_id"   IS NULL     AND "provider_id" IS NULL)
), CONSTRAINT "PK_7d8bee0204106019488c4c50ffa" PRIMARY KEY ("id"))`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_a7838d2ba25be1342091b6695f" ON "refresh_tokens" ("token_hash") `,
    );
    await queryRunner.query(
      `ALTER TABLE "provider_photos" ADD CONSTRAINT "FK_bc9ce2a637e789d71a187f66214" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "services" ADD CONSTRAINT "FK_e7a40b21f8fd548be206fcc89b2" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "working_hours" ADD CONSTRAINT "FK_935f0609390a57b0af6f8a0dcd9" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "exceptions" ADD CONSTRAINT "FK_568cace540f9fc8cea03dc48c4b" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "payout_line_items" ADD CONSTRAINT "FK_da847d26806f0cf703ded0e8484" FOREIGN KEY ("payout_id") REFERENCES "payouts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "payout_line_items" ADD CONSTRAINT "FK_723f1c64f0175b3d9a4beafdd37" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "payouts" ADD CONSTRAINT "FK_2a5a17ac78a7320401f5c0d1a6c" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservation_line_items" ADD CONSTRAINT "FK_042171579309e5da4b7842831a7" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservation_line_items" ADD CONSTRAINT "FK_356e834d5b6040f05a28a3f85ba" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "disputes" ADD CONSTRAINT "FK_53838b21e5c54fb25357a49df9b" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "disputes" ADD CONSTRAINT "FK_609f1754cf1671a50df78aafc30" FOREIGN KEY ("raised_by_client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "disputes" ADD CONSTRAINT "FK_be5eb0d6fcdb480e83635b29ccc" FOREIGN KEY ("resolved_by_admin_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "payments" ADD CONSTRAINT "FK_9ed5ff4942e09edfd44ee0ccf01" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" ADD CONSTRAINT "FK_12e918a62aff6eb6b4aba770cdc" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" ADD CONSTRAINT "FK_eb7027e899ba8bd29f5bee39531" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD CONSTRAINT "FK_795771f59bffe508b60827b01eb" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD CONSTRAINT "FK_d35720dc4770c4be6bd110d617d" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD CONSTRAINT "FK_ecd766716e82c2e0f1cf6cb6281" FOREIGN KEY ("admin_id") REFERENCES "admins"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP CONSTRAINT "FK_ecd766716e82c2e0f1cf6cb6281"`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP CONSTRAINT "FK_d35720dc4770c4be6bd110d617d"`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP CONSTRAINT "FK_795771f59bffe508b60827b01eb"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" DROP CONSTRAINT "FK_eb7027e899ba8bd29f5bee39531"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservations" DROP CONSTRAINT "FK_12e918a62aff6eb6b4aba770cdc"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payments" DROP CONSTRAINT "FK_9ed5ff4942e09edfd44ee0ccf01"`,
    );
    await queryRunner.query(
      `ALTER TABLE "disputes" DROP CONSTRAINT "FK_be5eb0d6fcdb480e83635b29ccc"`,
    );
    await queryRunner.query(
      `ALTER TABLE "disputes" DROP CONSTRAINT "FK_609f1754cf1671a50df78aafc30"`,
    );
    await queryRunner.query(
      `ALTER TABLE "disputes" DROP CONSTRAINT "FK_53838b21e5c54fb25357a49df9b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservation_line_items" DROP CONSTRAINT "FK_356e834d5b6040f05a28a3f85ba"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reservation_line_items" DROP CONSTRAINT "FK_042171579309e5da4b7842831a7"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payouts" DROP CONSTRAINT "FK_2a5a17ac78a7320401f5c0d1a6c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payout_line_items" DROP CONSTRAINT "FK_723f1c64f0175b3d9a4beafdd37"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payout_line_items" DROP CONSTRAINT "FK_da847d26806f0cf703ded0e8484"`,
    );
    await queryRunner.query(
      `ALTER TABLE "exceptions" DROP CONSTRAINT "FK_568cace540f9fc8cea03dc48c4b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "working_hours" DROP CONSTRAINT "FK_935f0609390a57b0af6f8a0dcd9"`,
    );
    await queryRunner.query(
      `ALTER TABLE "services" DROP CONSTRAINT "FK_e7a40b21f8fd548be206fcc89b2"`,
    );
    await queryRunner.query(
      `ALTER TABLE "provider_photos" DROP CONSTRAINT "FK_bc9ce2a637e789d71a187f66214"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_a7838d2ba25be1342091b6695f"`,
    );
    await queryRunner.query(`DROP TABLE "refresh_tokens"`);
    await queryRunner.query(
      `DROP TYPE "public"."refresh_tokens_subject_type_enum"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_4c318cbb3e55832043d8cfbc50"`,
    );
    await queryRunner.query(`DROP TABLE "otp_codes"`);
    await queryRunner.query(`DROP TYPE "public"."otp_codes_purpose_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_be1d4584603bd532130ea3b152"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_92f5d3a7779be163cbea7916c6"`,
    );
    await queryRunner.query(`DROP TABLE "notifications"`);
    await queryRunner.query(`DROP TYPE "public"."notifications_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."notifications_template_enum"`);
    await queryRunner.query(`DROP TYPE "public"."notifications_channel_enum"`);
    await queryRunner.query(
      `DROP TYPE "public"."notifications_recipient_type_enum"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_aa22377d7d3e794ae4cd39cd9e"`,
    );
    await queryRunner.query(`DROP TABLE "clients"`);
    await queryRunner.query(`DROP TYPE "public"."clients_preferred_lang_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_61da871d4a11a94dbcb1b5c9dd"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_eb7027e899ba8bd29f5bee3953"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_c42f5dcdd13d6e63ee44b4cb23"`,
    );
    await queryRunner.query(`DROP TABLE "reservations"`);
    await queryRunner.query(
      `DROP TYPE "public"."reservations_cancelled_by_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."reservations_status_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_32b41cdb985a296213e9a928b5"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_660a0d6acc197c5b61c12088f6"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_9ed5ff4942e09edfd44ee0ccf0"`,
    );
    await queryRunner.query(`DROP TABLE "payments"`);
    await queryRunner.query(`DROP TYPE "public"."payments_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."payments_gateway_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_0ea46f4f2225f38d127063c367"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_53838b21e5c54fb25357a49df9"`,
    );
    await queryRunner.query(`DROP TABLE "disputes"`);
    await queryRunner.query(`DROP TYPE "public"."disputes_resolution_enum"`);
    await queryRunner.query(`DROP TYPE "public"."disputes_status_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_bacf1cabdd51dca73d1a57ea66"`,
    );
    await queryRunner.query(`DROP TABLE "admins"`);
    await queryRunner.query(`DROP TABLE "reservation_line_items"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_e0fc818fbf9f1beca06f05f373"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_9252857cdfb0a6c23a0bc38684"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_adfd567f5946d614b08f7ceba6"`,
    );
    await queryRunner.query(`DROP TABLE "providers"`);
    await queryRunner.query(
      `DROP TYPE "public"."providers_preferred_lang_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."providers_subscription_status_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."providers_status_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_ee870c115116d2a6e22755d870"`,
    );
    await queryRunner.query(`DROP TABLE "payouts"`);
    await queryRunner.query(`DROP TYPE "public"."payouts_status_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_723f1c64f0175b3d9a4beafdd3"`,
    );
    await queryRunner.query(`DROP TABLE "payout_line_items"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_9ea421fc16dab383dc81c9b635"`,
    );
    await queryRunner.query(`DROP TABLE "exceptions"`);
    await queryRunner.query(`DROP TYPE "public"."exceptions_type_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_41598e061f5983b87c14ab8ca4"`,
    );
    await queryRunner.query(`DROP TABLE "working_hours"`);
    await queryRunner.query(`DROP TABLE "services"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_82b3e611e78cf12a2d8bd2a99f"`,
    );
    await queryRunner.query(`DROP TABLE "provider_photos"`);
  }
}
