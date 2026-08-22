import { ApiProperty } from '@nestjs/swagger';
import { Notification } from '../entities/notification.entity';
import {
  NotificationChannel,
  NotificationStatus,
  NotificationTemplate,
} from '../../../common/enums';

/**
 * One notification, as its recipient sees it (B8).
 *
 * ── WHY THIS RETURNS A TEMPLATE KEY AND A PAYLOAD, NOT A MESSAGE ──────────
 *
 * The obvious design is a `message` string. The entity deliberately does not
 * store one — it stores the template key and the variables, so that changing
 * the copy does not rewrite history, and so the same row can be rendered in
 * Farsi or English depending on who is reading it. Rendering the string here
 * would throw all of that away at the last step, and would additionally pick
 * a language using the HTTP request's resolved locale for a message that was
 * SENT in the recipient's stored `preferredLang` — so the in-app copy and
 * the SMS the same row produced could disagree.
 *
 * The frontend owns one template→copy map. It already needs one for the
 * push/SMS parity anyway.
 */
export class NotificationResponse {
  @ApiProperty() id: string;

  @ApiProperty({
    enum: NotificationTemplate,
    description: 'What happened. The key the client renders copy from.',
  })
  template: NotificationTemplate;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'Template variables — e.g. { reservationTime, clientName }. Shape ' +
      'varies by template and is documented with the copy, not here.',
  })
  payload: Record<string, unknown>;

  @ApiProperty({ enum: NotificationChannel })
  channel: NotificationChannel;

  @ApiProperty({
    enum: NotificationStatus,
    description:
      'DELIVERY state — what the SMS gateway did. Unrelated to whether the ' +
      'recipient has read it; see `readAt`.',
  })
  status: NotificationStatus;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  sentAt: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date-time',
    description: 'Null means unread. Set once and never moved by a re-read.',
  })
  readAt: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  static fromEntity(notification: Notification): NotificationResponse {
    return {
      id: notification.id,
      template: notification.template,
      payload: notification.payload,
      channel: notification.channel,
      status: notification.status,
      sentAt: notification.sentAt?.toISOString() ?? null,
      readAt: notification.readAt?.toISOString() ?? null,
      createdAt: notification.createdAt.toISOString(),
    };
  }
}

export class UnreadCountResponse {
  @ApiProperty({ description: 'Unread notifications for the caller.' })
  unread: number;
}

export class MarkReadResponse {
  @ApiProperty({
    description:
      'How many notifications actually changed. Zero is a normal answer — ' +
      'it means they were already read, not that the request failed.',
  })
  marked: number;
}
