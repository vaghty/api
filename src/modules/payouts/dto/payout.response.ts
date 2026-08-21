import { ApiProperty } from '@nestjs/swagger';
import { Payout } from '../entities/payout.entity';
import { PayoutStatus } from '../../../common/enums';
import { PayoutLineItemResponse } from './payout-line-item.response';

/**
 * One payout batch: provider-facing history (GET /providers/me/payouts) and
 * admin preview (GET /admin/payouts) both return this same shape — a payout
 * carries no data either party shouldn't see (it is, by definition, exactly
 * what's being transferred to that one provider for that one period).
 */
export class PayoutResponse {
  @ApiProperty() id: string;

  @ApiProperty() providerId: string;

  @ApiProperty() periodStart: string;

  @ApiProperty() periodEnd: string;

  @ApiProperty() totalAmountRial: number;

  @ApiProperty({ enum: PayoutStatus }) status: PayoutStatus;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  paidAt: Date | null;

  @ApiProperty({ type: [PayoutLineItemResponse] })
  lineItems: PayoutLineItemResponse[];

  /** Requires `lineItems` to already be loaded on `payout` (every repository method that returns a Payout here does). */
  static fromEntity(payout: Payout): PayoutResponse {
    return {
      id: payout.id,
      providerId: payout.providerId,
      periodStart: payout.periodStart,
      periodEnd: payout.periodEnd,
      totalAmountRial: payout.totalAmountRial,
      status: payout.status,
      paidAt: payout.paidAt,
      lineItems: (payout.lineItems ?? []).map((li) =>
        PayoutLineItemResponse.fromEntity(li),
      ),
    };
  }
}
