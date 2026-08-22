import { randomUUID } from 'node:crypto';
import { Inject, Injectable, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { AttributionService } from '../attribution/attribution.service';
import { PlatformSettingKey, RemainderStatus } from '../../common/enums';
import {
  assertDepositWithinBand,
  computeBlendedDepositFloor,
  computeRemainder,
} from '../pricing/deposit.calculator';
import { computeGuaranteeFee } from '../pricing/guarantee-fee.calculator';
import { decideCancellation } from '../pricing/cancellation.calculator';
import { applyBasisPoints } from '../../common/utils/basis-points.util';
import { CancellationPreviewResponse } from './dto/cancellation-preview.response';
import { LedgerService } from '../ledger/ledger.service';
import { WalletService } from '../wallet/wallet.service';
import { SettlementService } from './settlement.service';
import { SettlementRequestRepository } from './repositories/settlement-request.repository';
import { CredibilityService } from '../credibility/credibility.service';
import { EscrowReleaseProducer } from '../queue/producers/escrow-release.producer';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
} from '../../common/enums';
import { DataSource, EntityManager } from 'typeorm';
import { ReservationRepository } from './repositories/reservation.repository';
import { ReservationLineItemRepository } from './repositories/reservation-line-item.repository';
import { DisputeRepository } from './repositories/dispute.repository';
import { ReservationStateMachine } from './reservation-state.machine';
import { SlotLockService } from './slot-lock.service';
import { ReservationNotifier } from './reservation-notifier.service';
import { Reservation } from './entities/reservation.entity';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { ServiceRepository } from '../providers/repositories/service.repository';
import { ClientRepository } from '../clients/repositories/client.repository';
import { normalizeIranPhone } from '../../common/utils/phone.util';
import { AvailabilityService } from '../availability/availability.service';
import { PaymentsService } from '../payments/payments.service';
import { PaymentRepository } from '../payments/repositories/payment.repository';
import { HoldExpiryProducer } from '../queue/producers/hold-expiry.producer';
import { RemindersProducer } from '../queue/producers/reminders.producer';
import { OutcomeDefaultProducer } from '../queue/producers/outcome-default.producer';
import { CreateReservationDto } from './dto/create-reservation.dto';
import { CreateWalkInDto } from './dto/create-walk-in.dto';
import { CreateReservationResponse } from './dto/create-reservation.response';
import { ConfirmReservationResponse } from './dto/confirm-reservation.response';
import { RescheduleReservationDto } from './dto/reschedule-reservation.dto';
import { ReservationOutcome } from './dto/record-outcome.dto';
import { DisputeResponse } from './dto/dispute.response';
import {
  ReservationDetailResponse,
  ReservationViewerRole,
} from './dto/reservation-detail.response';
import { DomainException } from '../../common/exceptions/domain.exception';
import { isPostgresErrorCode } from '../../common/utils/postgres-error.util';
import {
  AuthSubjectType,
  CancelledBy,
  Language,
  ReservationStatus,
} from '../../common/enums';

/**
 * The reservation lifecycle's orchestrator: hold -> confirm -> cancel /
 * reschedule -> outcome -> dispute (docs/roadmap.md §11). This is
 * deliberately the one place that coordinates Availability, Payments,
 * Providers, Notifications, and the Queue for a reservation — the
 * Application Service for this bounded context, not a SOLID violation:
 * its one reason to change is "a reservation lifecycle rule changed."
 * Every status mutation goes through ReservationStateMachine.transition();
 * an ad-hoc `reservation.status = X` assignment anywhere in this file would
 * be a bug by definition.
 */
