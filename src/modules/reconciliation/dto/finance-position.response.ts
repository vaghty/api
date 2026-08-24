import { ApiProperty } from '@nestjs/swagger';
import { LiabilitySnapshot } from '../repositories/finance-report.repository';

/**
 * GET /admin/finance/position — what the platform is holding right now, and
 * on whose behalf.
 *
 * Declared as a class rather than returned as an object literal because this
 * is the one screen whose entire job is to notice a number going wrong. An
 * untyped response reaches the admin app as `unknown`, the app hand-writes an
 * interface beside `generated.ts` to render it, and the first backend rename
 * turns `platformSurplusRial` into `undefined` — which renders as a blank
 * cell on the dashboard that exists to catch exactly that.
 */
export class FinancePositionResponse {
  @ApiProperty({ description: 'What our ledger says sits in the Vandar pool.' })
  cashVandarRial: number;

  @ApiProperty({ description: 'Deposits held against appointments not yet settled.' })
  escrowOutstandingRial: number;

  @ApiProperty({ description: 'Client wallet credit — money we owe clients.' })
  clientLiabilityRial: number;

  @ApiProperty({ description: 'Positive provider wallets — money we owe providers.' })
  providerLiabilityRial: number;

  @ApiProperty({
    description:
      'Negative provider wallets, reported positive: money owed *to* us. ' +
      'Split from `providerLiabilityRial` rather than netted, because a net ' +
      'figure understates what we owe everyone else.',
  })
  providerDebitRial: number;

  @ApiProperty({ description: 'escrow + client + provider liabilities.' })
  totalLiabilityRial: number;

  @ApiProperty({
    description:
      'cash − liabilities. Should be >= 0 at all times; negative means the ' +
      'platform has spent custodial money.',
  })
  platformSurplusRial: number;

  static fromSnapshot(snapshot: LiabilitySnapshot): FinancePositionResponse {
    const totalLiabilityRial =
      snapshot.escrowOutstandingRial +
      snapshot.clientLiabilityRial +
      snapshot.providerLiabilityRial;
    return {
      cashVandarRial: snapshot.cashVandarRial,
      escrowOutstandingRial: snapshot.escrowOutstandingRial,
      clientLiabilityRial: snapshot.clientLiabilityRial,
      providerLiabilityRial: snapshot.providerLiabilityRial,
      providerDebitRial: snapshot.providerDebitRial,
      totalLiabilityRial,
      platformSurplusRial: snapshot.cashVandarRial - totalLiabilityRial,
    };
  }
}
