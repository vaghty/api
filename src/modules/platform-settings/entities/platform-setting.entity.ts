import { Entity, Column, ManyToOne, JoinColumn, Check } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Admin } from '../../admin/entities/admin.entity';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * The platform's fixed per-reservation fee, admin-configurable
 * (docs/final-product.md §6, docs/roadmap-v1-core.md §1.2 — this is the
 * schema behind "control from the admin dashboard how much I take as
 * profit"). Deliberately append-only, not a single mutable row: setting a
 * new fee INSERTs a new row rather than UPDATEing the existing one, so
 * there is a real audit trail of every rate change (who, when, to what) —
 * "the current fee" is simply the most recent row. A reservation never
 * reads this table directly at settlement time; ReservationsService reads
 * it once, at hold-creation time, and snapshots the value onto
 * Reservation.bookingFeeRial (see that column's own doc comment) —
 * PlatformSetting rows are for "what should a NEW reservation charge",
 * never for recomputing an existing one's numbers.
 */
@Entity('platform_settings')
@Check(`"fee_rial" >= 0`)
export class PlatformSetting extends BaseEntity {
  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  feeRial: number;

  @ManyToOne(() => Admin, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'created_by_admin_id' })
  createdByAdmin: Admin;

  @Column({ type: 'uuid' })
  createdByAdminId: string;
}
