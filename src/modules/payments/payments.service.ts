import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentRepository } from './repositories/payment.repository';
import { SettlementRequestRepository } from '../reservations/repositories/settlement-request.repository';
import { PaymentResponse } from './dto/payment.response';
import { PaymentOutcome } from './dto/payment-outcome';
import { Reservation } from '../reservations/entities/reservation.entity';
import { ReservationsService } from '../reservations/reservations.service';
import { PaymentVerificationProducer } from '../queue/producers/payment-verification.producer';
import {
  PAYMENT_GATEWAY,
  PaymentGatewayPort,
} from '../../common/interfaces/payment-gateway.port';
import { DomainException } from '../../common/exceptions/domain.exception';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import {
  PaymentPurpose,
  PaymentStatus,
} from '../../common/enums';

/**
 * Owns the payment-domain reaction to a gateway session: creating it
 * (Phase 11), and — since Phase 12 — interpreting the gateway's callback and
 * the verify() outcome. The reservation-side reaction to a VERIFIED payment
 * (held/cancelled_client -> confirmed, contact-exchange SMS, reminder +
 * outcome-default scheduling) is deliberately NOT here: that's
 * ReservationsService.confirmPayment's job (docs/roadmap.md §12.5), called
 * from handleCallback below and, identically, from the payment-verification
 * retry queue — this class only ever decides WHETHER a payment is good, not
 * what a reservation does about it.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly paymentRepository: PaymentRepository,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGatewayPort,
    private readonly config: ConfigService,
    @Inject(forwardRef(() => ReservationsService))
    private readonly reservationsService: ReservationsService,
    private readonly paymentVerificationProducer: PaymentVerificationProducer,
    private readonly settlementRequests: SettlementRequestRepository,
  ) {}

  /**
   * Idempotent session creation: no payment row yet -> create one; a
   * pending row already exists (an earlier confirm() call, or a retried
   * checkout) -> refresh it with a new gateway session rather than minting a
   * second payment row (the unique index on reservationId would reject
   * that anyway). A succeeded payment can never be re-sessioned — paying
   * twice for the same reservation is structurally impossible.
   */
  async createSession(
    reservation: Reservation,
  ): Promise<{ redirectUrl: string }> {
    const existing = await this.paymentRepository.findByReservationId(
      reservation.id,
    );
    if (existing?.status === PaymentStatus.SUCCEEDED) {
      throw new DomainException('INVALID_STATE_TRANSITION');
    }

    // Where Vandar returns the payer: the frontend's own callback page on the
    // registered domain, NOT this API. The page shows them something the
    // instant they land, then asks the API to verify server-to-server
    // (docs/vandar.md §4.2). It used to be built from `uploads.publicBaseUrl`,
    // which was an API path and also the wrong key — see `app.publicBaseUrl`.
    const callbackUrl = this.config.getOrThrow<string>(
      'frontend.paymentCallbackUrl',
    );
    // What the client actually pays NOW: their chosen deposit plus the
    // guarantee fee. Not totalPriceRial — under the deposit model the service
    // price is what the booking is worth, not what is charged at checkout,
    // and the remainder is settled later (docs/api-gap.md §5.6).
    const amountDueRial =
      reservation.depositRial + reservation.guaranteeFeeRial;

    const session = await this.gateway.capture({
      // Rial, unconverted — the unit firewall lives at the concrete gateway
      // adapter's edge, not here (docs/roadmap.md §12.1, docs/vandar.md §2).
      amountRial: amountDueRial,
      reservationId: reservation.id,
      callbackUrl,
      description: `Vaghty reservation ${reservation.id}`,
      factorNumber: reservation.id,
    });

    if (existing) {
      await this.paymentRepository.updateForRetriedSession(
        existing.id,
        session.reference,
      );
    } else {
      await this.paymentRepository.insertForReservation({
        reservationId: reservation.id,
        // The gateway that actually opened this session. Hardcoded to
        // ZARINPAL until now, which meant a Vandar payment recorded itself as
        // a Zarinpal one — harmless to the money (nothing dispatches on this
        // column) but wrong on every payment record and admin screen, and
        // actively misleading to a reconciliation that trusted it.
        gateway: this.gateway.gateway,
        amountRial: amountDueRial,
        gatewayReference: session.reference,
      });
    }

    return { redirectUrl: session.redirectUrl };
  }

  /**
   * GET /payments/:id. Payment carries no clientId/providerId of its own, so
   * ownership is checked off its reservation relation rather than the
   * generic OwnershipGuard (which only compares a column on the loaded
   * entity itself).
   */
  /**
   * Open a checkout for a booking's remaining balance.
   *
   * A second payment row against the same reservation, distinguished by
   * purpose — which is exactly why the unique index moved to
   * (reservationId, purpose) rather than reservationId alone.
   */
  async createRemainderSession(input: {
    reservationId: string;
    settlementRequestId: string;
    amountRial: number;
  }): Promise<{ redirectUrl: string }> {
    const existing = await this.paymentRepository.findByReservationId(
      input.reservationId,
      PaymentPurpose.REMAINDER,
    );
    if (existing?.status === PaymentStatus.SUCCEEDED) {
      throw new DomainException('REMAINDER_ALREADY_SETTLED');
    }

    // Where Vandar returns the payer: the frontend's own callback page on the
    // registered domain, NOT this API. The page shows them something the
    // instant they land, then asks the API to verify server-to-server
    // (docs/vandar.md §4.2). It used to be built from `uploads.publicBaseUrl`,
    // which was an API path and also the wrong key — see `app.publicBaseUrl`.
    const callbackUrl = this.config.getOrThrow<string>(
      'frontend.paymentCallbackUrl',
    );
    const session = await this.gateway.capture({
      amountRial: input.amountRial,
      reservationId: input.reservationId,
      callbackUrl,
      description: `Vaghty balance for reservation ${input.reservationId}`,
      factorNumber: input.settlementRequestId,
    });

    const payment = existing
      ? await this.paymentRepository.updateForRetriedSession(
          existing.id,
          session.reference,
        )
      : await this.paymentRepository.insertForReservation({
          reservationId: input.reservationId,
          purpose: PaymentPurpose.REMAINDER,
          gateway: this.gateway.gateway,
          amountRial: input.amountRial,
          gatewayReference: session.reference,
        });

    // Link the two so the callback can find its way back to the request.
    // The gateway reference is the gateway's token, not ours to overload.
    await this.settlementRequests.attachPayment(
      input.settlementRequestId,
      payment.id,
    );

    return { redirectUrl: session.redirectUrl };
  }

  async getById(id: string, user: JwtPayload): Promise<PaymentResponse> {
    const payment = await this.paymentRepository.findByIdWithReservation(id);
    if (!payment) {
      throw new DomainException('NOT_FOUND');
    }
    const isOwner =
      user.role === 'admin' ||
      payment.reservation.clientId === user.sub ||
      payment.reservation.providerId === user.sub;
    if (!isOwner) {
      throw new DomainException('FORBIDDEN_NOT_OWNER');
    }
    return PaymentResponse.fromEntity(payment);
  }

  /**
   * Settle a gateway callback, server-to-server.
   *
   * ── WHY THIS RETURNS AN OUTCOME AND NOT A URL ─────────────────────────
   *
   * There are two ways a payer comes back from the gateway, and both must move
   * money identically:
   *
   *  1. the gateway redirects the browser to the API, which 302s onward to the
   *     frontend (`handleCallback`), and
   *  2. the gateway redirects the browser to the frontend's own callback page,
   *     which asks the API to verify (`POST /payments/verify`).
   *
   * (2) is what production uses — Vandar's `callback_url` must be on the
   * registered domain, and `https://vaghty.com/payment/callback` is a page the
   * payer can actually be shown while the verification happens behind it.
   *
   * This method is the single implementation of the money-moving half. The two
   * transports differ only in how they render the result, and neither is
   * allowed its own copy of "when is a payment good".
   *
   * ── WHAT IS AND IS NOT TRUSTED ────────────────────────────────────────
   *
   * `browserStatus` came back through the payer's browser and is trivially
   * forgeable. It is used for exactly one thing: recognising a payer who
   * abandoned checkout, so their payment row can be closed without a pointless
   * verify call. It can never cause a payment to SUCCEED — that requires the
   * gateway's own server-to-server answer (docs/vandar.md §4.2).
   */
  async settleCallback(
    gateway: string,
    reference: string,
    browserStatus: string,
  ): Promise<PaymentOutcome> {
    const payment =
      await this.paymentRepository.findByGatewayReference(reference);
    if (!payment) {
      this.logger.warn(
        `Payment callback for unknown reference=${reference} gateway=${gateway}`,
      );
      return { state: 'unknown' };
    }

    const base = {
      paymentId: payment.id,
      reservationId: payment.reservationId,
      amountRial: payment.amountRial,
    };

    // Gateways re-call callbacks and users hit back/refresh — a callback for
    // an already-succeeded payment is a pure idempotent no-op.
    if (payment.status === PaymentStatus.SUCCEEDED) {
      return { state: 'succeeded', ...base };
    }

    // The payer aborted on the gateway's own page. The hold (if still held)
    // keeps ticking — nothing stops them confirming again before it expires
    // (see createSession's retried-session path).
    //
    // Vandar sends `payment_status=FAILED`, Zarinpal `Status=NOK`; anything
    // that is not the affirmative token is treated as an abort, so a gateway
    // wording we have not seen fails closed rather than proceeding to verify.
    if (browserStatus !== 'OK') {
      await this.paymentRepository.markFailed(payment.id);
      return { state: 'failed', ...base };
    }

    const result = await this.gateway.verify({
      reference,
      // Raw Rial — unit conversion happens only inside the concrete adapter's
      // own verify(), never here.
      amountRial: payment.amountRial,
    });

    if (result.status === 'verified') {
      if (payment.purpose === PaymentPurpose.REMAINDER) {
        // Nothing about the booking's status changes here — the client is
        // simply finishing paying — so this takes its own path rather than
        // the held-to-confirmed one.
        await this.reservationsService.confirmRemainderPayment({
          reservationId: payment.reservationId,
          paymentId: payment.id,
          amountRial: payment.amountRial,
          gatewayWageRial: result.gatewayWageRial,
        });
      } else {
        await this.reservationsService.confirmPayment({
          reservationId: payment.reservationId,
          paymentId: payment.id,
          refId: result.receiptRef,
          gatewayWageRial: result.gatewayWageRial,
        });
      }
      return { state: 'succeeded', ...base };
    }

    if (result.transient) {
      await this.paymentVerificationProducer.scheduleRetry(payment.id);
      // Deliberately NOT 'failed'. The money may well have been taken; we
      // simply have not been able to confirm it yet, and telling the payer it
      // failed would invite a second payment for the same booking.
      return { state: 'pending', ...base };
    }

    await this.paymentRepository.markFailed(payment.id);
    return { state: 'failed', ...base };
  }

  /**
   * The redirect transport: gateway → API → frontend.
   *
   * Always resolves to a URL, even for "expected failure" cases (unknown
   * reference, payer-aborted, decline) — this handler's whole job is deciding
   * where to send a browser next, not returning a JSON error to a redirect
   * target.
   *
   * Retained alongside the frontend callback page because the mock gateway
   * uses it, and because it is the path that still works if the frontend
   * bundle fails to load.
   */
  async handleCallback(
    gateway: string,
    reference: string,
    browserStatus: string,
  ): Promise<string> {
    const successUrl = this.config.getOrThrow<string>(
      'frontend.paymentSuccessUrl',
    );
    const failureUrl = this.config.getOrThrow<string>(
      'frontend.paymentFailureUrl',
    );

    const outcome = await this.settleCallback(gateway, reference, browserStatus);

    switch (outcome.state) {
      case 'succeeded':
        return successUrl;
      case 'pending':
        // A distinct marker so the frontend can show "we'll confirm shortly"
        // rather than implying the booking is already locked in.
        return `${successUrl}${successUrl.includes('?') ? '&' : '?'}status=pending`;
      default:
        return failureUrl;
    }
  }
}
