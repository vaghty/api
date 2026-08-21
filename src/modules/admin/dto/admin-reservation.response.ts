import { ApiProperty } from '@nestjs/swagger';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { CancelledBy, ReservationStatus } from '../../../common/enums';

/**
 * One row of the admin reservation oversight list (GET /admin/reservations).
 * Unlike ClientReservationResponse/ProviderReservationResponse/
 * ReservationDetailResponse, both phones are UNCONDITIONAL here — the
 * contact-exchange rule (canExposeCounterpartyPhone) exists to protect two
 * strangers from each other before payment is verified, not to protect the
 * platform's own admin from data they're entitled to see regardless of
 * reservation status.
 */
export class AdminReservationResponse {
  @ApiProperty() id: string;

  @ApiProperty({ enum: ReservationStatus }) status: ReservationStatus;

  @ApiProperty() startTime: Date;

  @ApiProperty() endTime: Date;

  @ApiProperty() totalPriceRial: number;

  @ApiProperty() totalDurationMin: number;

  @ApiProperty() providerId: string;

  @ApiProperty() providerDisplayName: string;

  @ApiProperty() providerUsername: string;

  @ApiProperty() providerPhone: string;

  @ApiProperty() clientId: string;

  @ApiProperty({ type: String, nullable: true }) clientName: string | null;

  @ApiProperty() clientPhone: string;

  @ApiProperty({ enum: CancelledBy, nullable: true })
  cancelledBy: CancelledBy | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  cancelledAt: Date | null;

  @ApiProperty() createdAt: Date;

  /** Requires the `provider` and `client` relations to already be loaded (listForAdminPaged loads both). */
  static fromEntity(reservation: Reservation): AdminReservationResponse {
    return {
      id: reservation.id,
      status: reservation.status,
      startTime: reservation.startTime,
      endTime: reservation.endTime,
      totalPriceRial: reservation.totalPriceRial,
      totalDurationMin: reservation.totalDurationMin,
      providerId: reservation.providerId,
      providerDisplayName: reservation.provider.displayName,
      providerUsername: reservation.provider.username,
      providerPhone: reservation.provider.phone,
      clientId: reservation.clientId,
      clientName: reservation.client.name,
      clientPhone: reservation.client.phone,
      cancelledBy: reservation.cancelledBy,
      cancelledAt: reservation.cancelledAt,
      createdAt: reservation.createdAt,
    };
  }
}
