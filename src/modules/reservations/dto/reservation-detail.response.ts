import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Reservation } from '../entities/reservation.entity';
import { ReservationStatus } from '../../../common/enums';
import { canExposeCounterpartyPhone } from '../../../common/utils/reservation-contact.util';

export class ReservationLineItemSummary {
  @ApiProperty() serviceId: string;
  @ApiProperty() name: string;
  @ApiProperty() durationMin: number;
  @ApiProperty() priceRial: number;
}

/**
 * Response for GET /reservations/:id. Reachable by either the client or the
 * provider on the row (OwnershipGuard allows both), so both counterpart
 * phone fields are exposed conditionally via the same shared predicate used
 * by the Phase 6/7 list responses — each viewer already knows their own
 * number, so echoing it back is not a leak, and this avoids branching the
 * response shape by caller role.
 */
export class ReservationDetailResponse {
  @ApiProperty() id: string;

  @ApiProperty({ enum: ReservationStatus }) status: ReservationStatus;

  @ApiProperty() startTime: Date;

  @ApiProperty() endTime: Date;

  @ApiProperty() totalPriceRial: number;

  @ApiProperty() totalDurationMin: number;

  @ApiProperty() providerId: string;

  @ApiProperty() providerDisplayName: string;

  @ApiProperty() providerUsername: string;

  @ApiProperty({ nullable: true }) providerAddress: string | null;

  @ApiPropertyOptional({
    description: 'Present only once the reservation is confirmed or later.',
  })
  providerPhone?: string;

  @ApiProperty() clientId: string;

  @ApiProperty({ nullable: true }) clientName: string | null;

  @ApiPropertyOptional({
    description: 'Present only once the reservation is confirmed or later.',
  })
  clientPhone?: string;

  @ApiProperty({ type: [ReservationLineItemSummary] })
  lineItems: ReservationLineItemSummary[];

  /** Requires the `provider`, `client`, and `lineItems` relations to already be loaded (i.e. built from findByIdWithDetails). */
  static fromEntity(reservation: Reservation): ReservationDetailResponse {
    const response: ReservationDetailResponse = {
      id: reservation.id,
      status: reservation.status,
      startTime: reservation.startTime,
      endTime: reservation.endTime,
      totalPriceRial: reservation.totalPriceRial,
      totalDurationMin: reservation.totalDurationMin,
      providerId: reservation.providerId,
      providerDisplayName: reservation.provider.displayName,
      providerUsername: reservation.provider.username,
      providerAddress: reservation.provider.address,
      clientId: reservation.clientId,
      clientName: reservation.client.name,
      lineItems: (reservation.lineItems ?? []).map((item) => ({
        serviceId: item.serviceId,
        name: item.serviceNameSnapshot,
        durationMin: item.durationMinSnapshot,
        priceRial: item.priceRialSnapshot,
      })),
    };
    if (canExposeCounterpartyPhone(reservation.status)) {
      response.providerPhone = reservation.provider.phone;
      response.clientPhone = reservation.client.phone;
    }
    return response;
  }
}
