import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Secret path segment for a provider's read-only iCalendar subscription feed
 * (`/api/v1/calendar/{token}.ics`).
 *
 * Nullable: the feed is opt-in, and null means "never enabled or since
 * revoked". Unique because the token is the sole credential the feed URL
 * carries — a collision would hand one provider another's calendar. The
 * unique index also gives the lookup on every feed fetch an index to use
 * rather than a sequential scan.
 */
export class AddProviderCalendarFeedToken1784500000000
  implements MigrationInterface
{
  name = 'AddProviderCalendarFeedToken1784500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "providers" ADD COLUMN "calendar_feed_token" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "providers" ADD CONSTRAINT "UQ_providers_calendar_feed_token" UNIQUE ("calendar_feed_token")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "providers" DROP CONSTRAINT "UQ_providers_calendar_feed_token"`,
    );
    await queryRunner.query(
      `ALTER TABLE "providers" DROP COLUMN "calendar_feed_token"`,
    );
  }
}
