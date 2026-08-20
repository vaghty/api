import { Entity, Column, ManyToOne, JoinColumn, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from '../../providers/entities/provider.entity';

/**
 * Phone numbers a provider declares as their own existing clients, so those
 * bookings never attract the first-booking commission.
 *
 * This is one of the two exemptions that make the revenue model sellable
 * (docs/سند-مدل-درآمدی-Vaghty.md §6.1): a salon that brings its own client
 * pays nothing, so there is no motive to route bookings around the platform.
 *
 * ── The abuse it has to survive ───────────────────────────────────────────
 * A provider could otherwise upload every client's number the day after they
 * book and never pay commission again. So a roster entry only suppresses
 * commission when it was registered BEFORE that client's first booking with
 * this provider — `registeredAt` is the whole point of the row, not
 * bookkeeping. It is compared against the booking, never against "now".
 *
 * Append-only for the same reason: deleting and re-adding an entry would
 * reset its timestamp and reopen the hole, so removal is a soft
 * `revokedAt` and the original registration date survives.
 */
@Entity('provider_known_clients')
@Unique('UQ_provider_known_client_phone', ['providerId', 'phone'])
@Index(['phone'])
export class ProviderKnownClient extends BaseEntity {
  @ManyToOne(() => Provider, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  /** Normalized E.164, matching Client.phone so the lookup is a plain equality. */
  @Column({ type: 'varchar', length: 20 })
  phone: string;

  /** Optional label the provider recognises them by; never shown to the client. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  label: string | null;

  /**
   * The load-bearing timestamp. Distinct from `createdAt` only in intent:
   * this is the value the commission rule compares against, and naming it
   * explicitly keeps that visible at the call site.
   */
  @Column({ type: 'timestamptz', default: () => 'now()' })
  registeredAt: Date;

  /** Soft removal — the row stays so its registration date cannot be reset. */
  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
}
