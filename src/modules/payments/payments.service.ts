import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentRepository } from './repositories/payment.repository';
import { PaymentResponse } from './dto/payment.response';
import { Reservation } from '../reservations/entities/reservation.entity';
import { ReservationsService } from '../reservations/reservations.service';
import { PaymentVerificationProducer } from '../queue/producers/payment-verification.producer';
import {
  PAYMENT_PROVIDER,
  PaymentProvider,
} from '../../common/interfaces/payment-provider.interface';
import { DomainException } from '../../common/exceptions/domain.exception';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { PaymentGateway, PaymentStatus } from '../../common/enums';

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
    @Inject(PAYMENT_PROVIDER) private readonly paymentProvider: PaymentProvider,
    private readonly config: ConfigService,
    @Inject(forwardRef(() => ReservationsService))
    private readonly reservationsService: ReservationsService,
    private readonly paymentVerificationProducer: PaymentVerificationProducer,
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
    const session = await this.paymentProvider.createSession({
      // Rial, unconverted — Phase 12's toGatewayAmount() firewall lives at
      // the concrete gateway adapter's edge, not here (docs/roadmap.md §12.1).
      amount: reservation.totalPriceRial,
      reservationId: reservation.id,
      callbackUrl: `${publicBaseUrl}/api/v1/payments/callback/zarinpal`,
      description: `Uranium reservation ${reservation.id}`,
    });

    if (existing) {
      await this.paymentRepository.updateForRetriedSession(
        existing.id,
        session.authority,
      );
    } else {
      await this.paymentRepository.insertForReservation({
        reservationId: reservation.id,
        // PaymentGateway has no 'mock' member — Zarinpal is v1's only real
        // gateway target regardless of which concrete PAYMENT_PROVIDER is
        // bound today (mock in dev; Phase 12 makes the binding config-driven).
        gateway: PaymentGateway.ZARINPAL,
        amountRial: reservation.totalPriceRial,
        gatewayReference: session.authority,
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

    const result = await this.paymentProvider.verify({
      authority,
      // Raw Rial — toGatewayAmount() conversion happens only inside the
      // concrete Zarinpal adapter's own verify(), never here.
      amount: payment.amountRial,
    });

    if (result.ok) {
      await this.reservationsService.confirmPayment({
        reservationId: payment.reservationId,
        paymentId: payment.id,
        refId: result.refId ?? authority,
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