@Injectable()
export class ReservationsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly reservationRepository: ReservationRepository,
    private readonly lineItemRepository: ReservationLineItemRepository,
    private readonly disputeRepository: DisputeRepository,
    private readonly paymentRepository: PaymentRepository,
    private readonly stateMachine: ReservationStateMachine,
    private readonly slotLock: SlotLockService,
    private readonly providerRepository: ProviderRepository,
    private readonly serviceRepository: ServiceRepository,
    private readonly clientRepository: ClientRepository,
    private readonly availabilityService: AvailabilityService,
    @Inject(forwardRef(() => PaymentsService))
    private readonly paymentsService: PaymentsService,
    private readonly notifier: ReservationNotifier,
    private readonly holdExpiryProducer: HoldExpiryProducer,
    private readonly remindersProducer: RemindersProducer,
    private readonly outcomeDefaultProducer: OutcomeDefaultProducer,
    private readonly config: ConfigService,
    private readonly platformSettings: PlatformSettingsService,
    @Inject(forwardRef(() => AttributionService))
    private readonly attribution: AttributionService,
    private readonly ledger: LedgerService,
    private readonly wallet: WalletService,
    private readonly settlement: SettlementService,
    private readonly escrowReleaseProducer: EscrowReleaseProducer,
    private readonly settlementRequests: SettlementRequestRepository,
    @Inject(forwardRef(() => CredibilityService))
    private readonly credibility: CredibilityService,
  ) {}

  /**
   * POST /reservations — the 8-step hold-creation sequence (docs/roadmap.md
   * §11.3). Three-layer double-booking defense in action here: the
   * application-level availability check (step 3), the ephemeral Redis lock
   * (step 4), and the Postgres exclusion constraint backstopping the insert
   * itself (step 5) for the race window the first two can't fully close.
   */
  async createHold(
    clientId: string,
    dto: CreateReservationDto,
  ): Promise<CreateReservationResponse> {
    const provider = await this.providerRepository.findApprovedByUsername(
      dto.providerUsername,
    );
    if (!provider) {
      throw new DomainException('PROVIDER_NOT_FOUND');
    }

    const services = await this.serviceRepository.findActiveOwnedByIds(
      dto.serviceIds,
      provider.id,
    );
    if (services.length !== dto.serviceIds.length) {
      throw new DomainException('SERVICE_NOT_AVAILABLE');
    }

    const totalDurationMin = services.reduce(
      (sum, s) => sum + s.durationMin,
      0,
    );
    const totalPriceRial = services.reduce((sum, s) => sum + s.priceRial, 0);
    // A free booking needs no gateway, so it stays available while payments
    // are switched off. A paid one is refused outright rather than held:
    // creating a `held` row nobody can ever confirm would block the slot for
    // the full hold TTL and hand the client a checkout that dead-ends.
    //
    // Checked here — before validateSlot and before the Redis lock is
    // acquired — so a refusal costs nothing. Placing it after the lock leaks
    // that lock on the throw, taking the slot out of circulation for the
    // whole TTL: the precise failure this guard exists to prevent.
    const isFree = totalPriceRial === 0;
    if (!isFree && !this.config.getOrThrow<boolean>('payments.enabled')) {
      throw new DomainException('PAYMENTS_DISABLED');
    }

    const startUtc = new Date(dto.startTime);
    const endUtc = new Date(startUtc.getTime() + totalDurationMin * 60_000);

    await this.availabilityService.validateSlot(
      provider.id,
      startUtc,
      totalDurationMin,
    );

    // Pre-generated so the ephemeral Redis lock and the persisted row always
    // agree on "this reservation's id" before either exists.
    const reservationId = randomUUID();
    const acquired = await this.slotLock.acquire(
      provider.id,
      startUtc,
      reservationId,
    );
    if (!acquired) {
      throw new DomainException('SLOT_UNAVAILABLE');
    }

    const holdTtlSeconds = this.config.getOrThrow<number>('hold.ttlSeconds');
    const holdExpiresAt = new Date(Date.now() + holdTtlSeconds * 1000);

    // ── Price the booking, once, and freeze it ─────────────────────────
    //
    // Every rate below is read here and snapshotted onto the reservation.
    // Settlement never re-reads platform_settings: an admin raising the
    // commission tomorrow must not silently re-price a booking sold today.
    const settings = await this.platformSettings.getSnapshot();

    // Layer one and two of the deposit rule, blended across the booked
    // services (docs/سند-مدل-درآمدی-Vaghty.md §2.1), plus the client's own
    // credibility floor — a history of no-shows follows them to every salon,
    // not just the one they stood up. Layer three, their choice above the
    // floor, is validated just below.
    const clientMinDepositBp = await this.credibility.getMinDepositBp(clientId);
    const floor = computeBlendedDepositFloor(
      services.map((service) => ({
        priceRial: service.priceRial,
        depositFloorBp: service.depositFloorBp,
      })),
      settings[PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP],
      clientMinDepositBp,
    );

    // Omitting the deposit means "pay the minimum you will accept", which is
    // the floor — not zero, and not the full price.
    const depositRial = dto.depositRial ?? floor.floorRial;
    assertDepositWithinBand(depositRial, floor);

    // The guarantee fee is a share of the SERVICE price, not of the deposit:
    // two clients booking the same haircut owe the same guarantee whether one
    // pays 30% and the other 100%.
    const guaranteeFeeRial = isFree
      ? 0
      : computeGuaranteeFee(
          totalPriceRial,
          settings[PlatformSettingKey.GUARANTEE_FEE_RATE_BP],
          settings[PlatformSettingKey.GUARANTEE_FEE_CAP_RIAL],
        );

    const remainderRial = computeRemainder(totalPriceRial, depositRial);

    /**
     * Can the client's credit cover this booking outright?
     *
     * ── WHY FULL COVERAGE ONLY, AND NOT A PARTIAL TOP-UP ──────────────────
     * Partial credit needs the wallet debited while a gateway payment is
     * still in flight, which creates a window the current design has no
     * answer for: the debit must be posted at hold time to reserve the money,
     * and then unwound if the hold expires or the card is declined — a new
     * reversal path through the expiry sweeper, the release endpoint and the
     * payment-failure leg, each of which has to be idempotent.
     *
     * Full coverage has none of that. There is no gateway leg, so the booking
     * confirms in the same transaction that posts the debit: either both
     * happen or neither does, and an expired hold was never charged because
     * nothing was written until it was paid.
     *
     * final-product §17's promise — "apply it to a new reservation" — is met
     * by this case, which is also the common one: a client holding credit
     * from a cancelled booking is usually rebooking something comparable.
     * Partial credit is a real enhancement and is deliberately deferred
     * rather than half-built into money code.
     *
     * When the balance is short the flag is IGNORED rather than rejected. A
     * client who asked to use credit and has too little wants the booking,
     * not an error; `money.walletAppliedRial` reports what actually happened.
     */
    const payableNowRial = depositRial + guaranteeFeeRial;
    let walletAppliedRial = 0;
    if (dto.useWalletCredit && !isFree && payableNowRial > 0) {
      const balanceRial = await this.wallet.getClientBalance(clientId);
      if (balanceRial >= payableNowRial) {
        walletAppliedRial = payableNowRial;
      }
    }
    // Settled on creation: nothing left for a gateway to collect.
    const settledOnCreation = isFree || walletAppliedRial === payableNowRial;

    // Who brought this client decides whether commission applies at all.
    // Decided once, here, and frozen — re-deriving it after the client has
    // booked again would charge a different number than they were quoted.
    const commission = await this.attribution.decide({
      providerId: provider.id,
      clientId,
      servicePriceRial: totalPriceRial,
      commissionRateBp: settings[PlatformSettingKey.COMMISSION_RATE_BP],
      deeplinkToken: dto.deeplinkToken ?? null,
      at: new Date(),
    });

    let reservation: Reservation;
    try {
      reservation = await this.dataSource.transaction(async (em) => {
        const created = await this.reservationRepository.insertHold(
          {
            id: reservationId,
            providerId: provider.id,
            clientId,
            startTime: startUtc,
            endTime: endUtc,
            totalPriceRial,
            // Superseded by guaranteeFeeRial; written as 0 so historical rows
            // stay distinguishable from new ones (docs/api-gap.md §4.3).
            bookingFeeRial: 0,
            totalDurationMin,
            holdExpiresAt,
            depositFloorBp: floor.effectiveFloorBp,
            depositRial,
            guaranteeFeeRial,
            remainderRial,
            walletAppliedRial,
            remainderStatus:
              remainderRial > 0
                ? RemainderStatus.PENDING
                : RemainderStatus.NOT_DUE,
            commissionRateBp: settings[PlatformSettingKey.COMMISSION_RATE_BP],
            commissionApplies: commission.commissionApplies,
            cancelFarHours: settings[PlatformSettingKey.CANCEL_FAR_HOURS],
            cancelNearHours: settings[PlatformSettingKey.CANCEL_NEAR_HOURS],
            cancelMidPenaltyBp:
              settings[PlatformSettingKey.CANCEL_MID_PENALTY_BP],
            disputeWindowHours:
              settings[PlatformSettingKey.DISPUTE_WINDOW_HOURS],
            providerCompensationRateBp:
              settings[PlatformSettingKey.PROVIDER_COMPENSATION_RATE_BP],
          },
          em,
        );
        // The evidence behind commissionApplies, written in the same
        // transaction so a booking can never exist without it.
        await this.attribution.record(created.id, commission, em);
        await this.lineItemRepository.insertMany(
          services.map((service) => ({
            reservationId: created.id,
            serviceId: service.id,
            serviceNameSnapshot: service.name,
            durationMinSnapshot: service.durationMin,
            priceRialSnapshot: service.priceRial,
          })),
          em,
        );
        return created;
      });
    } catch (error) {
      // A raw, uncaught Postgres 23P01 here is the exclusion-constraint
      // backstop catching the race validateSlot's pre-check couldn't fully
      // close — release the lock we hold and let the ORIGINAL error
      // propagate unchanged; the global filter (Phase 3) maps 23P01 to
      // SLOT_UNAVAILABLE by constraint name.
      await this.slotLock.release(provider.id, startUtc, reservationId);
      throw error;
    }

    if (settledOnCreation) {
      // Nothing left to pay, so there is nothing to wait for: go straight to
      // confirmed rather than parking the client in a hold that no payment
      // will ever resolve. Routed through the state machine (held ->
      // confirmed is a legal edge) rather than assigning `status` directly.
      //
      // Two ways to get here — a free booking, and one paid entirely from
      // credit — and they differ in exactly one respect: the second moves
      // money, so it posts a ledger entry inside this same transaction. If
      // the posting fails (an overdraft, because the balance was spent
      // between the read above and this lock), the whole transaction rolls
      // back and the reservation is never confirmed. That check-then-act race
      // is why the debit is posted here rather than trusted from the earlier
      // balance read.
      const confirmed = await this.dataSource.transaction(async (em) => {
        const locked = await this.reservationRepository.lockById(
          reservation.id,
          em,
        );
        if (!locked) {
          throw new DomainException('NOT_FOUND');
        }
        if (walletAppliedRial > 0) {
          await this.postWalletCaptureEntry(locked, walletAppliedRial, em);
        }
        this.stateMachine.transition(locked, ReservationStatus.CONFIRMED);
        // Clear the hold deadline: a confirmed booking has no expiry, and
        // leaving one set would make it look expired to anything that reads
        // the field.
        locked.holdExpiresAt = null;
        return this.reservationRepository.save(locked, em);
      });

      await this.applyConfirmedSideEffects(confirmed);
      return CreateReservationResponse.fromEntity(confirmed);
    }

    await this.holdExpiryProducer.schedule(
      reservation.id,
      holdTtlSeconds * 1000,
    );

    return CreateReservationResponse.fromEntity(reservation);
  }

  /**
   * B9 — the walk-in. A provider records an appointment for someone who
   * turned up at the door.
   *
   * ── WHY THIS BOOKING IS WORTH NOTHING TO VAGHTY, AND WHY THAT IS RIGHT ──
   *
   * Under the deposit model, commission is owed on bookings VAGHTY SOURCED.
   * A person standing in the shop was sourced by the shop. So:
   *
   *   commissionApplies = false   — nobody found this client for the provider
   *   depositRial       = 0       — there is no checkout to take a deposit at
   *   guaranteeFeeRial  = 0       — the fee secures a deposit; there is none
   *
   * That makes a walk-in a zero-revenue booking occupying a slot, which is
   * the correct outcome and not a leak to be plugged. The alternative —
   * charging for a client the barber found themselves — is the thing that
   * makes providers stop recording walk-ins at all, and a calendar that only
   * contains the bookings the platform earns from is a calendar nobody can
   * run a business on.
   *
   * `master-10-day-plan.md` D4-T08 flags this for founder confirmation
   * before launch. The derivation above is what it is being confirmed
   * against. (The stale blocker in `providers/docs/backlog.md` assumed the
   * Generation-2 flat 50,000 T booking fee, which no longer exists.)
   *
   * ── WHY IT IS CONFIRMED IMMEDIATELY AND NEVER HELD ─────────────────────
   *
   * A hold exists to reserve a slot while a client checks out. There is no
   * checkout here — the appointment is already happening, or already
   * happened. Creating a `held` row would schedule a hold-expiry job to
   * cancel an appointment that is physically taking place.
   *
   * ── WHAT IS STILL ENFORCED ─────────────────────────────────────────────
   *
   * The overlap guarantee. The `no_overlapping_reservations` EXCLUDE
   * constraint applies to this row exactly as it does to any other, so a
   * walk-in cannot be recorded over a confirmed booking — it surfaces as
   * SLOT_UNAVAILABLE like any other collision.
   *
   * What is deliberately NOT enforced is the working-hours check. A provider
   * squeezing someone in before opening is the single most common walk-in
   * there is, and refusing to record it would not stop it happening — it
   * would only keep it out of the calendar, out of the stats, and out of the
   * client's history. The provider is the authority on their own availability;
   * `validateSlot` exists to stop STRANGERS booking outside it.
   *
   * ── THE REMAINDER ──────────────────────────────────────────────────────
   *
   * The whole price is owed at the chair, so `remainderRial` is the full
   * price at `PENDING`. It is not written as SETTLED_OFFLINE here even
   * though cash is about to change hands: that status is an assertion that
   * the provider has been paid, and it belongs to the moment they say so
   * (`/mark-settled-offline`), not to the moment they create the row.
   */
  async createWalkIn(
    providerId: string,
    dto: CreateWalkInDto,
  ): Promise<CreateReservationResponse> {
    const services = await this.serviceRepository.findActiveOwnedByIds(
      dto.serviceIds,
      providerId,
    );
    if (services.length !== dto.serviceIds.length) {
      throw new DomainException('SERVICE_NOT_AVAILABLE');
    }

    const totalDurationMin = services.reduce(
      (sum, service) => sum + service.durationMin,
      0,
    );
    const totalPriceRial = services.reduce(
      (sum, service) => sum + service.priceRial,
      0,
    );

    const startUtc = new Date(dto.startTime);
    const endUtc = new Date(startUtc.getTime() + totalDurationMin * 60_000);

    // Canonicalized through the same function the OTP path uses, so the
    // client this creates is findable by the account they later log into.
    // A provider typing `0912…` and the client logging in as `+98912…` must
    // resolve to one row, or the walk-in disappears from their history.
    const phone = normalizeIranPhone(dto.phone);

    // No PAYMENTS_ENABLED check: this booking never reaches a gateway, so
    // the switch that governs gateway capture has nothing to say about it.
    // A provider must be able to record their day with payments dark.
    const settings = await this.platformSettings.getSnapshot();

    const reservation = await this.dataSource.transaction(async (em) => {
      // Find-or-create INSIDE the transaction: two walk-ins recorded for the
      // same new number at once would otherwise both miss the lookup and both
      // insert, and `clients.phone` is uniquely indexed — the second would
      // fail on a constraint rather than reusing the first's row.
      const client =
        (await this.clientRepository.findByPhone(phone)) ??
        (await this.clientRepository.createUnverified(
          phone,
          dto.clientName?.trim() || null,
          Language.FA,
          em,
        ));

      const created = await this.reservationRepository.insertHold(
        {
          providerId,
          clientId: client.id,
          startTime: startUtc,
          endTime: endUtc,
          totalPriceRial,
          bookingFeeRial: 0,
          totalDurationMin,
          // No hold, so no expiry. The row is transitioned to CONFIRMED
          // below before anything can observe it as held.
          holdExpiresAt: null,
          // The floor is snapshotted as zero rather than the platform's,
          // because zero is the floor that was actually applied. Writing the
          // platform floor onto a booking that took no deposit would make
          // every later reader think a deposit was skipped in error.
          depositFloorBp: 0,
          depositRial: 0,
          guaranteeFeeRial: 0,
          remainderRial: totalPriceRial,
          walletAppliedRial: 0,
          remainderStatus:
            totalPriceRial > 0
              ? RemainderStatus.PENDING
              : RemainderStatus.NOT_DUE,
          // The rate is still snapshotted even though it does not apply, so
          // the row records what the rate WAS — `commissionApplies: false` is
          // the fact that matters, and a zero rate beside it would be
          // indistinguishable from a booking made when commission was off.
          commissionRateBp: settings[PlatformSettingKey.COMMISSION_RATE_BP],
          commissionApplies: false,
          cancelFarHours: settings[PlatformSettingKey.CANCEL_FAR_HOURS],
          cancelNearHours: settings[PlatformSettingKey.CANCEL_NEAR_HOURS],
          cancelMidPenaltyBp:
            settings[PlatformSettingKey.CANCEL_MID_PENALTY_BP],
          disputeWindowHours: settings[PlatformSettingKey.DISPUTE_WINDOW_HOURS],
          providerCompensationRateBp:
            settings[PlatformSettingKey.PROVIDER_COMPENSATION_RATE_BP],
        },
        em,
      );

      await this.lineItemRepository.insertMany(
        services.map((service) => ({
          reservationId: created.id,
          serviceId: service.id,
          serviceNameSnapshot: service.name,
          durationMinSnapshot: service.durationMin,
          priceRialSnapshot: service.priceRial,
        })),
        em,
      );

      // Through the state machine, not by assignment — held → confirmed is a
      // legal edge and this is the same route the free-booking path takes.
      this.stateMachine.transition(created, ReservationStatus.CONFIRMED);
      return this.reservationRepository.save(created, em);
    });

    // ── Which confirmed-booking side effects apply, and which do not ──────
    //
    // NOT applyConfirmedSideEffects(), deliberately — three of the four
    // things it does are wrong for a walk-in:
    //
    //   · no hold-expiry job was scheduled, so there is none to cancel;
    //   · no Redis slot lock was taken, so there is none to release;
    //   · the confirmation SMS and the 24h/2h reminders would text someone
    //     about an appointment that is happening right now, at a number
    //     WE HAVE NOT VERIFIED and which they never gave us — a provider
    //     typed it. Sending to it is both useless and the one genuinely
    //     user-hostile thing this endpoint could do.
    //
    // The fourth one does apply, and omitting it would be a real bug: the
    // outcome-default job is what moves a confirmed booking to `completed`
    // when nobody records an outcome. Without it every walk-in would sit at
    // `confirmed` forever — invisible to completion rate, to revenue, and to
    // settlement — which is exactly the class of silent-zero defect the
    // earnings query was already fixed for once.
    await this.outcomeDefaultProducer.schedule(
      reservation.id,
      reservation.endTime,
    );

    return CreateReservationResponse.fromEntity(reservation);
  }

  /** GET /reservations/:id. Ownership already enforced by the controller's guard. */
  async getById(
    id: string,
    // Same shape as cancel()'s callerRole. Drives which money serialisation
    // the caller gets: commission and settlement are provider-side facts and
    // must not appear on a client's own reservation detail.
    viewer: ReservationViewerRole = 'client',
  ): Promise<ReservationDetailResponse> {
    const reservation =
      await this.reservationRepository.findByIdWithDetails(id);
    if (!reservation) {
      throw new DomainException('NOT_FOUND');
    }
    return ReservationDetailResponse.fromEntity(reservation, viewer);
  }

  /**
   * POST /reservations/:id/confirm — starts (or refreshes) a payment
   * session for a still-live hold. The reservation only becomes `confirmed`
   * once Phase 12's server-to-server verify succeeds; this method never
   * mutates reservation status itself.
   */
  async confirm(id: string): Promise<ConfirmReservationResponse> {
    const reservation = await this.reservationRepository.findById(id);
    if (!reservation) {
      throw new DomainException('NOT_FOUND');
    }
    // Checked before the hold guard so a free booking gets an accurate
    // reason: it is already confirmed, and reporting HOLD_EXPIRED would send
    // the client off to re-book a slot they already hold.
    if (reservation.totalPriceRial === 0) {
      throw new DomainException('PAYMENT_NOT_REQUIRED');
    }
    if (!this.config.getOrThrow<boolean>('payments.enabled')) {
      throw new DomainException('PAYMENTS_DISABLED');
    }
    const now = Date.now();
    if (
      reservation.status !== ReservationStatus.HELD ||
      !reservation.holdExpiresAt ||
      reservation.holdExpiresAt.getTime() <= now
    ) {
      throw new DomainException('HOLD_EXPIRED');
    }
    const session = await this.paymentsService.createSession(reservation);
    return { redirectUrl: session.redirectUrl };
  }

  /**
   * Phase 12.5's "confirm routine" (docs/roadmap.md §12.5) — the ONE place a
   * server-to-server verified payment turns into a confirmed reservation.
   * Called identically from PaymentsService.handleCallback (the gateway
   * redirect) and PaymentVerificationProcessor (the retry queue), so the two
   * paths can never drift out of sync. Idempotent: locking the row first and
   * returning immediately for an already-CONFIRMED reservation is what stops
   * a callback racing a retry job (or a duplicate callback) from sending a
   * second confirmation SMS or double-scheduling reminders — Notification
   * rows are NOT deduped the way queue jobIds are, so re-entering the
   * post-commit side effects below would double-message a real person.
   *
   * markSucceeded + the held/cancelled_client -> confirmed transition run in
   * ONE transaction (true atomicity: either both happen or neither does,
   * which is what keeps the retry queue's own "still PENDING?" idempotency
   * check correct). The only way this can fail is the one documented edge
   * case: a hold expired (cancelled_client) before the gateway's verify
   * call came back, and another booking took the slot in the meantime — the
   * exclusion constraint fires on the status-flip UPDATE. A `held` row can
   * never hit this: it already occupies the constraint's active set
   * continuously from creation, so held -> confirmed cannot newly collide.
   */
  async confirmPayment(input: {
    reservationId: string;
    paymentId: string;
    refId: string;
    /**
     * The gateway's own cut, if it reported one. Recorded as a ledger expense
     * so CASH_VANDAR tracks what Vandar actually credited rather than the
     * gross — otherwise nightly reconciliation would drift by exactly the
     * accumulated fees.
     */
    gatewayWageRial?: number;
  }): Promise<Reservation> {
    const result = await this.attemptConfirmTransition(input);

    if (result.kind === 'already_resolved') {
      return result.reservation;
    }

    if (result.kind === 'slot_lost') {
      await this.notifier.notifyPaymentIssue(result.reservation.clientId);
      return result.reservation;
    }

    // result.kind === 'confirmed': post-commit side effects. Never inside
    // the DB transaction above — queue/Redis calls must not participate in
    // a rollback, and a job scheduled just before a rollback would fire for
    // a reservation the DB never actually confirmed.
    return this.applyConfirmedSideEffects(result.reservation);
  }

  /**
   * A verified REMAINDER capture.
   *
   * Separate from confirmPayment because nothing about the reservation's
   * status changes — it is already confirmed, and the client is simply
   * finishing paying. The money joins the SAME escrow bucket as the deposit
   * so both release together after the dispute window, rather than the
   * remainder taking a second, differently-timed path to the provider.
   */
  async confirmRemainderPayment(input: {
    reservationId: string;
    paymentId: string;
    amountRial: number;
    gatewayWageRial?: number;
  }): Promise<void> {
    await this.dataSource.transaction(async (em) => {
      const reservation = await this.reservationRepository.lockById(
        input.reservationId,
        em,
      );
      if (!reservation) {
        throw new DomainException('NOT_FOUND');
      }

      // The status guard lives on the request, not the reservation: a
      // duplicate callback must be a no-op, and markPaid only succeeds from
      // PENDING.
      const request = await this.settlementRequests.findByPaymentId(
        input.paymentId,
        em,
      );
      if (!request) {
        throw new DomainException('NOT_FOUND');
      }
      const claimed = await this.settlementRequests.markPaid(request.id, em);
      if (!claimed) {
        return;
      }

      await this.paymentRepository.markSucceeded(
        input.paymentId,
        input.paymentId,
        em,
      );
      await this.reservationRepository.setRemainderStatus(
        input.reservationId,
        RemainderStatus.PAID_ONLINE,
        em,
      );

      const wageRial = input.gatewayWageRial ?? 0;
      await this.ledger.post(
        {
          kind: LedgerTransactionKind.REMAINDER_CAPTURE,
          idempotencyKey: `remainder:${request.id}`,
          reservationId: input.reservationId,
          paymentId: input.paymentId,
          description: `remainder for reservation ${input.reservationId}`,
          legs: [
            {
              kind: LedgerAccountKind.CASH_VANDAR,
              ownerType: LedgerOwnerType.PLATFORM,
              ownerId: null,
              amountRial: input.amountRial - wageRial,
            },
            ...(wageRial > 0
              ? [
                  {
                    kind: LedgerAccountKind.EXPENSE_GATEWAY_WAGE,
                    ownerType: LedgerOwnerType.PLATFORM,
                    ownerId: null,
                    amountRial: wageRial,
                  },
                ]
              : []),
            {
              // Same escrow account as the deposit — one bucket per booking.
              kind: LedgerAccountKind.ESCROW,
              ownerType: LedgerOwnerType.RESERVATION,
              ownerId: input.reservationId,
              amountRial: -input.amountRial,
            },
          ],
        },
        em,
      );
    });
  }

  /**
   * Everything that must happen once a reservation is durably `confirmed`,
   * regardless of *why* it confirmed.
   *
   * Shared by the paid path (a verified gateway payment) and the free path
   * (a zero-price booking, which confirms at creation with no payment at
   * all). Extracted rather than duplicated so the two can never drift — a
   * free booking that silently skipped its reminders or its outcome-default
   * job would look fine right up until the appointment was never followed up.
   *
   * Always post-commit: queue and Redis calls must not participate in a DB
   * transaction that might still roll back.
   */
  private async applyConfirmedSideEffects(
    reservation: Reservation,
  ): Promise<Reservation> {
    // A no-op when no hold-expiry job was ever scheduled (the free path).
    await this.holdExpiryProducer.cancel(reservation.id);
    await this.slotLock.release(
      reservation.providerId,
      reservation.startTime,
      reservation.id,
    );

    const withDetails = await this.reservationRepository.findByIdWithDetails(
      reservation.id,
    );
    if (!withDetails) {
      throw new DomainException('NOT_FOUND');
    }
    await this.notifier.notifyConfirmed(withDetails);
    await this.remindersProducer.scheduleBoth(
      withDetails.id,
      withDetails.startTime,
    );
    await this.outcomeDefaultProducer.schedule(
      withDetails.id,
      withDetails.endTime,
    );

    return withDetails;
  }

  /**
   * The transactional half of confirmPayment, split out as its own method so
   * every branch returns its own self-describing result — no outer mutable
   * variable shared across the try/catch and the transaction closures.
   */
  /**
   * The booking-capture journal entry.
   *
   * Cash arrives net of the gateway's fee, the deposit becomes a liability
   * held in escrow for this specific reservation, and the guarantee fee is
   * recognised as revenue immediately — it is earned at booking, not at the
   * appointment, which is exactly why it is refundable only on an early
   * cancellation (docs/سند-مدل-درآمدی-Vaghty.md §3.5).
   *
   *   CASH_VANDAR            + (deposit + fee − wage)
   *   EXPENSE_GATEWAY_WAGE   + wage
   *   ESCROW:{reservation}   − deposit
   *   REVENUE_GUARANTEE_FEE  − fee
   */
  private async postCaptureEntry(
    reservation: Reservation,
    input: { paymentId: string; gatewayWageRial?: number },
    em: EntityManager,
  ): Promise<void> {
    const depositRial = reservation.depositRial;
    const feeRial = reservation.guaranteeFeeRial;
    const wageRial = input.gatewayWageRial ?? 0;
    const grossRial = depositRial + feeRial;

    // A free booking moves no money; there is nothing to post.
    if (grossRial === 0) {
      return;
    }

    await this.ledger.post(
      {
        kind: LedgerTransactionKind.BOOKING_CAPTURE,
        idempotencyKey: `capture:${input.paymentId}`,
        reservationId: reservation.id,
        paymentId: input.paymentId,
        description: `deposit + guarantee fee for reservation ${reservation.id}`,
        legs: [
          {
            kind: LedgerAccountKind.CASH_VANDAR,
            ownerType: LedgerOwnerType.PLATFORM,
            ownerId: null,
            amountRial: grossRial - wageRial,
          },
          ...(wageRial > 0
            ? [
                {
                  kind: LedgerAccountKind.EXPENSE_GATEWAY_WAGE,
                  ownerType: LedgerOwnerType.PLATFORM,
                  ownerId: null,
                  amountRial: wageRial,
                },
              ]
            : []),
          ...(depositRial > 0
            ? [
                {
                  kind: LedgerAccountKind.ESCROW,
                  ownerType: LedgerOwnerType.RESERVATION,
                  ownerId: reservation.id,
                  amountRial: -depositRial,
                },
              ]
            : []),
          ...(feeRial > 0
            ? [
                {
                  kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
                  ownerType: LedgerOwnerType.PLATFORM,
                  ownerId: null,
                  amountRial: -feeRial,
                },
              ]
            : []),
        ],
      },
      em,
    );
  }

  /**
   * The wallet-paid twin of `postCaptureEntry`.
   *
   * Identical in every leg except the one that funds it: instead of cash
   * arriving from the gateway (`CASH_VANDAR`), the client's own credit is
   * drawn down. Legs are accounting-signed — positive debits, negative
   * credits — so a DEBIT on `CLIENT_WALLET` (a liability) is what reduces the
   * balance we owe them, and the deposit and fee are credited exactly as they
   * are on the cash path.
   *
   * No gateway wage leg: no gateway was involved, which is the whole point
   * and is worth roughly 1–2% of the booking to the platform.
   *
   * Overdraft is not checked here. `CLIENT_WALLET` is absent from
   * `NEGATIVE_ALLOWED_KINDS`, so LedgerService enforces it with a conditional
   * UPDATE — a real guard against a concurrent spend, which a read-then-write
   * check in this method would not be.
   */
  private async postWalletCaptureEntry(
    reservation: Reservation,
    walletAppliedRial: number,
    em: EntityManager,
  ): Promise<void> {
    const depositRial = reservation.depositRial;
    const feeRial = reservation.guaranteeFeeRial;

    await this.ledger.post(
      {
        kind: LedgerTransactionKind.BOOKING_CAPTURE,
        // Keyed on the reservation, not a payment: there is no payment row,
        // and one booking can only ever be captured from credit once.
        idempotencyKey: `wallet-capture:${reservation.id}`,
        reservationId: reservation.id,
        description: `deposit + guarantee fee paid from client credit for reservation ${reservation.id}`,
        legs: [
          {
            kind: LedgerAccountKind.CLIENT_WALLET,
            ownerType: LedgerOwnerType.CLIENT,
            ownerId: reservation.clientId,
            amountRial: walletAppliedRial,
          },
          ...(depositRial > 0
            ? [
                {
                  kind: LedgerAccountKind.ESCROW,
                  ownerType: LedgerOwnerType.RESERVATION,
                  ownerId: reservation.id,
                  amountRial: -depositRial,
                },
              ]
            : []),
          ...(feeRial > 0
            ? [
                {
                  kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
                  ownerType: LedgerOwnerType.PLATFORM,
                  ownerId: null,
                  amountRial: -feeRial,
                },
              ]
            : []),
        ],
      },
      em,
    );
  }

  private async attemptConfirmTransition(input: {
    reservationId: string;
    paymentId: string;
    refId: string;
    gatewayWageRial?: number;
  }): Promise<
    | { kind: 'already_resolved'; reservation: Reservation }
    | { kind: 'confirmed'; reservation: Reservation }
    | { kind: 'slot_lost'; reservation: Reservation }
  > {
    try {
      return await this.dataSource.transaction(async (em) => {
        const r = await this.reservationRepository.lockById(
          input.reservationId,
          em,
        );
        if (!r) {
          throw new DomainException('NOT_FOUND');
        }
        // Any status other than the two transitionable ones is either
        // already-confirmed (the common idempotent re-entry case) or a rare
        // terminal state a very-late retry landed on after the reservation
        // was independently resolved elsewhere — both are a safe no-op here,
        // never a reason to fail a payment that has, in fact, verified.
        if (
          r.status !== ReservationStatus.HELD &&
          r.status !== ReservationStatus.CANCELLED_CLIENT
        ) {
          return { kind: 'already_resolved' as const, reservation: r };
        }

        await this.paymentRepository.markSucceeded(
          input.paymentId,
          input.refId,
          em,
        );
        this.stateMachine.transition(r, ReservationStatus.CONFIRMED);
        const saved = await this.reservationRepository.save(r, em);

        // Record the money in the same transaction that confirms the
        // booking. Keyed to the payment, so a duplicate gateway callback or
        // a BullMQ retry re-posts nothing.
        await this.postCaptureEntry(saved, input, em);

        return { kind: 'confirmed' as const, reservation: saved };
      });
    } catch (error) {
      if (!isPostgresErrorCode(error, '23P01')) {
        throw error;
      }
      // The whole transaction above rolled back, INCLUDING markSucceeded —
      // re-apply the payment write on its own (durable regardless of the
      // reservation's fate) and leave the reservation cancelled_client with
      // an open system dispute flagging it for a manual admin refund
      // (docs/roadmap.md §12.5's "paid-but-slot-lost" case).
      const stale = await this.reservationRepository.findById(
        input.reservationId,
      );
      if (!stale) {
        throw new DomainException('NOT_FOUND');
      }
      await this.dataSource.transaction(async (em) => {
        await this.paymentRepository.markSucceeded(
          input.paymentId,
          input.refId,
          em,
        );
        const existingDispute =
          await this.disputeRepository.findByReservationId(stale.id);
        if (!existingDispute) {
          await this.disputeRepository.insert(
            {
              reservationId: stale.id,
              raisedByClientId: stale.clientId,
              reason:
                'system: payment verified after the hold had already expired, and the slot was taken by another booking before re-confirmation could complete. Needs manual refund review.',
            },
            em,
          );
        }
      });
      return { kind: 'slot_lost' as const, reservation: stale };
    }
  }

  /** DELETE /reservations/:id — early release of a still-held (unpaid) reservation. */
  async releaseHold(id: string): Promise<void> {
    const released = await this.dataSource.transaction(async (em) => {
      const reservation = await this.reservationRepository.lockById(id, em);
      if (!reservation) {
        throw new DomainException('NOT_FOUND');
      }
      if (reservation.status !== ReservationStatus.HELD) {
        throw new DomainException('INVALID_STATE_TRANSITION');
      }
      this.stateMachine.transition(
        reservation,
        ReservationStatus.CANCELLED_CLIENT,
        {
          cancelledBy: CancelledBy.CLIENT,
        },
      );
      return this.reservationRepository.save(reservation, em);
    });

    await this.holdExpiryProducer.cancel(released.id);
    await this.slotLock.release(
      released.providerId,
      released.startTime,
      released.id,
    );
  }

  /**
   * GET /reservations/:id/cancellation-preview — price the cancellation without
   * performing it.
   *
   * Reproduces SettlementService's `client_cancel` branch exactly: the same
   * `decideCancellation` call, the same snapshot columns, and the same live
   * escrow balance read from the ledger rather than recomputed. If these two
   * ever disagree, the client was quoted one number and charged another, so
   * they are deliberately built from the same inputs in the same order.
   *
   * Read-only: no transaction, no lock, no state change.
   */
  async previewCancellation(id: string): Promise<CancellationPreviewResponse> {
    const reservation = await this.reservationRepository.findById(id);
    if (!reservation) {
      throw new DomainException('NOT_FOUND');
    }

    const escrowedRial = await this.ledger.getBalance({
      kind: LedgerAccountKind.ESCROW,
      ownerType: LedgerOwnerType.RESERVATION,
      ownerId: reservation.id,
    });

    const now = new Date();
    const outcome = decideCancellation({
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
    });

    const hoursUntilStart =
      (reservation.startTime.getTime() - now.getTime()) / 3_600_000;

    // When the next boundary falls, so a UI can say "free until Tuesday 09:00"
    // instead of manufacturing urgency. Null once the worst tier is reached —
    // there is nothing further to warn about.
    const hoursUntilNextTier =
      hoursUntilStart > reservation.cancelFarHours
        ? hoursUntilStart - reservation.cancelFarHours
        : hoursUntilStart >= reservation.cancelNearHours
          ? hoursUntilStart - reservation.cancelNearHours
          : null;

    return {
      tier: outcome.tier,
      hoursUntilStart: Math.round(hoursUntilStart * 10) / 10,
      hoursUntilNextTier:
        hoursUntilNextTier === null
          ? null
          : Math.round(hoursUntilNextTier * 10) / 10,
      penaltyRial: outcome.providerPenaltyRial,
      refundRial: outcome.clientRefundRial,
      guaranteeFeeRefundRial: outcome.guaranteeFeeRefundRial,
      escrowedRial,
      // Mirrors cancel()'s own precondition. False only for a terminal state —
      // never because the appointment is close.
      cancellable: reservation.status === ReservationStatus.CONFIRMED,
    };
  }

  /**
   * POST /reservations/:id/cancel.
   *
   * A client may ALWAYS cancel — the four-tier policy prices the cancellation
   * rather than forbidding it, and SettlementService moves the money. Provider
   * cancellation is likewise allowed anytime and additionally compensates the
   * client out of the provider's own wallet.
   *
   * (This comment previously described the pre-pivot rule — "inside the window
   * the client is simply blocked, no forfeit, refunds are a manual admin
   * matter" — which the code beneath it had already stopped doing.)
   */
  async cancel(id: string, callerRole: 'client' | 'provider'): Promise<void> {
    const cancelled = await this.dataSource.transaction(async (em) => {
      const reservation = await this.reservationRepository.lockById(id, em);
      if (!reservation) {
        throw new DomainException('NOT_FOUND');
      }
      if (reservation.status !== ReservationStatus.CONFIRMED) {
        throw new DomainException('INVALID_STATE_TRANSITION');
      }

      // A client may ALWAYS cancel. The old hard block inside the cancel
      // window is gone: refusing the cancellation did not save the slot, it
      // just turned a cancellation into a no-show, because a client facing an
      // identical penalty either way has no reason to tell anyone
      // (docs/سند-مدل-درآمدی-Vaghty.md §3.2). The four-tier policy prices the
      // cancellation instead of forbidding it.
      const now = new Date();
      if (callerRole === 'client') {
        this.stateMachine.transition(
          reservation,
          ReservationStatus.CANCELLED_CLIENT,
          {
            cancelledBy: CancelledBy.CLIENT,
          },
        );
      } else {
        this.stateMachine.transition(
          reservation,
          ReservationStatus.CANCELLED_PROVIDER,
          {
            cancelledBy: CancelledBy.PROVIDER,
          },
        );
      }

      const saved = await this.reservationRepository.save(reservation, em);

      // Money moves in the same transaction as the status change, so a
      // cancelled booking can never exist without its settlement.
      await this.settlement.settle(
        saved,
        callerRole === 'client' ? 'client_cancel' : 'provider_cancel',
        now,
        em,
      );

      return saved;
    });

    await this.remindersProducer.cancelBoth(cancelled.id);
    await this.outcomeDefaultProducer.cancel(cancelled.id);
    // Settlement already happened above; any pending release would now be a
    // second attempt to move the same money.
    await this.escrowReleaseProducer.cancel(cancelled.id);

    if (callerRole === 'client') {
      await this.notifier.notifyCancellation({
        recipientType: AuthSubjectType.PROVIDER,
        recipientId: cancelled.providerId,
        startTimeUtc: cancelled.startTime,
      });
    } else {
      const withDetails = await this.reservationRepository.findByIdWithDetails(
        cancelled.id,
      );
      await this.notifier.notifyCancellation({
        recipientType: AuthSubjectType.CLIENT,
        recipientId: cancelled.clientId,
        startTimeUtc: cancelled.startTime,
        rebookFreeLang: withDetails?.client.preferredLang ?? Language.FA,
      });
    }
  }

  /**
   * POST /reservations/:id/reschedule — {newStartTime} only (the service
   * selection is carried over verbatim). Unlocked pre-checks give a clean
   * error for the common case; the transaction re-checks status under a row
   * lock and the exclusion constraint is the final backstop against a race
   * on the new slot — if it fires, the WHOLE transaction rolls back and the
   * old booking (and its payment link) is left exactly as it was.
   */
  async reschedule(
    id: string,
    dto: RescheduleReservationDto,
  ): Promise<ReservationDetailResponse> {
    const oldReservation = await this.reservationRepository.findById(id);
    if (!oldReservation) {
      throw new DomainException('NOT_FOUND');
    }
    if (oldReservation.status !== ReservationStatus.CONFIRMED) {
      throw new DomainException('INVALID_STATE_TRANSITION');
    }
    this.assertOutsideCancelWindow(oldReservation.startTime);

    const oldLineItems = await this.lineItemRepository.listByReservation(
      oldReservation.id,
    );
    const serviceIds = oldLineItems.map((item) => item.serviceId);
    const stillActive = await this.serviceRepository.findActiveOwnedByIds(
      serviceIds,
      oldReservation.providerId,
    );
    if (stillActive.length !== serviceIds.length) {
      throw new DomainException('SERVICE_NOT_AVAILABLE');
    }

    const totalPriceRial = oldLineItems.reduce(
      (sum, item) => sum + item.priceRialSnapshot,
      0,
    );
    if (totalPriceRial !== oldReservation.totalPriceRial) {
      throw new DomainException('RESCHEDULE_PRICE_MISMATCH');
    }
    const totalDurationMin = oldLineItems.reduce(
      (sum, item) => sum + item.durationMinSnapshot,
      0,
    );

    const newStartUtc = new Date(dto.newStartTime);
    const newEndUtc = new Date(
      newStartUtc.getTime() + totalDurationMin * 60_000,
    );
    await this.availabilityService.validateSlot(
      oldReservation.providerId,
      newStartUtc,
      totalDurationMin,
    );

    const payment = await this.paymentRepository.findByReservationId(
      oldReservation.id,
    );

    const newReservation = await this.dataSource.transaction(async (em) => {
      const locked = await this.reservationRepository.lockById(
        oldReservation.id,
        em,
      );
      if (!locked || locked.status !== ReservationStatus.CONFIRMED) {
        throw new DomainException('INVALID_STATE_TRANSITION');
      }

      const created = await this.reservationRepository.insertHold(
        {
          providerId: locked.providerId,
          clientId: locked.clientId,
          startTime: newStartUtc,
          endTime: newEndUtc,
          totalPriceRial,
          // Carry the ORIGINAL booking's fee snapshot — a reschedule is the same
          // already-paid booking moved in time, and must match the amount paid
          // (see the RESCHEDULE_PRICE_MISMATCH guard), never a fresh fee read.
          bookingFeeRial: locked.bookingFeeRial,
          totalDurationMin,
          holdExpiresAt: null,
          // A reschedule is the SAME booking at a new time, so it inherits
          // the original's frozen pricing wholesale. Re-pricing here would
          // let a settings change in through the back door and charge
          // something other than what the client already paid.
          depositFloorBp: locked.depositFloorBp,
          depositRial: locked.depositRial,
          guaranteeFeeRial: locked.guaranteeFeeRial,
          remainderRial: locked.remainderRial,
          // Carried, not re-derived, and NOT re-posted: the wallet was debited
          // once when the original booking was paid, and moving that booking
          // in time moves no money. Re-running the debit here would charge the
          // client's credit a second time for one appointment.
          walletAppliedRial: locked.walletAppliedRial,
          remainderStatus: locked.remainderStatus,
          commissionRateBp: locked.commissionRateBp,
          commissionApplies: locked.commissionApplies,
          cancelFarHours: locked.cancelFarHours,
          cancelNearHours: locked.cancelNearHours,
          cancelMidPenaltyBp: locked.cancelMidPenaltyBp,
          disputeWindowHours: locked.disputeWindowHours,
          providerCompensationRateBp: locked.providerCompensationRateBp,
        },
        em,
      );
      this.stateMachine.transition(created, ReservationStatus.CONFIRMED);
      const savedNew = await this.reservationRepository.save(created, em);

      await this.lineItemRepository.insertMany(
        oldLineItems.map((item) => ({
          reservationId: savedNew.id,
          serviceId: item.serviceId,
          serviceNameSnapshot: item.serviceNameSnapshot,
          durationMinSnapshot: item.durationMinSnapshot,
          priceRialSnapshot: item.priceRialSnapshot,
        })),
        em,
      );

      if (payment) {
        // Payment.reservationId is unique — re-pointing it to the new row
        // preserves the one-payment-per-reservation invariant while keeping
        // the payment history; money already moved, so no second checkout.
        await this.paymentRepository.relinkToReservation(
          payment.id,
          savedNew.id,
          em,
        );
      }

      this.stateMachine.transition(locked, ReservationStatus.CANCELLED_CLIENT, {
        cancelledBy: CancelledBy.CLIENT,
      });
      await this.reservationRepository.save(locked, em);

      return savedNew;
    });

    await this.remindersProducer.cancelBoth(oldReservation.id);
    await this.outcomeDefaultProducer.cancel(oldReservation.id);
    await this.remindersProducer.scheduleBoth(
      newReservation.id,
      newReservation.startTime,
    );
    await this.outcomeDefaultProducer.schedule(
      newReservation.id,
      newReservation.endTime,
    );

    const withDetails = await this.reservationRepository.findByIdWithDetails(
      newReservation.id,
    );
    if (!withDetails) {
      throw new DomainException('NOT_FOUND');
    }
    return ReservationDetailResponse.fromEntity(withDetails);
  }

  /**
   * PATCH /reservations/:id/outcome — the provider's recorded visit result,
   * only within the response window after the appointment ends
   * (docs/vaghty.md §6: a client no-show still pays the provider in full).
   */
  async recordOutcome(
    id: string,
    outcome: ReservationOutcome,
  ): Promise<ReservationDetailResponse> {
    const targetStatus =
      outcome === 'completed'
        ? ReservationStatus.COMPLETED
        : ReservationStatus.NO_SHOW_CLIENT;

    const updated = await this.dataSource.transaction(async (em) => {
      const reservation = await this.reservationRepository.lockById(id, em);
      if (!reservation) {
        throw new DomainException('NOT_FOUND');
      }
      if (reservation.status !== ReservationStatus.CONFIRMED) {
        throw new DomainException('INVALID_STATE_TRANSITION');
      }
      const now = Date.now();
      if (now <= reservation.endTime.getTime()) {
        throw new DomainException('OUTCOME_TOO_EARLY');
      }
      const windowHours = this.config.getOrThrow<number>('outcome.windowHours');
      if (now >= reservation.endTime.getTime() + windowHours * 3_600_000) {
        throw new DomainException('OUTCOME_WINDOW_CLOSED');
      }
      this.stateMachine.transition(reservation, targetStatus);
      return this.reservationRepository.save(reservation, em);
    });

    await this.outcomeDefaultProducer.cancel(updated.id);
    await this.scheduleEscrowRelease(updated);

    if (targetStatus === ReservationStatus.NO_SHOW_CLIENT) {
      await this.notifier.notifyNoShow(updated.clientId, updated.startTime);
    }

    const withDetails = await this.reservationRepository.findByIdWithDetails(
      updated.id,
    );
    if (!withDetails) {
      throw new DomainException('NOT_FOUND');
    }
    return ReservationDetailResponse.fromEntity(withDetails);
  }

  /**
   * POST /reservations/:id/dispute — flags a `no_show_client` mark for
   * manual admin review (docs/vaghty.md §6). No automation; while open, the
   * payout aggregation query (Phase 2) already excludes this reservation.
   */
  async fileDispute(
    clientId: string,
    id: string,
    reason: string,
  ): Promise<DisputeResponse> {
    const reservation = await this.reservationRepository.findById(id);
    if (!reservation) {
      throw new DomainException('NOT_FOUND');
    }
    if (reservation.status !== ReservationStatus.NO_SHOW_CLIENT) {
      throw new DomainException('DISPUTE_NOT_ALLOWED');
    }
    const existing = await this.disputeRepository.findByReservationId(id);
    if (existing) {
      throw new DomainException('DISPUTE_ALREADY_EXISTS');
    }
    const dispute = await this.disputeRepository.insert({
      reservationId: id,
      raisedByClientId: clientId,
      reason,
    });
    return DisputeResponse.fromEntity(dispute);
  }

  /**
   * POST /reservations/:id/report-provider-no-show — client self-report.
   * Lower-risk than the reverse case (spec §6): the client only gains a
   * free rebooking, never a payout, so no dispute/automation is needed here.
   */
  async reportProviderNoShow(id: string): Promise<void> {
    await this.dataSource.transaction(async (em) => {
      const reservation = await this.reservationRepository.lockById(id, em);
      if (!reservation) {
        throw new DomainException('NOT_FOUND');
      }
      if (reservation.status !== ReservationStatus.CONFIRMED) {
        throw new DomainException('INVALID_STATE_TRANSITION');
      }
      if (Date.now() <= reservation.endTime.getTime()) {
        throw new DomainException('OUTCOME_TOO_EARLY');
      }
      this.stateMachine.transition(
        reservation,
        ReservationStatus.NO_SHOW_PROVIDER,
      );
      const saved = await this.reservationRepository.save(reservation, em);

      // Settled immediately, not after the dispute window: the client is
      // owed a refund, and making them wait out a window that exists to
      // protect them would be exactly backwards.
      await this.settlement.settle(saved, 'no_show_provider', new Date(), em);
      return saved;
    });

    await this.outcomeDefaultProducer.cancel(id);
    await this.remindersProducer.cancelBoth(id);
    await this.escrowReleaseProducer.cancel(id);
  }

  /** Shared by cancel (client branch) and reschedule — both key off the OLD start time. */
  /**
   * Arm the delayed escrow release, using the dispute window frozen onto the
   * reservation rather than the current setting — the client was told how
   * long they had at booking time, and that promise outlives a settings edit.
   */
  private async scheduleEscrowRelease(reservation: Reservation): Promise<void> {
    const releaseAt =
      reservation.endTime.getTime() +
      reservation.disputeWindowHours * 3_600_000;
    await this.escrowReleaseProducer.schedule(
      reservation.id,
      releaseAt - Date.now(),
    );
  }

  private assertOutsideCancelWindow(startTime: Date): void {
    const windowMinutes = this.config.getOrThrow<number>(
      'cancel.windowMinutes',
    );
    const cutoffMs = startTime.getTime() - windowMinutes * 60_000;
    if (Date.now() >= cutoffMs) {
      throw new DomainException('CANCEL_WINDOW_CLOSED');
    }
  }
}
