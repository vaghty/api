import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Reservation } from './entities/reservation.entity';
import { ReservationRepository } from './repositories/reservation.repository';
import { PaymentRepository } from '../payments/repositories/payment.repository';
import { LedgerService } from '../ledger/ledger.service';
import { CredibilityService } from '../credibility/credibility.service';
import {
  planSettlement,
  SettlementOutcome,
} from '../pricing/settlement.calculator';
import { decideCancellation } from '../pricing/cancellation.calculator';
import { applyBasisPoints } from '../../common/utils/basis-points.util';
import { LedgerAccountKind, LedgerOwnerType } from '../../common/enums';

/**
 * The one place a reservation's money is decided and moved.
 *
 * Before this existed, every outcome path flipped a status and stopped —
 * `cancel()` said in its own comment that "refunds are a manual admin matter"
 * — so the pricing rules were fully implemented, fully tested, and never
 * called (docs/api-gap.md §2.1). Routing all six outcomes through one method
 * is what makes the money rules impossible to drift between call sites.
 *
 * Three properties it guarantees:
 *
 * 1. **Idempotent.** Guarded on `settlementSettledAt` under the caller's row
 *    lock. A provider recording completion while the outcome-default job
 *    fires must settle once, not twice.
 * 2. **Snapshot-driven.** Every rate comes off the reservation, never from
 *    live settings. A booking settles by the rules it was sold under.
 * 3. **Atomic.** Runs inside the caller's transaction, so a status change and
 *    the money it implies commit together or not at all.
 */
@Injectable()
export class SettlementService {
  private readonly logger = new Logger(SettlementService.name);

  constructor(
    private readonly reservations: ReservationRepository,
    private readonly payments: PaymentRepository,
    private readonly ledger: LedgerService,
    @Inject(forwardRef(() => CredibilityService))
    private readonly credibility: CredibilityService,
  ) {}

  /**
   * Settle one reservation. Returns false when it was already settled, so
   * callers can skip their own follow-on side effects.
   */
  async settle(
    reservation: Reservation,
    outcome: SettlementOutcome,
    now: Date,
    em: EntityManager,
  ): Promise<boolean> {
    if (await this.reservations.isSettled(reservation.id, em)) {
      this.logger.debug(
        `Reservation ${reservation.id} is already settled; skipping.`,
      );
      return false;
    }

    // What is genuinely held for this booking, read from the ledger rather
    // than recomputed. It already accounts for a remainder paid online, and
    // it cannot disagree with the accounts the release will draw down.
    const escrowedRial = await this.ledger.getBalance(
      {
        kind: LedgerAccountKind.ESCROW,
        ownerType: LedgerOwnerType.RESERVATION,
        ownerId: reservation.id,
      },
      em,
    );

    const plan = planSettlement({
      reservationId: reservation.id,
      clientId: reservation.clientId,
      providerId: reservation.providerId,
      outcome,
      escrowedRial,
      guaranteeFeeRial: reservation.guaranteeFeeRial,
      commissionRial: this.commissionFor(reservation),
      compensationRial: this.compensationFor(reservation, outcome),
      cancellation:
        outcome === 'client_cancel'
          ? decideCancellation({
              depositFloorRial: applyBasisPoints(
                reservation.totalPriceRial,
                reservation.depositFloorBp,
              ),
              escrowedRial,
              guaranteeFeeRial: reservation.guaranteeFeeRial,
              startTime: reservation.startTime,
              now,
              farHours: reservation.cancelFarHours,
              nearHours: reservation.cancelNearHours,
              midPenaltyBp: reservation.cancelMidPenaltyBp,
              isNoShow: false,
            })
          : undefined,
      occurredAt: now,
    });

    await this.reservations.updateSettlement(
      reservation.id,
      {
        settlementProviderPayableRial: plan.providerPayableRial,
        settlementPlatformFeeRial:
          plan.platformCommissionRial + reservation.guaranteeFeeRial,
      },
      em,
    );

    if (plan.entry) {
      await this.ledger.post(plan.entry, em);
      // Escrow is now empty for this booking either way — released to the
      // provider, or returned to the client.
      await this.payments.markEscrowReleased(reservation.id, em);
    }

    // The client's standing is a function of outcomes, so this is exactly
    // when it changes. Recomputed rather than incremented: strikes age out of
    // the rolling window on their own.
    await this.credibility.recalculate(reservation.clientId, em);

    this.logger.log(
      `Settled ${reservation.id} as ${outcome}: provider=${plan.providerPayableRial} ` +
        `client=${plan.clientRefundRial} commission=${plan.platformCommissionRial}`,
    );
    return true;
  }

  /**
   * Commission only ever applies to an outcome the provider is actually paid
   * for. A cancellation penalty is compensation for a burned slot, not a
   * booking Vaghty delivered, so no commission is taken from it.
   */
  private commissionFor(reservation: Reservation): number {
    if (!reservation.commissionApplies) {
      return 0;
    }
    return applyBasisPoints(
      reservation.totalPriceRial,
      reservation.commissionRateBp,
    );
  }

  /**
   * Goodwill credit when the provider is at fault, charged to the PROVIDER.
   * If a salon could cancel for free, the «ضمانت نوبت» promise would be a
   * lie and the brand would burn in its first month
   * (docs/سند-مدل-درآمدی-Vaghty.md §4.1).
   */
  private compensationFor(
    reservation: Reservation,
    outcome: SettlementOutcome,
  ): number {
    const providerAtFault =
      outcome === 'provider_cancel' || outcome === 'no_show_provider';
    if (!providerAtFault) {
      return 0;
    }
    return applyBasisPoints(
      reservation.totalPriceRial,
      reservation.providerCompensationRateBp,
    );
  }
}
