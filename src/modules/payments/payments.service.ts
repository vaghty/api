import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentRepository } from './repositories/payment.repository';
import { SettlementRequestRepository } from '../reservations/repositories/settlement-request.repository';
import { PaymentResponse } from './dto/payment.response';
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
  PaymentGateway,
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

    const publicBaseUrl = this.config.getOrThrow<string>(
      'uploads.publicBaseUrl',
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
      callbackUrl: `${publicBaseUrl}/api/v1/payments/callback/gateway`,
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
        // PaymentGateway has no 'mock' member — Zarinpal is v1's only real
        // gateway target regardless of which concrete PAYMENT_PROVIDER is
        // bound today (mock in dev; Phase 12 makes the binding config-driven).
        gateway: PaymentGateway.ZARINPAL,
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

    const publicBaseUrl = this.config.getOrThrow<string>(
      'uploads.publicBaseUrl',
    );
    const session = await this.gateway.capture({
      amountRial: input.amountRial,
      reservationId: input.reservationId,
      callbackUrl: `${publicBaseUrl}/api/v1/payments/callback/gateway`,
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
          gateway: PaymentGateway.ZARINPAL,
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
   * GET|POST /payments/callback/:gateway (docs/roadmap.md §12.4) — the
   * single most security-sensitive flow: the gateway's redirect params are
   * NEVER trusted directly, only used to look up the payment row and decide
   * whether to call the gateway's own server-to-server verify(). Always
   * resolves to a redirect URL, even for "expected failure" cases (unknown
   * authority, user-aborted, decline) — never throws for those, since this
   * handler's whole job is deciding where to send the user's browser next,
   * not returning a JSON error to a browser redirect target.
   */
  async handleCallback(
    gateway: string,
    authority: string,
    status: string,
  ): Promise<string> {
    const successUrl = this.config.getOrThrow<string>(
      'frontend.paymentSuccessUrl',
    );
    const failureUrl = this.config.getOrThrow<string>(
      'frontend.paymentFailureUrl',
    );

    const payment =
      await this.paymentRepository.findByGatewayReference(authority);
    if (!payment) {
      this.logger.warn(
        `Payment callback for unknown authority=${authority} gateway=${gateway}`,
      );
      return failureUrl;
    }

    // Gateways re-call callbacks and users hit back/refresh — a callback for
    // an already-succeeded payment is a pure idempotent no-op.
    if (payment.status === PaymentStatus.SUCCEEDED) {
      return successUrl;
    }

    if (status !== 'OK') {
      // The user aborted on the gateway's own page. The hold (if still
      // held) keeps ticking — nothing stops them confirming again before it
      // expires (PaymentsService.createSession's retried-session path).
      await this.paymentRepository.markFailed(payment.id);
      return failureUrl;
    }

    const result = await this.gateway.verify({
      reference: authority,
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
        return successUrl;
      }
      await this.reservationsService.confirmPayment({
        reservationId: payment.reservationId,
        paymentId: payment.id,
        refId: result.receiptRef,
        gatewayWageRial: result.gatewayWageRial,
      });
      return successUrl;
    }

    if (result.transient) {
      await this.paymentVerificationProducer.scheduleRetry(payment.id);
      // A distinct marker so the frontend can show "we'll confirm shortly"
      // rather than implying the booking is already locked in.
      return `${successUrl}${successUrl.includes('?') ? '&' : '?'}status=pending`;
    }

    await this.paymentRepository.markFailed(payment.id);
    return failureUrl;
  }
}
