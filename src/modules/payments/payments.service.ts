import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentRepository } from './repositories/payment.repository';
import { Reservation } from '../reservations/entities/reservation.entity';
import {
  PAYMENT_PROVIDER,
  PaymentProvider,
} from '../../common/interfaces/payment-provider.interface';
import { DomainException } from '../../common/exceptions/domain.exception';
import { PaymentGateway, PaymentStatus } from '../../common/enums';

/**
 * Minimal payment-session kickoff for Phase 11: creates (or refreshes) the
 * gateway session behind POST /reservations/:id/confirm. Deliberately does
 * NOT handle verify()/callbacks — that is Phase 12's "confirm routine",
 * which plugs in without changing this class's public signature (see
 * docs/roadmap.md §11.4 build note and §12.3).
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly paymentRepository: PaymentRepository,
    @Inject(PAYMENT_PROVIDER) private readonly paymentProvider: PaymentProvider,
    private readonly config: ConfigService,
  ) {}

  /**
   * Idempotent session creation: no payment row yet -> create one; a
   * pending row already exists (an earlier confirm() call, or a retried
   * checkout) -> refresh it with a new gateway session rather than minting a
   * second payment row (the unique index on reservationId would reject
   * that anyway). A succeeded payment can never be re-sessioned — paying
   * twice for the same reservation is structurally impossible.
   */
  async createSession(reservation: Reservation): Promise<{ redirectUrl: string }> {
    const existing = await this.paymentRepository.findByReservationId(reservation.id);
    if (existing?.status === PaymentStatus.SUCCEEDED) {
      throw new DomainException('INVALID_STATE_TRANSITION');
    }

    const publicBaseUrl = this.config.getOrThrow<string>('uploads.publicBaseUrl');
    const session = await this.paymentProvider.createSession({
      // Rial, unconverted — Phase 12's toGatewayAmount() firewall lives at
      // the concrete gateway adapter's edge, not here (docs/roadmap.md §12.1).
      amount: reservation.totalPriceRial,
      reservationId: reservation.id,
      callbackUrl: `${publicBaseUrl}/api/v1/payments/callback/zarinpal`,
      description: `Uranium reservation ${reservation.id}`,
    });

    if (existing) {
      await this.paymentRepository.updateForRetriedSession(existing.id, session.authority);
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
}
