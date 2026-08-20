import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../../common/entities/base.entity';

/**
 * The live Vandar Bearer token pair.
 *
 * This exists because the tokens ROTATE. Vandar's access token lives 5 days
 * and its refresh token 10, and refreshing returns a new pair while killing
 * the old one. A running process cannot write that back into `.env`, so
 * anything env-only would work for five days and then quietly stop — most
 * likely during a payout run, days after the deploy that "worked fine".
 *
 * Env holds only the BOOTSTRAP pair, used once to seed this row. From then on
 * this table is authoritative.
 *
 * Deliberately mutable rather than append-only, unlike platform_settings:
 * these are live credentials, and keeping a history of every superseded
 * secret is a liability with no audit value. `rotationCount` and
 * `lastRotatedAt` preserve the only part worth knowing.
 *
 * Keyed by business name so a second Vandar business can be added later
 * without a migration.
 */
@Entity('vandar_credentials')
export class VandarCredential extends BaseEntity {
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 120 })
  businessName: string;

  @Column({ type: 'text' })
  accessToken: string;

  @Column({ type: 'text' })
  refreshToken: string;

  @Column({ type: 'timestamptz' })
  accessTokenExpiresAt: Date;

  /**
   * When the refresh token itself dies. Past this point there is no API
   * recovery at all — a human must reissue from the dashboard — so it is
   * stored explicitly rather than inferred, and the health check reads it.
   */
  @Column({ type: 'timestamptz' })
  refreshTokenExpiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lastRotatedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  rotationCount: number;
}
