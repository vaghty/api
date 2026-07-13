import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PayoutLineItem } from '../entities/payout-line-item.entity';

/**
 * One reservation's contribution to a payout. `reservationEndTime` is only
 * populated when the caller's query eager-loaded the `reservation` relation
 * (today: the admin preview only — PayoutRepository.listByPeriod — so an
 * admin can see WHICH visit and WHEN, not just an id and an amount).
 */
export class PayoutLineItemResponse {
  @ApiProperty() reservationId: string;

  @ApiProperty() amountRial: number;

  @ApiPropertyOptional({
    description:
      'Present only once the reservation relation is loaded (currently: the admin preview endpoint).',
  })
  reservationEndTime?: Date;

  static fromEntity(item: PayoutLineItem): PayoutLineItemResponse {
    const response: PayoutLineItemResponse = {
      reservationId: item.reservationId,
      amountRial: item.amountRial,
    };
    if (item.reservation) {
      response.reservationEndTime = item.reservation.endTime;
    }
    return response;
  }
}
