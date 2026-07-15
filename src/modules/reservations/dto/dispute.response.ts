import { ApiProperty } from '@nestjs/swagger';
import { Dispute } from '../entities/dispute.entity';
import { DisputeStatus } from '../../../common/enums';

/** Response for POST /reservations/:id/dispute. */
export class DisputeResponse {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' }) id: string;

  @ApiProperty({ example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d' })
  reservationId: string;

  @ApiProperty({ enum: DisputeStatus, example: DisputeStatus.OPEN })
  status: DisputeStatus;

  @ApiProperty({
    example:
      'The provider was actually present and available at the booked time.',
  })
  reason: string;

  @ApiProperty({ example: '2026-07-15T10:00:00.000Z' }) createdAt: Date;

  static fromEntity(dispute: Dispute): DisputeResponse {
    return {
      id: dispute.id,
      reservationId: dispute.reservationId,
      status: dispute.status,
      reason: dispute.reason,
      createdAt: dispute.createdAt,
    };
  }
}
