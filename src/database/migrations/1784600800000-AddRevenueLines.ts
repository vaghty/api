import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Subscriptions, provider credits, and paid visibility placements
 * (revenue doc §5). All four tables ship with their features flagged off.
 *
 * Two constraints here carry product rules rather than data hygiene:
 *
 *  - `CHK_provider_credit_balances_non_negative` is the overage policy. The
 *    revenue doc requires running out of credits to *block* rather than
 *    bill, and a database constraint is the only version of that promise a
 *    future caller cannot accidentally opt out of.
 *  - `CHK_visibility_placements_budget` stops a campaign from outspending
 *    the budget its owner set. Overspending someone else's money is the
 *    fastest way to lose a small business's custom.
 */
export class AddRevenueLines1784600800000 implements MigrationInterface {
  name = 'AddRevenueLines1784600800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."subscription_plans_code_enum" AS ENUM('free', 'pro', 'chain')`,
    );
    await queryRunner.query(
      `CREATE TABLE "subscription_plans" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"code" "public"."subscription_plans_code_enum" NOT NULL, ` +
        `"name_en" character varying(80) NOT NULL, ` +
        `"name_fa" character varying(80) NOT NULL, ` +
        `"monthly_price_rial" bigint NOT NULL DEFAULT 0, ` +
        `"sms_credits_per_period" integer NOT NULL DEFAULT 0, ` +
        `"visibility_credits_per_period" integer NOT NULL DEFAULT 0, ` +
        `"entitlements" jsonb NOT NULL DEFAULT '{}'::jsonb, ` +
        `"active" boolean NOT NULL DEFAULT true, ` +
        `CONSTRAINT "PK_subscription_plans" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_subscription_plans_code" ON "subscription_plans" ("code")`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."provider_subscriptions_plan_code_enum" AS ENUM('free', 'pro', 'chain')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."provider_subscriptions_status_enum" AS ENUM(` +
        `'trialing', 'active', 'expired', 'suspended')`,
    );
    await queryRunner.query(
      `CREATE TABLE "provider_subscriptions" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"provider_id" uuid NOT NULL, ` +
        `"plan_code" "public"."provider_subscriptions_plan_code_enum" NOT NULL, ` +
        `"status" "public"."provider_subscriptions_status_enum" NOT NULL DEFAULT 'trialing', ` +
        `"period_start" TIMESTAMP WITH TIME ZONE NOT NULL, ` +
        `"period_end" TIMESTAMP WITH TIME ZONE NOT NULL, ` +
        `"auto_renew" boolean NOT NULL DEFAULT true, ` +
        `"last_charged_rial" bigint NOT NULL DEFAULT 0, ` +
        `"last_renewed_at" TIMESTAMP WITH TIME ZONE, ` +
        `"cancelled_at" TIMESTAMP WITH TIME ZONE, ` +
        `CONSTRAINT "CHK_provider_subscriptions_period" CHECK ("period_end" > "period_start"), ` +
        `CONSTRAINT "PK_provider_subscriptions" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_provider_subscriptions_provider" ON "provider_subscriptions" ("provider_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_provider_subscriptions_period_end" ON "provider_subscriptions" ("period_end")`,
    );
    await queryRunner.query(
      `ALTER TABLE "provider_subscriptions" ADD CONSTRAINT "FK_provider_subscriptions_provider" ` +
        `FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."provider_credit_entries_kind_enum" AS ENUM('sms', 'visibility')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."provider_credit_entries_reason_enum" AS ENUM(` +
        `'plan_grant', 'pack_purchase', 'consumption', 'admin_adjustment', 'expiry')`,
    );
    await queryRunner.query(
      `CREATE TABLE "provider_credit_entries" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"provider_id" uuid NOT NULL, ` +
        `"kind" "public"."provider_credit_entries_kind_enum" NOT NULL, ` +
        `"delta_credits" integer NOT NULL, ` +
        `"reason" "public"."provider_credit_entries_reason_enum" NOT NULL, ` +
        `"idempotency_key" character varying(160) NOT NULL, ` +
        `"note" character varying(255), ` +
        // An entry that moves nothing is noise in a table whose whole
        // purpose is explaining movements.
        `CONSTRAINT "CHK_provider_credit_entries_delta" CHECK ("delta_credits" <> 0), ` +
        `CONSTRAINT "PK_provider_credit_entries" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_provider_credit_entries_key" ON "provider_credit_entries" ("idempotency_key")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_provider_credit_entries_lookup" ON "provider_credit_entries" ` +
        `("provider_id", "kind", "created_at")`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."provider_credit_balances_kind_enum" AS ENUM('sms', 'visibility')`,
    );
    await queryRunner.query(
      `CREATE TABLE "provider_credit_balances" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"provider_id" uuid NOT NULL, ` +
        `"kind" "public"."provider_credit_balances_kind_enum" NOT NULL, ` +
        `"balance" integer NOT NULL DEFAULT 0, ` +
        // The overage rule, in the database: running out blocks, never bills.
        `CONSTRAINT "CHK_provider_credit_balances_non_negative" CHECK ("balance" >= 0), ` +
        `CONSTRAINT "PK_provider_credit_balances" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_provider_credit_balances_owner" ON "provider_credit_balances" ` +
        `("provider_id", "kind")`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."visibility_placements_type_enum" AS ENUM(` +
        `'neighborhood_top', 'category_top', 'badge', 'promo_campaign')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."visibility_placements_pricing_model_enum" AS ENUM('cpa', 'time')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."visibility_placements_status_enum" AS ENUM(` +
        `'draft', 'active', 'paused', 'exhausted', 'ended')`,
    );
    await queryRunner.query(
      `CREATE TABLE "visibility_placements" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"provider_id" uuid NOT NULL, ` +
        `"type" "public"."visibility_placements_type_enum" NOT NULL, ` +
        `"pricing_model" "public"."visibility_placements_pricing_model_enum" NOT NULL, ` +
        `"status" "public"."visibility_placements_status_enum" NOT NULL DEFAULT 'draft', ` +
        `"scope" character varying(120), ` +
        `"starts_at" TIMESTAMP WITH TIME ZONE NOT NULL, ` +
        `"ends_at" TIMESTAMP WITH TIME ZONE NOT NULL, ` +
        `"budget_rial" bigint NOT NULL DEFAULT 0, ` +
        `"spent_rial" bigint NOT NULL DEFAULT 0, ` +
        `"cpa_rial" bigint NOT NULL DEFAULT 0, ` +
        `"flat_price_rial" bigint NOT NULL DEFAULT 0, ` +
        `"priority" integer NOT NULL DEFAULT 0, ` +
        `"impressions" integer NOT NULL DEFAULT 0, ` +
        `"conversions" integer NOT NULL DEFAULT 0, ` +
        `CONSTRAINT "CHK_visibility_placements_window" CHECK ("ends_at" > "starts_at"), ` +
        // A campaign may never outspend the budget its owner set. Zero
        // means uncapped, which only an internal placement should ever be.
        `CONSTRAINT "CHK_visibility_placements_budget" ` +
        `CHECK ("budget_rial" = 0 OR "spent_rial" <= "budget_rial"), ` +
        `CONSTRAINT "PK_visibility_placements" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_visibility_placements_provider" ON "visibility_placements" ("provider_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_visibility_placements_eligible" ON "visibility_placements" ` +
        `("status", "starts_at", "ends_at")`,
    );
    await queryRunner.query(
      `ALTER TABLE "visibility_placements" ADD CONSTRAINT "FK_visibility_placements_provider" ` +
        `FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    // Seed the three tiers. Prices are a starting point, not a commitment —
    // they live in a table precisely so inflation can be answered without a
    // deploy. Never per-seat: capacity is priced through what a plan grants.
    await queryRunner.query(
      `INSERT INTO "subscription_plans" ` +
        `("code", "name_en", "name_fa", "monthly_price_rial", "sms_credits_per_period", ` +
        `"visibility_credits_per_period", "entitlements") VALUES ` +
        `('free', 'Free', 'رایگان', 0, 0, 0, ` +
        `'{"marketing_sms": false, "visibility_placements": false, "advanced_analytics": false, "staff_calendars": 1}'::jsonb), ` +
        `('pro', 'Professional', 'حرفه‌ای', 9900000, 300, 1, ` +
        `'{"marketing_sms": true, "visibility_placements": true, "advanced_analytics": true, "staff_calendars": 5}'::jsonb), ` +
        `('chain', 'Chain', 'زنجیره‌ای', 29900000, 1500, 5, ` +
        `'{"marketing_sms": true, "visibility_placements": true, "advanced_analytics": true, "staff_calendars": 50}'::jsonb)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "visibility_placements"`);
    await queryRunner.query(
      `DROP TYPE "public"."visibility_placements_status_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."visibility_placements_pricing_model_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."visibility_placements_type_enum"`,
    );
    await queryRunner.query(`DROP TABLE "provider_credit_balances"`);
    await queryRunner.query(
      `DROP TYPE "public"."provider_credit_balances_kind_enum"`,
    );
    await queryRunner.query(`DROP TABLE "provider_credit_entries"`);
    await queryRunner.query(
      `DROP TYPE "public"."provider_credit_entries_reason_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."provider_credit_entries_kind_enum"`,
    );
    await queryRunner.query(`DROP TABLE "provider_subscriptions"`);
    await queryRunner.query(
      `DROP TYPE "public"."provider_subscriptions_status_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."provider_subscriptions_plan_code_enum"`,
    );
    await queryRunner.query(`DROP TABLE "subscription_plans"`);
    await queryRunner.query(
      `DROP TYPE "public"."subscription_plans_code_enum"`,
    );
  }
}
