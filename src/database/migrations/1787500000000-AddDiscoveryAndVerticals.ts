import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Discovery's schema: verticals as data, and providers on a map.
 *
 * Two changes that look unrelated and are not. `GET /public/search` is the
 * endpoint that turns Vaghty from a tool into a channel (`02-…md` §2.5, and
 * the reason `FEATURE_VISIBILITY` has been built, tested and dark since
 * Generation 3). It needs to filter by *where* and by *what kind of business*,
 * and today the schema can express neither: providers carry a free-text
 * `address` and nothing else, and "what kind of business" is a CHECK
 * constraint listing four string literals.
 *
 * ── 1. verticals ──────────────────────────────────────────────────────────
 *
 * The CHECK constraint is dropped and replaced by an FK to a seeded
 * `verticals` table. The set of legal categories moves from the schema into
 * the data, which is what makes "verticals are configuration, not code"
 * true rather than aspirational. Note the ordering below: the table is
 * created and seeded BEFORE the constraint is swapped, because every existing
 * provider row already holds one of these four slugs and the FK is validated
 * against live data the moment it is added.
 *
 * ── 2. geography ──────────────────────────────────────────────────────────
 *
 * `city`, `latitude`, `longitude`, all nullable — a provider who has not told
 * us where they are is not an error, they are simply absent from radius
 * searches. No PostGIS: at the radius a person will actually search (a
 * neighbourhood, a city), a bounding-box prefilter on a plain btree index
 * followed by an exact haversine in the ORDER BY is correct to within metres
 * and costs one index instead of an extension the ops runbook would have to
 * carry forever. `CHK_providers_geo_pair` forbids half a coordinate: a row
 * with a latitude and no longitude is not partially locatable, it is a bug
 * that would silently place the provider on the Greenwich meridian.
 *
 * ── 3. notifications.read_at ──────────────────────────────────────────────
 *
 * B8 needs an inbox and the table only has a delivery status. `read_at` is
 * added here beside a partial index over the exact predicate the unread count
 * uses, so rows already read cost nothing to skip — the same shape as
 * `IDX_reviews_provider_visible`. That count runs on every poll of the
 * provider app's bell, which makes it the most frequently executed query this
 * migration is responsible for.
 */
