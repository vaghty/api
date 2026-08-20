import { Entity, Column, Index, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from '../../providers/entities/provider.entity';
import {
  VisibilityPlacementStatus,
  VisibilityPlacementType,
  VisibilityPricingModel,
} from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * A paid placement (revenue doc §5.1): top of a neighbourhood, top of a
 * category, a badge, or a promo campaign.
 *
 * Budget is enforced by the platform, not by trust. `spentRial` never
 * exceeds `budgetRial`; the placement flips to EXHAUSTED instead. A salon
 * that budgets 2M Toman must never see 3M — overspending someone else's
 * money is the fastest way to lose a small business's custom.
 */
@Entity('visibility_placements')
@Index(['status', 'startsAt', 'endsAt'])
export class VisibilityPlacement extends BaseEntity {
  @Index()
  @Column({ type: 'uuid' })
  providerId: string;

  @ManyToOne(() => Provider, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'enum', enum: VisibilityPlacementType })
  type: VisibilityPlacementType;

  @Column({ type: 'enum', enum: VisibilityPricingModel })
  pricingModel: VisibilityPricingModel;

  @Column({
    type: 'enum',
    enum: VisibilityPlacementStatus,
    default: VisibilityPlacementStatus.DRAFT,
  })
  status: VisibilityPlacementStatus;

  /**
   * Where it applies — a neighbourhood slug or a category slug. Null means
   * platform-wide, which only a badge realistically is.
   */
  @Column({ type: 'varchar', length: 120, nullable: true })
  scope: string | null;

  @Column({ type: 'timestamptz' })
  startsAt: Date;

  @Column({ type: 'timestamptz' })
  endsAt: Date;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  budgetRial: number;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  spentRial: number;

  /** Charged per booking attributed to the placement, under CPA. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  cpaRial: number;

  /** Charged once for the window, under TIME. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  flatPriceRial: number;

  /** Higher wins a contested slot. Ties break on earliest start. */
  @Column({ type: 'integer', default: 0 })
  priority: number;

  @Column({ type: 'integer', default: 0 })
  impressions: number;

  @Column({ type: 'integer', default: 0 })
  conversions: number;
}
