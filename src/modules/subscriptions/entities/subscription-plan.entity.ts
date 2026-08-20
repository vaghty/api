import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { SubscriptionPlanCode } from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * A plan tier (revenue doc §5.3).
 *
 * A table rather than a constant because the prices have to move with
 * inflation without a deploy — the same reason every other money knob lives
 * in platform_settings.
 *
 * **Never per-seat.** The doc is emphatic that seat pricing is «کشنده» in
 * this market: a salon that hires a third stylist would see its bill rise
 * for doing the exact thing the platform wants it to do. Capacity is priced
 * through what the plan grants, not through headcount.
 */
@Entity('subscription_plans')
export class SubscriptionPlan extends BaseEntity {
  @Index({ unique: true })
  @Column({ type: 'enum', enum: SubscriptionPlanCode })
  code: SubscriptionPlanCode;

  @Column({ type: 'varchar', length: 80 })
  nameEn: string;

  @Column({ type: 'varchar', length: 80 })
  nameFa: string;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  monthlyPriceRial: number;

  /** SMS credits granted at the start of each paid period. */
  @Column({ type: 'integer', default: 0 })
  smsCreditsPerPeriod: number;

  /** Visibility credits granted at the start of each paid period. */
  @Column({ type: 'integer', default: 0 })
  visibilityCreditsPerPeriod: number;

  /**
   * Named capability flags, resolved only through EntitlementsService so no
   * feature ever tests a plan code directly. Adding a capability to a tier
   * then becomes a data change instead of a code change.
   */
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  entitlements: Record<string, boolean | number>;

  @Column({ type: 'boolean', default: true })
  active: boolean;
}
