import { ApiProperty } from '@nestjs/swagger';
import { Payment } from '../../payments/entities/payment.entity';
import {
  PaymentGateway,
  PaymentPurpose,
  PaymentStatus,
} from '../../../common/enums';

/**
 * The admin's view of a payment — GET /admin/payments only.
 *
 * A SEPARATE class from PaymentResponse rather than fields added to it, and
 * that separation is the point. PaymentResponse is also served to the client
 * who made the payment and to the provider who received it; it must not grow
 * a refund ledger or the other party's phone number. This one is behind
 * `@Roles('admin')`, which is the only reason it may carry either.
 *
 * WHY THE REFUND FIGURES ARE HERE
 * -------------------------------
 * `RefundService.refund()` computes `remaining = amountRial - alreadyRefunded`
 * and rejects anything above it. `alreadyRefunded` was reachable from nowhere
 * else in the product, so the refund screen — whose whole design is a
 * confirm-by-typing-the-amount step on an irreversible outbound movement —
 * had nothing to validate that typed amount against. The operator would type
 * a number, confirm an action the UI had just told them could not be undone,
 * and receive REFUND_WINDOW_CLOSED: an error naming a *window* when the real
 * cause is that most of this payment had already gone back. A confirmation
 * step with no ceiling to check is a guess with extra clicks.
 *
 * `refundableRial` is computed on the SERVER and shipped, rather than left
 * for the UI to subtract. The two inputs are here, so a client-side
 * subtraction would look harmless — and it is exactly the class of money rule
 * that stops being right the moment the server's own definition changes (a
 * refund window, a fee, a partially-failed request). The server owns it.
 */
export class AdminPaymentResponse {
  @ApiProperty() id: string;

  @ApiProperty() reservationId: string;

  @ApiProperty({
    enum: PaymentPurpose,
    description:
      'Deposit or remainder. A booking legitimately has one of each, so this is what tells two rows for the same reservation apart.',
  })
  purpose: PaymentPurpose;

  @ApiProperty({ enum: PaymentGateway }) gateway: PaymentGateway;

  @ApiProperty({ description: 'Captured amount, in Rial.' }) amountRial: number;

  @ApiProperty({ enum: PaymentStatus }) status: PaymentStatus;

  @ApiProperty() gatewayReference: string;

  @ApiProperty({ type: String, nullable: true })
  gatewayVerificationRef: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  verifiedAt: Date | null;

  @ApiProperty() createdAt: Date;

  @ApiProperty({
    description:
      'Everything already sent back to the card against this payment, in Rial, excluding failed attempts. Zero for nearly every row.',
  })
  refundedRial: number;

  @ApiProperty({
    description:
      'The most a further refund may take, in Rial — the server’s own ceiling, not a subtraction for the UI to repeat. Zero on a payment that never succeeded, which is a refusal rather than a rounding: there is nothing to send back from money that never landed.',
  })
  refundableRial: number;

  // ── Who, so an operator holding a phone number can find the row ──────────

  @ApiProperty({ type: String, nullable: true }) clientName: string | null;

  @ApiProperty() clientPhone: string;

  @ApiProperty() clientId: string;

  @ApiProperty() providerDisplayName: string;

  @ApiProperty() providerUsername: string;

  @ApiProperty({
    description:
      'The appointment this paid for. A payment’s own createdAt is when the card was charged; this is the thing the client will name on the phone.',
  })
  startTime: Date;

  /**
   * `refunded` is the amount already sent back, looked up by the caller from
   * one batched GROUP BY rather than a query per row. Absent means none —
   * see `sumRefundedForPayments`, which deliberately omits rather than zeroes.
   *
   * Requires `payment.reservation` with `client` and `provider` loaded.
   */
  static fromEntity(payment: Payment, refunded: number): AdminPaymentResponse {
    const reservation = payment.reservation;
    return {
      id: payment.id,
      reservationId: payment.reservationId,
      purpose: payment.purpose,
      gateway: payment.gateway,
      amountRial: payment.amountRial,
      status: payment.status,
      gatewayReference: payment.gatewayReference,
      gatewayVerificationRef: payment.gatewayVerificationRef,
      verifiedAt: payment.verifiedAt,
      createdAt: payment.createdAt,
      refundedRial: refunded,
      // Mirrors RefundService's own guard exactly, including the status
      // check. A pending or failed payment has a positive `amountRial` and a
      // naive `amount - refunded` would offer the full sum as refundable —
      // money that was never captured in the first place.
      refundableRial:
        payment.status === PaymentStatus.SUCCEEDED
          ? Math.max(0, payment.amountRial - refunded)
          : 0,
      clientName: reservation.client.name,
      clientPhone: reservation.client.phone,
      clientId: reservation.clientId,
      providerDisplayName: reservation.provider.displayName,
      providerUsername: reservation.provider.username,
      startTime: reservation.startTime,
    };
  }
}
