import { ApiProperty } from '@nestjs/swagger';
import { Client } from '../../clients/entities/client.entity';
import { ClientCredibility } from '../../credibility/entities/client-credibility.entity';
import { CredibilityTier, Language } from '../../../common/enums';

/**
 * One client, as an operator sees them (D4-T11).
 *
 * Deliberately not a reuse of ClientsModule's own `ClientResponse`: that one
 * is what a client sees about THEMSELVES, and the two diverge the moment
 * either grows a field — an operator needs `phoneVerifiedAt` and the referral
 * edge, a client needs neither. Coupling them would mean every future admin
 * column appearing on the client's own profile response by accident.
 *
 * Still narrow, though. No wallet balance, no booking counts, no credibility:
 * those are per-client aggregates, and joining them onto a paged directory is
 * the N+1 this module already talked itself out of once for providers. They
 * live on the detail routes.
 */
export class AdminClientResponse {
  @ApiProperty() id: string;

  @ApiProperty() phone: string;

  @ApiProperty({ type: String, nullable: true }) name: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Null means this row was created by a provider recording a walk-in — ' +
      'we have never verified that we can reach this number.',
  })
  phoneVerifiedAt: Date | null;

  @ApiProperty({ enum: Language }) preferredLang: Language;

  @ApiProperty() marketingConsent: boolean;

  @ApiProperty({ type: String, nullable: true }) referredById: string | null;

  @ApiProperty({ format: 'date-time' }) createdAt: Date;

  static fromEntity(client: Client): AdminClientResponse {
    return {
      id: client.id,
      phone: client.phone,
      name: client.name,
      phoneVerifiedAt: client.phoneVerifiedAt,
      preferredLang: client.preferredLang,
      marketingConsent: client.marketingConsent,
      referredById: client.referredById,
      createdAt: client.createdAt,
    };
  }
}

/**
 * A client's credibility record, with the counts behind it.
 *
 * The provider-facing B5 detail deliberately exposes only the tier and the
 * resulting floor — another business's incident history is not a provider's
 * to read. An operator adjudicating a dispute needs the counts, so this is
 * where they appear, and the asymmetry is the point rather than an oversight.
 */
export class AdminCredibilityResponse {
  @ApiProperty() clientId: string;

  @ApiProperty({ enum: CredibilityTier }) tier: CredibilityTier;

  @ApiProperty({ description: 'No-shows inside the rolling window.' })
  noShowCount: number;

  @ApiProperty() lateCancelCount: number;

  @ApiProperty() completedCount: number;

  @ApiProperty({
    description:
      'The deposit floor this client carries everywhere, in basis points. ' +
      'Zero means no personal minimum — the service and platform floors ' +
      'still apply on top.',
  })
  effectiveMinDepositBp: number;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastRecalculatedAt: Date | null;

  /**
   * A client who has never triggered a recalculation has no row, and that is
   * not an error — it is a client with no history. Rendered as a NEW tier
   * with zero counts rather than a 404, because "no record" and "a clean
   * record" are the same fact to the person reading this screen.
   */
  static fromEntity(
    clientId: string,
    record: ClientCredibility | null,
  ): AdminCredibilityResponse {
    return {
      clientId,
      tier: record?.tier ?? CredibilityTier.NEW,
      noShowCount: record?.noShowCount ?? 0,
      lateCancelCount: record?.lateCancelCount ?? 0,
      completedCount: record?.completedCount ?? 0,
      effectiveMinDepositBp: record?.effectiveMinDepositBp ?? 0,
      lastRecalculatedAt: record?.lastRecalculatedAt ?? null,
    };
  }
}
