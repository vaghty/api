import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { ReservationStatus } from '../../../common/enums';
import { canExposeCounterpartyPhone } from '../../../common/utils/reservation-contact.util';
import { ReservationMoneyResponse } from '../../reservations/dto/reservation-money.response';

/**
 * One row of a client's reservation history (GET /clients/me/reservations).
 * Provider displayName/username/address are always shown; providerPhone is
 * the contact-exchange rule made concrete for this module's shape — present
 * only once canExposeCounterpartyPhone(status) is true (confirmed or later),
 * never for a held or cancelled booking. `fromEntity` is the named mapper the
 * roadmap calls out as reusable groundwork for Phase 7/11, which apply the
 * same predicate to their own (differently-shaped) response DTOs.
 */
export class ClientReservationResponse {
  @ApiProperty() id: string;

  @ApiProperty({ enum: ReservationStatus }) status: ReservationStatus;

  @ApiProperty() startTime: Date;

  @ApiProperty() endTime: Date;

  @ApiProperty() totalPriceRial: number;

  @ApiProperty() totalDurationMin: number;

  @ApiProperty() providerDisplayName: string;

  @ApiProperty() providerUsername: string;

  @ApiProperty({ type: String, nullable: true }) providerAddress: string | null;

  @ApiPropertyOptional({
    description:
      'Present only once the reservation is confirmed or later — never for a held or cancelled booking.',
  })
  providerPhone?: string;

  @ApiProperty({
    type: ReservationMoneyResponse,
    description:
      'The same money block the detail endpoint returns. Present on the LIST ' +
      'because the list is where a client actually reads their bookings, and ' +
      'without it the only figure available is totalPriceRial — the full salon ' +
      'price, which on a 30% deposit is roughly three times what was charged. ' +
      'A client reading their own history should not have to open each row to ' +
      'find out what they paid and what they still owe. The alternative was ' +
      'the clients app fetching the detail endpoint once per row, which is an ' +
      'N+1 across a paginated list.',
  })
  money: ReservationMoneyResponse;

  /** Requires the `provider` relation to already be loaded on `reservation`. */
  static fromEntity(reservation: Reservation): ClientReservationResponse {
    const response: ClientReservationResponse = {
      id: reservation.id,
      status: reservation.status,
      startTime: reservation.startTime,
      endTime: reservation.endTime,
      totalPriceRial: reservation.totalPriceRial,
      totalDurationMin: reservation.totalDurationMin,
      providerDisplayName: reservation.provider.displayName,
      providerUsername: reservation.provider.username,
      providerAddress: reservation.provider.address,
      // No extra query: every column it reads is already on the reservation
      // row this mapper was handed.
      money: ReservationMoneyResponse.fromEntity(reservation),
    };
    if (canExposeCounterpartyPhone(reservation.status)) {
      response.providerPhone = reservation.provider.phone;
    }
    return response;
  }
}
