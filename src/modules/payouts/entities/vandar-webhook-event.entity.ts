import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * Raw log of everything Vandar POSTs to our notify_url.
 *
 * Vandar documents no payload schema and no signature scheme for this
 * callback (docs/vandar.md §5.4), so it is treated as an unauthenticated
 * stranger telling us something might have changed. The body is stored
 * verbatim and the only action taken is to poll the authoritative endpoint.
 *
 * The log exists precisely because the format is undocumented: when Vandar
 * eventually tells us what they send, or changes it, these rows are the only
 * record of what actually arrived.
 */
@Entity('vandar_webhook_events')
export class VandarWebhookEvent extends BaseEntity {
  /** Best-effort extraction; null when the payload does not contain one. */
  @Index()
  @Column({ type: 'varchar', length: 64, nullable: true })
  trackId: string | null;

  @Column({ type: 'jsonb' })
  payload: Record<string, unknown>;

  /** Set once a poll has been enqueued for this event. */
  @Column({ type: 'timestamptz', nullable: true })
  processedAt: Date | null;
}
