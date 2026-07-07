import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * Deliberately minimal for v1 — you, plus whoever you personally add later.
 * Same OTP auth path as everyone else (one auth system, not two — see the
 * architecture doc), gated simply to phone numbers that exist in this table
 * with active = true.
 */
@Entity('admins')
export class Admin extends BaseEntity {
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 20 })
  phone: string;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'boolean', default: true })
  active: boolean;
}
