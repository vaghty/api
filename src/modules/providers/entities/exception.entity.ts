import { Entity, Column, ManyToOne, JoinColumn, Index, Check } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from './provider.entity';
import { ExceptionType } from '../../../common/enums';

/**
 * A one-off override for a specific calendar date — a holiday, a personal
 * appointment, a half day. Overrides WorkingHours for that date only.
 * Null startTime/endTime means the whole day is blocked.
 *
 * Named `Exception` to match the availability domain's own vocabulary (see
 * product spec §3), not the JS error type — when a file needs both meanings,
 * alias this import (`import { Exception as AvailabilityException } from ...`).
 */
@Entity('exceptions')
@Index(['providerId', 'date'])
@Check(
  `("start_time" IS NULL AND "end_time" IS NULL) OR ("end_time" > "start_time")`,
)
export class Exception extends BaseEntity {
  @ManyToOne(() => Provider, (provider) => provider.exceptions, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  @Column({ type: 'date' })
  date: string;

  @Column({ type: 'time', nullable: true })
  startTime: string | null;

  @Column({ type: 'time', nullable: true })
  endTime: string | null;

  @Column({
    type: 'enum',
    enum: ExceptionType,
    default: ExceptionType.CUSTOM_BLOCK,
  })
  type: ExceptionType;

  @Column({ type: 'varchar', length: 255, nullable: true })
  note: string | null;
}
