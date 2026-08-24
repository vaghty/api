import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The `leads` table: someone on the marketing site who wants to be called back.
 *
 * ── WHY A TABLE AND NOT JUST AN SMS ───────────────────────────────────────
 *
 * The requirement was "send it to my phone, no email". A send-only path is less
 * code and loses the lead outright whenever Kavenegar is down, rate-limits us,
 * or the operator's handset drops the message — and unlike a booking, nobody
 * retries a contact form. This row is what makes a failed send replayable.
 *
 * It is also what keeps the SMS short. Persian is UCS-2 on the wire, so a
 * segment is 70 characters rather than 160; the free-text message is truncated
 * in the notification and read in full from here.
 *
 * ── WHY NOT A `notifications` ROW ─────────────────────────────────────────
 *
 * `notifications.recipient_id` is a non-null uuid paired with an
 * auth-subject type — a client, a provider or an admin. The recipient here is
 * the platform operator's own phone, read from config, which is none of those.
 * Widening the table every money path writes to, for one marketing form, is not
 * a trade worth making; `sms-templates.ts` also states that
 * NotificationsService.notify() is the only thing allowed to insert there.
 *
 * ── NOTES ON THE COLUMNS ──────────────────────────────────────────────────
 *
 * `sms_status` reuses the existing `notifications_status_enum` type rather than
 * declaring a parallel three-member enum with the same members. The two are the
 * same concept — did the gateway take it — and duplicating it would mean two
 * types to keep in step forever.
 *
 * `ip_hash` is SHA-256 of the address mixed with OTP_PEPPER, never the address.
 * Enough to answer "same submitter?" during an abuse investigation, and useless
 * to anyone who steals the table. The pepper is what stops it being reversed by
 * walking the IPv4 space, which is a table anyone can build in an afternoon.
 *
 * Written by hand, like every migration in this repo. `migration:generate` is
 * not used here, not even to check parity.
 */
export class AddLeads1787600000000 implements MigrationInterface {
  name = 'AddLeads1787600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "public"."leads_topic_enum" AS ENUM ('investment', 'partnership', 'other')
    `);
    await queryRunner.query(`
      CREATE TYPE "public"."leads_source_enum" AS ENUM ('investors_page', 'landing')
    `);

    await queryRunner.query(`
      CREATE TABLE "leads" (
        "id"          uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "created_at"  timestamptz NOT NULL DEFAULT now(),
        "updated_at"  timestamptz NOT NULL DEFAULT now(),
        "name"        varchar(60) NOT NULL,
        "phone"       varchar(16) NOT NULL,
        "topic"       "public"."leads_topic_enum" NOT NULL,
        "source"      "public"."leads_source_enum" NOT NULL,
        "message"     text,
        "ip_hash"     varchar(64),
        "sms_status"  "public"."notifications_status_enum" NOT NULL DEFAULT 'pending',
        "sms_sent_at" timestamptz
      )
    `);

    // The abuse/duplicate lookup: the most recent rows for one phone. DESC on
    // created_at because that query never wants the oldest.
    await queryRunner.query(`
      CREATE INDEX "IDX_leads_phone_created_at"
        ON "leads" ("phone", "created_at" DESC)
    `);

    // Partial: the replay query only ever asks for the ones that did not land,
    // which is the rare case. Indexing 'sent' rows would be indexing everything.
    await queryRunner.query(`
      CREATE INDEX "IDX_leads_sms_status_unsent"
        ON "leads" ("sms_status")
        WHERE "sms_status" <> 'sent'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_leads_sms_status_unsent"`);
    await queryRunner.query(`DROP INDEX "IDX_leads_phone_created_at"`);
    await queryRunner.query(`DROP TABLE "leads"`);
    await queryRunner.query(`DROP TYPE "public"."leads_source_enum"`);
    await queryRunner.query(`DROP TYPE "public"."leads_topic_enum"`);
    // notifications_status_enum is deliberately NOT dropped — it was not
    // created here and the notifications table still uses it.
  }
}
