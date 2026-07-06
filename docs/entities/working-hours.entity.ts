import { Entity, Column, ManyToOne, JoinColumn, Index, Check } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from './provider.entity';

/**
 * One row per open time range. A day with zero rows is closed that day — there
 * is no separate `isClosed` flag, so the data can't disagree with itself (e.g.
 * isClosed=true but rows still present). A provider with a lunch break just
 * has two rows for that day of week (e.g. 09:00–13:00 and 15:00–20:00).
 *
 * The no-overlap guarantee (two ranges for the same provider+day can't overlap)
 * is enforced by a Postgres EXCLUDE constraint added in the initial migration,
 * not by decorators — see migrations/1700000000000-AddExclusionConstraints.ts.
 */
@Entity('working_hours')
@Index(['providerId', 'dayOfWeek'])
@Check(`"end_time" > "start_time"`)
export class WorkingHours extends BaseEntity {
  @ManyToOne(() => Provider, (provider) => provider.workingHours, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  /** 0 = Sunday .. 6 = Saturday. Adjust in the API/DTO layer if you want a different week start displayed. */
  @Column({ type: 'smallint' })
  dayOfWeek: number;

  @Column({ type: 'time' })
  startTime: string;

  @Column({ type: 'time' })
  endTime: string;
}
