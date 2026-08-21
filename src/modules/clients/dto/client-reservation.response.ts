import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { ReservationStatus } from '../../../common/enums';
import { canExposeCounterpartyPhone } from '../../../common/utils/reservation-contact.util';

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
    };
    if (canExposeCounterpartyPhone(reservation.status)) {
      response.providerPhone = reservation.provider.phone;
    }
    return response;
  }
}
