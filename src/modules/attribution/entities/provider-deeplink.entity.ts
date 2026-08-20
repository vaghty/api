import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from '../../providers/entities/provider.entity';

/**
 * A provider's own shareable booking link. Bookings that arrive through one
 * are always 0% commission — the second half of the "we do not charge you for
 * clients you brought" promise (docs/سند-مدل-درآمدی-Vaghty.md §6.1).
 *
 * Several links per provider on purpose: a salon can hand a different one to
 * Instagram, to its WhatsApp group, and to printed cards, and then see which
 * actually moved bookings. That reporting is the reason `clickCount` exists.
 *
 * The token is stored in plaintext, like Provider.calendarFeedToken and for
 * the same reason: it is a sharing handle, not a credential. It grants
 * nothing beyond "attribute this booking to the provider", and the worst a
 * leaked one can do is waive a commission the provider was already free to
 * waive.
 */
@Entity('provider_deeplinks')
export class ProviderDeeplink extends BaseEntity {
  @ManyToOne(() => Provider, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 64 })
  token: string;

  /** What the provider calls this link — "instagram bio", "shop cards". */
  @Column({ type: 'varchar', length: 120, nullable: true })
  label: string | null;

  @Column({ type: 'int', default: 0 })
  clickCount: number;

  /** Revoked links stop attributing but are never deleted: past bookings reference them. */
  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
}
