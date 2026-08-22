import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from './provider.entity';

@Entity('provider_photos')
@Index(['providerId', 'sortOrder'])
export class ProviderPhoto extends BaseEntity {
  @ManyToOne(() => Provider, (provider) => provider.photos, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  @Column({ type: 'varchar', length: 500 })
  url: string;

  /** Controls display order in the portfolio gallery — matters most for tattoo/makeup profiles. */
  @Column({ type: 'int', default: 0 })
  sortOrder: number;

  /**
   * WebP derivatives keyed by role — `{ thumb: url, card: url, full: url }`.
   *
   * NULLABLE on purpose, and it stays that way. Rows written before D3-T06
   * have no derivatives, and a photo whose source was narrower than 800px
   * legitimately has only `thumb`. Both cases must render, so every consumer
   * treats this as a progressive enhancement over `url` rather than as a
   * guaranteed set — `url` remains the one field that is always there.
   */
  @Column({ type: 'jsonb', nullable: true })
  variants: Record<string, string> | null;
}