export class AddDiscoveryAndVerticals1787500000000 implements MigrationInterface {
  name = 'AddDiscoveryAndVerticals1787500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "verticals" (
        "slug" character varying(30) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "name_en" character varying(80) NOT NULL,
        "name_fa" character varying(80) NOT NULL,
        "default_duration_min" integer NOT NULL DEFAULT 30,
        "icon_name" character varying(40),
        "sort_order" integer NOT NULL DEFAULT 0,
        "is_active" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_verticals" PRIMARY KEY ("slug")
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_verticals_is_active" ON "verticals" ("is_active")`,
    );

    // Seeded in the migration, not in seed-mock-data, because these four rows
    // are referential integrity for every existing provider row — the FK below
    // fails without them. A seed script is optional by definition; this is not.
    await queryRunner.query(`
      INSERT INTO "verticals" ("slug", "name_en", "name_fa", "default_duration_min", "icon_name", "sort_order")
      VALUES
        ('barber',        'Barber',        'آرایشگر',      30, 'scissors', 10),
        ('makeup_artist', 'Makeup Artist', 'آرایشگر عروس', 90, 'sparkles', 20),
        ('tattoo_artist', 'Tattoo Artist', 'تتوکار',      120, 'pen-tool', 30),
        ('other',         'Other',         'سایر',         30, 'store',    99)
    `);

    // The constraint name is the hash TypeORM generated in InitialSchema.
    // Dropped IF EXISTS so a database restored from a dump that predates it
    // does not fail the whole migration on a constraint that was never there.
    await queryRunner.query(
      `ALTER TABLE "providers" DROP CONSTRAINT IF EXISTS "CHK_6fca6bb658590bbe8c80cd42aa"`,
    );
    await queryRunner.query(`
      ALTER TABLE "providers"
        ADD CONSTRAINT "FK_providers_vertical" FOREIGN KEY ("category")
        REFERENCES "verticals"("slug") ON DELETE RESTRICT ON UPDATE CASCADE
    `);

    await queryRunner.query(`
      ALTER TABLE "providers"
        ADD "city" character varying(80),
        ADD "latitude" double precision,
        ADD "longitude" double precision
    `);

    await queryRunner.query(`
      ALTER TABLE "providers"
        ADD CONSTRAINT "CHK_providers_geo_pair"
        CHECK (("latitude" IS NULL) = ("longitude" IS NULL)),
        ADD CONSTRAINT "CHK_providers_lat_range"
        CHECK ("latitude" IS NULL OR ("latitude" BETWEEN -90 AND 90)),
        ADD CONSTRAINT "CHK_providers_lng_range"
        CHECK ("longitude" IS NULL OR ("longitude" BETWEEN -180 AND 180))
    `);

    // Both partial over `status = 'approved'`: search never sees any other
    // provider, so indexing them would be paying to skip rows that are already
    // excluded. The city index leads with `city` because it is an equality
    // filter; `category` follows for the common "barbers in Tehran" query.
    await queryRunner.query(`
      CREATE INDEX "IDX_providers_discovery_city"
        ON "providers" ("city", "category")
        WHERE "status" = 'approved'
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_providers_discovery_geo"
        ON "providers" ("latitude", "longitude")
        WHERE "status" = 'approved' AND "latitude" IS NOT NULL
    `);

    // Trigram index for the free-text `q` leg of search. pg_trgm makes
    // ILIKE '%…%' index-backed instead of a sequential scan over every
    // approved provider — the difference between search staying usable at
    // 10,000 providers and not.
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pg_trgm"`);
    await queryRunner.query(`
      CREATE INDEX "IDX_providers_display_name_trgm"
        ON "providers" USING gin ("display_name" gin_trgm_ops)
    `);

    // B8 needs a read/unread concept and there is none: `NotificationStatus`
    // tracks DELIVERY (pending → sent → failed), which is the platform's view
    // of the SMS gateway, not the provider's view of their own inbox. A
    // notification can be `sent` and unread, or `failed` and — reasonably —
    // still shown in the bell. Conflating the two would mean an SMS retry
    // marking a message unread again.
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "read_at" TIMESTAMP WITH TIME ZONE`,
    );

    await queryRunner.query(`
      CREATE INDEX "IDX_notifications_unread"
        ON "notifications" ("recipient_type", "recipient_id", "created_at" DESC)
        WHERE "read_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_notifications_unread"`);
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN IF EXISTS "read_at"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_providers_display_name_trgm"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_providers_discovery_geo"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_providers_discovery_city"`);
    await queryRunner.query(`
      ALTER TABLE "providers"
        DROP CONSTRAINT IF EXISTS "CHK_providers_lng_range",
        DROP CONSTRAINT IF EXISTS "CHK_providers_lat_range",
        DROP CONSTRAINT IF EXISTS "CHK_providers_geo_pair"
    `);
    await queryRunner.query(
      `ALTER TABLE "providers" DROP COLUMN IF EXISTS "longitude", DROP COLUMN IF EXISTS "latitude", DROP COLUMN IF EXISTS "city"`,
    );
    await queryRunner.query(
      `ALTER TABLE "providers" DROP CONSTRAINT IF EXISTS "FK_providers_vertical"`,
    );
    await queryRunner.query(
      `ALTER TABLE "providers" ADD CONSTRAINT "CHK_6fca6bb658590bbe8c80cd42aa" CHECK ("category" IN ('barber', 'tattoo_artist', 'makeup_artist', 'other'))`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "verticals"`);
  }
}
