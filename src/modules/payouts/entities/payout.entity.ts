import {
  Entity,
  Column,
  ManyToOne,
  JoinColumn,
  OneToMany,
  Index,
  Check,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from '../../providers/entities/provider.entity';
import { PayoutLineItem } from './payout-line-item.entity';
import { PayoutStatus } from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

@Entity('payouts')
@Index(['providerId', 'periodStart', 'periodEnd'])
// A wallet drain covers "everything owed as of now", so start and end are
// the same day. Historical period-based payouts still satisfy this.
@Check(`"period_end" >= "period_start"`)
@Check(`"total_amount_rial" >= 0`)
export class Payout extends BaseEntity {
  @ManyToOne(() => Provider, (provider) => provider.payouts, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  @Column({ type: 'date' })
  periodStart: string;

  @Column({ type: 'date' })
  periodEnd: string;

  /** Sum of the line items' amountRial — denormalized for fast reads, always reconstructible from PayoutLineItem. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  totalAmountRial: number;

  @Column({ type: 'enum', enum: PayoutStatus, default: PayoutStatus.PENDING })
  status: PayoutStatus;

  @Column({ type: 'timestamptz', nullable: true })
  paidAt: Date | null;

  @OneToMany(() => PayoutLineItem, (lineItem) => lineItem.payout, {
    cascade: true,
  })
  lineItems: PayoutLineItem[];
}
