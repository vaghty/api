import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { ReservationStatus } from '../../../common/enums';
import { canExposeCounterpartyPhone } from '../../../common/utils/reservation-contact.util';

/**
 * One row of a provider's reservation calendar (GET /providers/me/reservations).
 * The mirror image of ClientReservationResponse: client name is always shown,
 * clientPhone follows the same shared contact-exchange predicate — present
 * only once canExposeCounterpartyPhone(status) is true (confirmed or later),
 * never for a held or cancelled booking.
 */
export class ProviderReservationResponse {
  @ApiProperty() id: string;

  @ApiProperty({ enum: ReservationStatus }) status: ReservationStatus;

  @ApiProperty() startTime: Date;

  @ApiProperty() endTime: Date;

  @ApiProperty() totalPriceRial: number;

  @ApiProperty() totalDurationMin: number;

  @ApiProperty({ type: String, nullable: true }) clientName: string | null;

  @ApiPropertyOptional({
    description:
      'Present only once the reservation is confirmed or later — never for a held or cancelled booking.',
  })
  clientPhone?: string;

  /** Requires the `client` relation to already be loaded on `reservation`. */
  static fromEntity(reservation: Reservation): ProviderReservationResponse {
    const response: ProviderReservationResponse = {
      id: reservation.id,
      status: reservation.status,
      startTime: reservation.startTime,
      endTime: reservation.endTime,
      totalPriceRial: reservation.totalPriceRial,
      totalDurationMin: reservation.totalDurationMin,
      clientName: reservation.client.name,
    };
    if (canExposeCounterpartyPhone(reservation.status)) {
      response.clientPhone = reservation.client.phone;
    }
    return response;
  }
}
