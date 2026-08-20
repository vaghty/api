import { ApiProperty } from '@nestjs/swagger';
import { SettlementRequest } from '../entities/settlement-request.entity';
import { SettlementRequestStatus } from '../../../common/enums';

export class SettlementRequestResponse {
  @ApiProperty() id: string;

  @ApiProperty() reservationId: string;

  @ApiProperty({ description: 'The outstanding balance, in Rial.' })
  amountRial: number;

  @ApiProperty({ enum: SettlementRequestStatus })
  status: SettlementRequestStatus;

  @ApiProperty({
    description:
      'After this, the link stops working — a pay link left live for days ' +
      'becomes a surprise charge.',
  })
  expiresAt: Date;

  static fromEntity(entity: SettlementRequest): SettlementRequestResponse {
    return {
      id: entity.id,
      reservationId: entity.reservationId,
      amountRial: entity.amountRial,
      status: entity.status,
      expiresAt: entity.expiresAt,
    };
  }
}
