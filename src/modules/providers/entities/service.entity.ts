import { Entity, Column, ManyToOne, JoinColumn, Check } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from './provider.entity';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

@Entity('services')
@Check(`"duration_min" > 0`)
@Check(`"price_rial" >= 0`)
@Check(`"deposit_floor_bp" >= 0 AND "deposit_floor_bp" <= 10000`)
export class Service extends BaseEntity {
  @ManyToOne(() => Provider, (provider) => provider.services, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'int' })
  durationMin: number;

  /** Always Rial (the base unit), never Toman — see the product spec's note on exactly this gotcha. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  priceRial: number;

  /**
   * Soft-delete flag. Never hard-delete a service that any reservation has
   * ever referenced — see ReservationLineItem for why (price/duration are
   * snapshotted there precisely so this row can be safely deactivated later
   * without corrupting historical reservations).
   */
  @Column({ type: 'boolean', default: true })
  active: boolean;

  /**
   * true (default): the client prepays the full price at booking — the
   * no-show guarantee's mechanism (docs/final-product.md §17). false: only
   * an allocation/deposit amount is charged now (that amount lives at the
   * booking layer, not here — this flag is a per-service switch, not a
   * price override), and the rest settles with the provider at the visit.
   * Lowers upfront friction for casual/low-stakes services while keeping a
   * no-show cost in place. Purely a provider-facing lever in v1; the
   * allocation-amount UI/logic itself is out of this pass's scope.
   */
  @Column({ type: 'boolean', default: true })
  isFullPrice: boolean;

  /**
   * How much of this service's price the client must put down, in basis
   * points (3000 = 30%). Layer two of the three-layer deposit rule
   * (docs/سند-مدل-درآمدی-Vaghty.md §2.1): the platform sets an absolute
   * floor, the provider raises it per service, and the client then chooses
   * anything from there up to 100%.
   *
   * Layer two is the one that earns its keep. A flat platform-wide 30% would
   * leave a salon that blocks four hours and buys expensive materials for a
   * bridal package exactly as exposed as one doing a fifteen-minute trim —
   * and it is the same number that later decides the cancellation penalty,
   * so raising it buys protection at both ends at once.
   *
   * Never trusted on its own: the effective floor is the strictest of this,
   * the platform minimum, and the client's own credibility floor. See
   * pricing/deposit.calculator.ts.
   */
  @Column({ type: 'int', default: 3000 })
  depositFloorBp: number;
}
