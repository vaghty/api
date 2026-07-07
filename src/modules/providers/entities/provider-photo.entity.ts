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
}
