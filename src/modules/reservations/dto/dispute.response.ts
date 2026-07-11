import { ApiProperty } from '@nestjs/swagger';
import { Dispute } from '../entities/dispute.entity';
import { DisputeStatus } from '../../../common/enums';

/** Response for POST /reservations/:id/dispute. */
export class DisputeResponse {
  @ApiProperty() id: string;

  @ApiProperty() reservationId: string;

  @ApiProperty({ enum: DisputeStatus }) status: DisputeStatus;

  @ApiProperty() reason: string;

  @ApiProperty() createdAt: Date;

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
