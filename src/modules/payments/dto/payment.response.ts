import { ApiProperty } from '@nestjs/swagger';
import { Payment } from '../entities/payment.entity';
import { PaymentGateway, PaymentStatus } from '../../../common/enums';

/** Response for GET /payments/:id — owner (via the reservation's client/provider) or admin only. */
export class PaymentResponse {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' }) id: string;

  @ApiProperty({ example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d' })
  reservationId: string;

  @ApiProperty({ enum: PaymentGateway, example: PaymentGateway.ZARINPAL })
  gateway: PaymentGateway;

  @ApiProperty({ example: 500000 }) amountRial: number;

  @ApiProperty({ enum: PaymentStatus, example: PaymentStatus.SUCCEEDED })
  status: PaymentStatus;

  @ApiProperty({ example: 'A00000000000000000000000000123456789' })
  gatewayReference: string;

  @ApiProperty({ type: String, nullable: true, example: '123456789' })
  gatewayVerificationRef: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-07-15T09:35:00.000Z',
  })
  verifiedAt: Date | null;

  @ApiProperty({ example: '2026-07-15T09:30:00.000Z' }) createdAt: Date;

  static fromEntity(payment: Payment): PaymentResponse {
    return {
      id: payment.id,
      reservationId: payment.reservationId,
      gateway: payment.gateway,
      amountRial: payment.amountRial,
      status: payment.status,
      gatewayReference: payment.gatewayReference,
      gatewayVerificationRef: payment.gatewayVerificationRef,
      verifiedAt: payment.verifiedAt,
      createdAt: payment.createdAt,
    };
  }
}
