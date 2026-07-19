import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Provider-facing reminder templates.
 *
 * The client already receives 24h/2h reminders; the provider received nothing
 * between the booking-confirmed SMS and the appointment itself. SMS is the
 * only notification channel that is reliable on every phone in this market —
 * subscribed-calendar alarms are ignored by most clients, and web push needs
 * an installed PWA on iOS — so this is the channel a provider actually
 * depends on to not miss an appointment.
 *
 * Separate templates rather than reusing the client ones because the copy is
 * not symmetrical: a client is reminded who they are visiting, a provider who
 * is coming to them.
 *
 * `ALTER TYPE ... ADD VALUE` is safe inside a transaction on PG12+ as long as
 * the new value is not also *used* in that transaction. It is not here — the
 * first rows referencing these values are written at runtime.
 */
export class AddProviderReminderTemplates1784500100000
  implements MigrationInterface
{
  name = 'AddProviderReminderTemplates1784500100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "notifications_template_enum" ADD VALUE IF NOT EXISTS 'provider_reminder_24h'`,
    );
    await queryRunner.query(
      `ALTER TYPE "notifications_template_enum" ADD VALUE IF NOT EXISTS 'provider_reminder_2h'`,
    );
  }

  public async down(): Promise<void> {
    // Postgres cannot drop a value from an enum type. Reversing this would
    // mean recreating the type and rewriting every dependent column — far
    // more destructive than leaving two unused labels in place.
  }
}
