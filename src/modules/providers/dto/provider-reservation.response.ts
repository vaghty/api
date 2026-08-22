import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { ReservationStatus } from '../../../common/enums';
import { canExposeCounterpartyPhone } from '../../../common/utils/reservation-contact.util';
import { ProviderReservationMoneyResponse } from '../../reservations/dto/reservation-money.response';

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

  @ApiProperty({
    type: ProviderReservationMoneyResponse,
    description:
      'The provider-side money block — the client one plus commission and ' +
      'settlement. Present on the LIST because the provider-facing questions ' +
      'about a booking are money questions: how much is already escrowed, how ' +
      'much the client still owes at the chair, whether this one carries ' +
      'commission, and whether it has settled. `totalPriceRial` answers none ' +
      'of them, and it was the only figure the list carried. Adding it here ' +
      'costs no extra query — every column is already on the row the mapper ' +
      'was handed — and it is what lets the earnings and bookings screens ' +
      'render without an N+1 across a paginated list.',
  })
  money: ProviderReservationMoneyResponse;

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
      money: ProviderReservationMoneyResponse.fromEntity(reservation),
    };
    if (canExposeCounterpartyPhone(reservation.status)) {
      response.clientPhone = reservation.client.phone;
    }
    return response;
  }
}
