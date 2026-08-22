import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Client reviews of completed visits.
 *
 * Three constraints carry the design, and all three are in the database rather
 * than only in the service, because they are the kind of thing that has to
 * hold against a bad backfill or a manual fix-up:
 *
 * 1. `UQ_reviews_reservation` — one review per reservation. This is what makes
 *    a rating trustworthy: it cannot exist without a paid, completed visit.
 * 2. `CHK_reviews_rating_range` — 1..5. A zero or a six would silently skew
 *    every average that ever reads it.
 * 3. `IDX_reviews_provider_visible` — a partial index over the exact predicate
 *    both public reads use (`provider_id = ? AND hidden_at IS NULL`). Partial
 *    rather than full so hidden rows cost nothing to skip.
 */
export class AddReviews1787400100000 implements MigrationInterface {
  name = 'AddReviews1787400100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "reviews" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "reservation_id" uuid NOT NULL,
        "client_id" uuid NOT NULL,
        "provider_id" uuid NOT NULL,
        "rating" smallint NOT NULL,
        "comment" text,
        "hidden_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_reviews" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(
      `ALTER TABLE "reviews" ADD CONSTRAINT "UQ_reviews_reservation" UNIQUE ("reservation_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "reviews" ADD CONSTRAINT "CHK_reviews_rating_range" CHECK ("rating" BETWEEN 1 AND 5)`,
    );

    // RESTRICT, like disputes and payments: a review is a record the database
    // should refuse to lose, not one to cascade away with its reservation.
    await queryRunner.query(`
      ALTER TABLE "reviews"
        ADD CONSTRAINT "FK_reviews_reservation" FOREIGN KEY ("reservation_id")
        REFERENCES "reservations"("id") ON DELETE RESTRICT,
        ADD CONSTRAINT "FK_reviews_client" FOREIGN KEY ("client_id")
        REFERENCES "clients"("id") ON DELETE RESTRICT,
        ADD CONSTRAINT "FK_reviews_provider" FOREIGN KEY ("provider_id")
        REFERENCES "providers"("id") ON DELETE RESTRICT
    `);

    await queryRunner.query(`
      CREATE INDEX "IDX_reviews_provider_visible"
        ON "reviews" ("provider_id", "created_at" DESC)
        WHERE "hidden_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_reviews_provider_visible"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "reviews"`);
  }
}
