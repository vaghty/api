import { Payment } from '../../payments/entities/payment.entity';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { PaymentPurpose } from '../../../common/enums';
import { ApiProperty } from '@nestjs/swagger';
import { Dispute } from '../../reservations/entities/dispute.entity';
import {
  DisputeResolution,
  DisputeStatus,
  ReservationStatus,
} from '../../../common/enums';
import { PaymentResponse } from '../../payments/dto/payment.response';

export class AdminDisputeLineItemSummary {
  @ApiProperty() serviceId: string;
  @ApiProperty() name: string;
  @ApiProperty() durationMin: number;
  @ApiProperty() priceRial: number;
}

/**
 * The admin's full-context view of a dispute (GET /admin/disputes and the
 * resolve response): reservation, its line items, both parties' phones, and
 * the payment — everything the roadmap's §15 spec calls for in one flat
 * shape, mirroring ReservationDetailResponse's flattened style rather than
 * deeply nested objects. `raisedByClientId` is not surfaced separately from
 * `reservationId`'s own clientId — they are structurally always the same
 * value (only the reservation's own client can file a dispute on it,
 * enforced by OwnershipGuard on POST /reservations/:id/dispute), so
 * exposing both would be redundant.
 */
export class AdminDisputeResponse {
  @ApiProperty() id: string;

  @ApiProperty({ enum: DisputeStatus }) status: DisputeStatus;

  @ApiProperty({ enum: DisputeResolution, nullable: true })
  resolution: DisputeResolution | null;

  @ApiProperty() reason: string;

  @ApiProperty({ type: String, nullable: true }) resolutionNote: string | null;

  @ApiProperty() createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  resolvedAt: Date | null;

  @ApiProperty() reservationId: string;

  @ApiProperty({ enum: ReservationStatus })
  reservationStatus: ReservationStatus;

  @ApiProperty() startTime: Date;

  @ApiProperty() endTime: Date;

  @ApiProperty() totalPriceRial: number;

  @ApiProperty({ type: [AdminDisputeLineItemSummary] })
  lineItems: AdminDisputeLineItemSummary[];

  @ApiProperty() providerId: string;

  @ApiProperty() providerDisplayName: string;

  @ApiProperty() providerUsername: string;

  @ApiProperty() providerPhone: string;

  @ApiProperty() clientId: string;

  @ApiProperty({ type: String, nullable: true }) clientName: string | null;

  @ApiProperty() clientPhone: string;

  @ApiProperty({ type: () => PaymentResponse, nullable: true })
  payment: PaymentResponse | null;

  /**
   * Requires reservation.{provider,client,payment,lineItems} loaded (both
   * listOpenPaged and findByIdWithContext provide this shape).
   */
  static fromEntity(dispute: Dispute): AdminDisputeResponse {
    const reservation = dispute.reservation;
    return {
      id: dispute.id,
      status: dispute.status,
      resolution: dispute.resolution,
      reason: dispute.reason,
      resolutionNote: dispute.resolutionNote,
      createdAt: dispute.createdAt,
      resolvedAt: dispute.resolvedAt,
      reservationId: reservation.id,
      reservationStatus: reservation.status,
      startTime: reservation.startTime,
      endTime: reservation.endTime,
      totalPriceRial: reservation.totalPriceRial,
      lineItems: (reservation.lineItems ?? []).map((item) => ({
        serviceId: item.serviceId,
        name: item.serviceNameSnapshot,
        durationMin: item.durationMinSnapshot,
        priceRial: item.priceRialSnapshot,
      })),
      providerId: reservation.providerId,
      providerDisplayName: reservation.provider.displayName,
      providerUsername: reservation.provider.username,
      providerPhone: reservation.provider.phone,
      clientId: reservation.clientId,
      clientName: reservation.client.name,
      clientPhone: reservation.client.phone,
      // The deposit is the payment a dispute is actually about; a remainder
      // is only ever paid after a visit the client is not contesting.
      payment: depositOf(reservation),
    };
  }
}

/** The deposit capture, or null if a booking somehow has none. */
function depositOf(reservation: Reservation): PaymentResponse | null {
  const deposit = (reservation.payments ?? []).find(
    (payment: Payment) => payment.purpose === PaymentPurpose.DEPOSIT,
  );
  return deposit ? PaymentResponse.fromEntity(deposit) : null;
}
