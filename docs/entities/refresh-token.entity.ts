import { Entity, Column, ManyToOne, JoinColumn, Index, Check } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Client } from '../../clients/entities/client.entity';
import { Provider } from '../../providers/entities/provider.entity';
import { Admin } from '../../admin/entities/admin.entity';
import { AuthSubjectType } from '../../../common/enums';

/**
 * Refresh tokens are hashed at rest for the same reason OTP codes are — a
 * database leak alone shouldn't be equivalent to stealing every user's
 * session. `revokedAt` is what makes /auth/logout meaningful: a JWT access
 * token can't be un-issued once signed, but the refresh token that would
 * mint more of them can be killed here.
 *
 * Unlike Notification's loose recipientId, this table gets a real,
 * DB-enforced FK per subject type (three nullable relations, exactly one
 * populated, guarded by the CHECK below) — a security-critical table is
 * exactly where "no orphaned rows, ever" is worth the extra columns. All
 * three relations CASCADE: unlike reservations/payments/payouts, a refresh
 * token is a disposable session artifact, not a financial or audit record,
 * so it's correct for it to disappear along with the account it belongs to.
 */
@Entity('refresh_tokens')
@Check(`
  ("subject_type" = 'client'   AND "client_id"   IS NOT NULL AND "provider_id" IS NULL     AND "admin_id" IS NULL) OR
  ("subject_type" = 'provider' AND "provider_id" IS NOT NULL AND "client_id"   IS NULL     AND "admin_id" IS NULL) OR
  ("subject_type" = 'admin'    AND "admin_id"    IS NOT NULL AND "client_id"   IS NULL     AND "provider_id" IS NULL)
`)
export class RefreshToken extends BaseEntity {
  @Column({ type: 'enum', enum: AuthSubjectType })
  subjectType: AuthSubjectType;

  @ManyToOne(() => Client, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'client_id' })
  client: Client | null;

  @Column({ type: 'uuid', nullable: true })
  clientId: string | null;

  @ManyToOne(() => Provider, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider | null;

  @Column({ type: 'uuid', nullable: true })
  providerId: string | null;

  @ManyToOne(() => Admin, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'admin_id' })
  admin: Admin | null;

  @Column({ type: 'uuid', nullable: true })
  adminId: string | null;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 255 })
  tokenHash: string;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
}
