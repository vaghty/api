import { ApiProperty } from '@nestjs/swagger';
import { Reservation } from '../entities/reservation.entity';
import { ReservationStatus } from '../../../common/enums';
import { ReservationMoneyResponse } from './reservation-money.response';

/** Response for POST /reservations, per docs/roadmap.md §11.3 step 7. */
export class CreateReservationResponse {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' }) id: string;

  @ApiProperty({ enum: ReservationStatus, example: ReservationStatus.HELD })
  status: ReservationStatus;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-07-15T09:40:00.000Z',
    description: 'When the hold auto-releases if unpaid.',
  })
  expiresAt: Date | null;

  @ApiProperty({ example: 500000 }) totalPriceRial: number;

  @ApiProperty({ example: 30 }) totalDurationMin: number;

  /**
   * Everything the client must be shown before paying. POST /reservations is
   * `@Roles('client')`, so the client-safe block is the correct one here —
   * commission never appears on a hold the client is about to pay for.
   */
  @ApiProperty({ type: ReservationMoneyResponse })
  money: ReservationMoneyResponse;

  static fromEntity(reservation: Reservation): CreateReservationResponse {
    return {
      id: reservation.id,
      status: reservation.status,
      expiresAt: reservation.holdExpiresAt,
      totalPriceRial: reservation.totalPriceRial,
      totalDurationMin: reservation.totalDurationMin,
      money: ReservationMoneyResponse.fromEntity(reservation),
    };
  }
}
