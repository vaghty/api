import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Admin } from '../../admin/entities/admin.entity';
import { PlatformSettingKey } from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * Append-only history of every admin-tunable money knob (rates, caps,
 * cancellation windows — see platform-setting-definitions.ts for the full
 * registry and each key's allowed range).
 *
 * Deliberately NOT one mutable row per key: changing a setting INSERTs a new
 * row, so "the current value" is the newest row for that key and every past
 * change keeps its author and timestamp. Money rules that people argue about
 * later need an audit trail, not a last-write-wins cell.
 *
 * Crucially, a reservation never reads this table at settlement time. Rates
 * are read ONCE at hold creation and snapshotted onto the reservation, so
 * raising the commission tomorrow can never retroactively re-price a booking
 * that was already sold — the same discipline ReservationLineItem already
 * applies to service prices.
 *
 * `createdByAdminId` is nullable only because the database seed writes the
 * initial defaults before any admin exists; every change made through the API
 * carries its author.
 */
@Entity('platform_settings')
@Index(['key', 'createdAt'])
export class PlatformSetting extends BaseEntity {
  @Column({ type: 'enum', enum: PlatformSettingKey })
  key: PlatformSettingKey;

  /**
   * Interpreted according to the key's `unit` in the definitions registry —
   * basis points, integer Rial, hours, days, or a plain count. `bigint`
   * because the Rial-denominated keys share this column and Rial amounts
   * outgrow int4 quickly.
   */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  value: number;

  @ManyToOne(() => Admin, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'created_by_admin_id' })
  createdByAdmin: Admin | null;

  @Column({ type: 'uuid', nullable: true })
  createdByAdminId: string | null;

  /** Optional free-text reason, shown beside the change in the audit view. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  note: string | null;
}
