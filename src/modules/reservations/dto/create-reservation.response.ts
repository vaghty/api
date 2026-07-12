import { ApiProperty } from '@nestjs/swagger';
import { Reservation } from '../entities/reservation.entity';
import { ReservationStatus } from '../../../common/enums';

/** Response for POST /reservations, per docs/roadmap.md §11.3 step 7. */
export class CreateReservationResponse {
  @ApiProperty() id: string;

  @ApiProperty({ enum: ReservationStatus }) status: ReservationStatus;

  @ApiProperty({
    nullable: true,
    description: 'When the hold auto-releases if unpaid.',
  })
  expiresAt: Date | null;

  @ApiProperty() totalPriceRial: number;

  @ApiProperty() totalDurationMin: number;

  static fromEntity(reservation: Reservation): CreateReservationResponse {
    return {
      id: reservation.id,
      status: reservation.status,
      expiresAt: reservation.holdExpiresAt,
      totalPriceRial: reservation.totalPriceRial,
      totalDurationMin: reservation.totalDurationMin,
    };
  }
}
