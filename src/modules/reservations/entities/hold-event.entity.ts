import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from '../../providers/entities/provider.entity';

/**
 * Logs a slot hold's creation and, if it happens, its unpaid expiry
 * (docs/final-product.md §14/§19 — "the 10-minute hold already exists but
 * expires silently; logging its creation and unpaid expiry is what later
 * enables abandoned-hold recovery"). Pure instrumentation: nothing reads
 * this table yet in this pass — the abandoned-hold-recovery SMS campaign
 * that consumes it is explicitly a post-pilot fast-follow
 * (docs/roadmap-v2-marketplace.md §5), not V1 scope. One row is written at
 * hold creation (`expiredUnpaid: false`) and, ONLY if the hold-expiry queue
 * job fires before payment, that same row is updated to `expiredUnpaid:
 * true` — a hold that converts to a paid reservation simply keeps its
 * initial row forever, which is exactly the correct signal ("did not expire
 * unpaid").
 */
@Entity('hold_events')
@Index(['providerId', 'createdAt'])
export class HoldEvent extends BaseEntity {
  @ManyToOne(() => Provider, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  /** The reservation this hold produced — the join key an abandoned-hold-recovery job would use to reach the client and the slot's details. */
  @Column({ type: 'uuid' })
  reservationId: string;

  @Column({ type: 'timestamptz' })
  slotStart: Date;

  @Column({ type: 'boolean', default: false })
  expiredUnpaid: boolean;
}
