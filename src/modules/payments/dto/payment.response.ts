import { ApiProperty } from '@nestjs/swagger';
import { Payment } from '../entities/payment.entity';
import { PaymentGateway, PaymentStatus } from '../../../common/enums';

/** Response for GET /payments/:id — owner (via the reservation's client/provider) or admin only. */
export class PaymentResponse {
  @ApiProperty() id: string;

  @ApiProperty() reservationId: string;

  @ApiProperty({ enum: PaymentGateway }) gateway: PaymentGateway;

  @ApiProperty() amountRial: number;

  @ApiProperty({ enum: PaymentStatus }) status: PaymentStatus;

  @ApiProperty() gatewayReference: string;

  @ApiProperty({ nullable: true }) gatewayVerificationRef: string | null;

  @ApiProperty({ nullable: true }) verifiedAt: Date | null;

  @ApiProperty() createdAt: Date;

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
