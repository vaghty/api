import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Admin } from '../../admin/entities/admin.entity';
import { RefundRequestStatus } from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * An admin sending money back to the card it came from.
 *
 * Deliberately NOT the ordinary refund path. A client who cancels gets wallet
 * credit — an internal ledger movement that touches no gateway and costs
 * nothing. This exists for the cases where the money genuinely has to leave
 * the platform: a dispute resolved in the client's favour who does not want
 * credit, or a goodwill decision.
 *
 * Always attributed to the admin who authorised it. Money leaving the system
 * on someone's say-so should record whose.
 */
@Entity('refund_requests')
export class RefundRequest extends BaseEntity {
  @Index()
  @Column({ type: 'uuid' })
  paymentId: string;

  /** Who the money goes back to, so the debit hits the right wallet. */
  @Column({ type: 'uuid' })
  clientId: string;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  amountRial: number;

  /** The gateway's fee for the refund, recorded as an expense on completion. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  wageRial: number;

  @Column({
    type: 'enum',
    enum: RefundRequestStatus,
    default: RefundRequestStatus.PENDING,
  })
  status: RefundRequestStatus;

  @Column({ type: 'varchar', length: 64, nullable: true })
  gatewayRefundId: string | null;

  @ManyToOne(() => Admin, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'requested_by_admin_id' })
  requestedByAdmin: Admin;

  @Column({ type: 'uuid' })
  requestedByAdminId: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  reason: string | null;
}
