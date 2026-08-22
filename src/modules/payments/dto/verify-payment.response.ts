import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentOutcome } from './payment-outcome';

/**
 * The answer the frontend callback page renders.
 *
 * Deliberately carries `reservationId` on success: it is what lets the page
 * show the itemised booking — what was charged, what is still owed at the
 * chair — instead of a bare "payment successful".
 *
 * That also removes the flow's one fragile dependency. The reservation id used
 * to be recovered from a `localStorage` handoff written just before the
 * gateway redirect, which is lost whenever the payer returns in a different
 * browser context: iOS opens the gateway's return in Safari rather than in an
 * installed PWA, and the two do not share storage. The gateway hands back a
 * token, the server already knows which reservation that token belongs to, and
 * telling the page is strictly more reliable than asking the browser to
 * remember.
 */
export class VerifyPaymentResponse {
  @ApiProperty({
    enum: ['succeeded', 'failed', 'pending', 'unknown'],
    description:
      'succeeded: verified, the booking is confirmed. failed: the payer ' +
      'abandoned checkout or the gateway declined; nothing was charged. ' +
      'pending: the gateway could not be reached or answered ambiguously, a ' +
      'retry is queued, and THE MONEY MAY HAVE BEEN TAKEN — never render this ' +
      'as a failure, or the payer will pay twice. unknown: no payment matches ' +
      'the token.',
  })
  state: PaymentOutcome['state'];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'The booking this payment belongs to. Present for every state except ' +
      '`unknown`, so the page can show the booking itself rather than only a ' +
      'result.',
  })
  reservationId: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'What was charged, in Rial. Null when the token is unknown.',
  })
  amountRial: number | null;

  static from(outcome: PaymentOutcome): VerifyPaymentResponse {
    if (outcome.state === 'unknown') {
      return { state: 'unknown', reservationId: null, amountRial: null };
    }
    return {
      state: outcome.state,
      reservationId: outcome.reservationId,
      amountRial: outcome.amountRial,
    };
  }
}
