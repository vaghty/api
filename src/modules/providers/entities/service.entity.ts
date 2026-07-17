import { Entity, Column, ManyToOne, JoinColumn, Check } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from './provider.entity';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

@Entity('services')
@Check(`"duration_min" > 0`)
@Check(`"price_rial" >= 0`)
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
}
