import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stores the live Vandar Bearer token pair.
 *
 * Needed because the pair ROTATES: Vandar's access token lives 5 days and its
 * refresh token 10, and refreshing invalidates the old one. A running process
 * cannot write the new pair back into `.env`, so an env-only setup works for
 * five days and then stops — most likely mid-payout, days after the deploy
 * that appeared to succeed. Env supplies only the bootstrap pair; this table
 * is authoritative from the first rotation onward.
 *
 * Deliberately not append-only, unlike platform_settings: these are live
 * credentials, and retaining every superseded secret is a liability with no
 * audit value. `rotation_count` and `last_rotated_at` keep the operationally
 * useful part without keeping the secrets themselves.
 */
export class AddVandarCredentials1784600200000 implements MigrationInterface {
  name = 'AddVandarCredentials1784600200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "vandar_credentials" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"business_name" character varying(120) NOT NULL, ` +
        `"access_token" text NOT NULL, ` +
        `"refresh_token" text NOT NULL, ` +
        `"access_token_expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, ` +
        `"refresh_token_expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, ` +
        `"last_rotated_at" TIMESTAMP WITH TIME ZONE, ` +
        `"rotation_count" integer NOT NULL DEFAULT 0, ` +
        `CONSTRAINT "PK_vandar_credentials" PRIMARY KEY ("id"))`,
    );
    // Unique on the business name: it is both the natural key and what makes
    // the seed's ON CONFLICT DO NOTHING able to protect a rotated pair.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_vandar_credentials_business" ` +
        `ON "vandar_credentials" ("business_name")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."UQ_vandar_credentials_business"`,
    );
    await queryRunner.query(`DROP TABLE "vandar_credentials"`);
  }
}
