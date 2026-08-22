import { ReservationsService } from './reservations.service';
import { ReservationStateMachine } from './reservation-state.machine';
import { Reservation } from './entities/reservation.entity';
import {
  AuthSubjectType,
  CancelledBy,
  Language,
  ReservationStatus,
} from '../../common/enums';
import { DomainException } from '../../common/exceptions/domain.exception';

const CONFIG_VALUES: Record<string, number | boolean> = {
  'hold.ttlSeconds': 600,
  'cancel.windowMinutes': 180,
  'outcome.windowHours': 48,
  'fee.defaultBookingFeeRial': 500_000,
  // The paid-booking suites below all assume a working gateway; the
  // payments-disabled behaviour has its own dedicated describe block.
  'payments.enabled': true,
};

function makeConfig(overrides: Record<string, number | boolean> = {}) {
  const values = { ...CONFIG_VALUES, ...overrides };
  return { getOrThrow: jest.fn((key: string) => values[key]) } as never;
}

function makeReservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 'res-1',
    providerId: 'provider-1',
    clientId: 'client-1',
    startTime: new Date('2026-08-10T09:00:00Z'),
    endTime: new Date('2026-08-10T09:30:00Z'),
    totalPriceRial: 300_000,
    totalDurationMin: 30,
    status: ReservationStatus.HELD,
    holdExpiresAt: null,
    cancelledBy: null,
    cancelledAt: null,
    outcomeRecordedAt: null,
    lineItems: [],
    client: {
      id: 'client-1',
      phone: '+989120000001',
      name: null,
      preferredLang: Language.FA,
    } as never,
    provider: {
      id: 'provider-1',
      phone: '+989350000001',
      displayName: 'Sara',
      preferredLang: Language.FA,
    } as never,
    ...overrides,
  } as Reservation;
}

/**
 * Every dependency is a hand-rolled jest.fn() double, matching this
 * codebase's established unit-test style (no @nestjs/testing module
 * bootstrapping for pure service classes). The ONE real collaborator is
 * ReservationStateMachine — it is pure, deterministic, and already
 * exhaustively unit-tested on its own (reservation-state.machine.spec.ts),
 * so mocking it here would only add brittle duplication without covering
 * anything a fake wouldn't already assume away.
 */
function makeDeps() {
  const dataSource = {
    transaction: jest.fn(async (cb: (em: unknown) => unknown) => cb({})),
  };
  const reservationRepository = {
    findById: jest.fn(),
    findByIdWithDetails: jest.fn(),
    lockById: jest.fn(),
    insertHold: jest.fn(),
    save: jest.fn((r: Reservation) => Promise.resolve(r)),
  };
  const lineItemRepository = {
    insertMany: jest.fn(),
    listByReservation: jest.fn().mockResolvedValue([]),
  };
  const disputeRepository = {
    findByReservationId: jest.fn().mockResolvedValue(null),
    insert: jest
      .fn()
      .mockResolvedValue({ id: 'dispute-1', reservationId: 'res-1' }),
  };
  const paymentRepository = {
    markSucceeded: jest.fn(),
    findByReservationId: jest.fn().mockResolvedValue(null),
    relinkToReservation: jest.fn(),
  };
  const slotLock = {
    acquire: jest.fn().mockResolvedValue(true),
    release: jest.fn(),
  };
  const providerRepository = {
    findApprovedByUsername: jest.fn(),
  };
  // B9's walk-in resolves (or creates) the client behind the phone number
  // the provider typed. findByPhone returning null is the new-client path.
  const clientRepository = {
    findByPhone: jest.fn().mockResolvedValue(null),
    createUnverified: jest
      .fn()
      .mockResolvedValue({ id: 'client-walkin', phone: '+989120000099' }),
  };
  const serviceRepository = {
    findActiveOwnedByIds: jest.fn(),
  };
  const availabilityService = {
    validateSlot: jest.fn().mockResolvedValue(undefined),
  };
  const paymentsService = {
    createSession: jest
      .fn()
      .mockResolvedValue({ redirectUrl: 'https://gateway/pay' }),
  };
  // Money-layer collaborators added by the deposit pivot. Defaults describe
  // the ordinary case: platform-default rates, a commissionable first
  // booking, and a ledger that accepts what it is given.
  const platformSettings = {
    getSnapshot: jest.fn().mockResolvedValue({
      guarantee_fee_rate_bp: 300,
      guarantee_fee_cap_rial: 1_000_000,
      commission_rate_bp: 1_000,
      min_deposit_floor_bp: 3_000,
      cancel_far_hours: 48,
      cancel_near_hours: 24,
      cancel_mid_penalty_bp: 5_000,
      dispute_window_hours: 24,
      instant_settlement_fee_bp: 150,
      provider_compensation_rate_bp: 1_000,
      no_show_window_days: 90,
      no_show_strikes_to_max_floor: 2,
    }),
  };
  const credibility = {
    getMinDepositBp: jest.fn().mockResolvedValue(0),
    recalculate: jest.fn().mockResolvedValue(undefined),
  };
  const attribution = {
    decide: jest.fn().mockResolvedValue({
      source: 'direct',
      deeplinkId: null,
      commissionApplies: true,
      commissionRial: 0,
      reason: 'first_booking_via_vaghty',
    }),
    record: jest.fn().mockResolvedValue(undefined),
  };
  const ledger = {
    post: jest
      .fn()
      .mockResolvedValue({ created: true, transaction: { id: 'txn-1' } }),
    getBalance: jest.fn().mockResolvedValue(0),
  };
  // Empty by default: a client with no credit is the ordinary case, and every
  // existing test in this file predates wallet payment and must keep taking
  // the gateway path.
  const wallet = { getClientBalance: jest.fn().mockResolvedValue(0) };
  const settlement = { settle: jest.fn().mockResolvedValue(true) };
  const escrowReleaseProducer = { schedule: jest.fn(), cancel: jest.fn() };
  const settlementRequests = {
    findByPaymentId: jest.fn().mockResolvedValue(null),
    markPaid: jest.fn().mockResolvedValue(true),
    findPending: jest.fn().mockResolvedValue(null),
    cancel: jest.fn(),
  };
  const notifier = {
    notifyConfirmed: jest.fn(),
    notifyCancellation: jest.fn(),
    notifyNoShow: jest.fn(),
    notifyPaymentIssue: jest.fn(),
  };
  const holdExpiryProducer = { schedule: jest.fn(), cancel: jest.fn() };
  const remindersProducer = { scheduleBoth: jest.fn(), cancelBoth: jest.fn() };
  const outcomeDefaultProducer = { schedule: jest.fn(), cancel: jest.fn() };

  return {
    platformSettings,
    attribution,
    credibility,
    ledger,
    wallet,
    settlement,
    escrowReleaseProducer,
    settlementRequests,
    dataSource,
    reservationRepository,
    lineItemRepository,
    disputeRepository,
    paymentRepository,
    slotLock,
    providerRepository,
    serviceRepository,
    clientRepository,
    availabilityService,
    paymentsService,
    notifier,
    holdExpiryProducer,
    remindersProducer,
    outcomeDefaultProducer,
  };
}

function makeService(
  deps: ReturnType<typeof makeDeps>,
  configOverrides: Record<string, number | boolean> = {},
): ReservationsService {
  return new ReservationsService(
    deps.dataSource as never,
    deps.reservationRepository as never,
    deps.lineItemRepository as never,
    deps.disputeRepository as never,
    deps.paymentRepository as never,
    new ReservationStateMachine(),
    deps.slotLock as never,
    deps.providerRepository as never,
    deps.serviceRepository as never,
    deps.clientRepository as never,
    deps.availabilityService as never,
    deps.paymentsService as never,
    deps.notifier as never,
    deps.holdExpiryProducer as never,
    deps.remindersProducer as never,
    deps.outcomeDefaultProducer as never,
    makeConfig(configOverrides),
    deps.platformSettings as never,
    deps.attribution as never,
    deps.ledger as never,
    deps.wallet as never,
    deps.settlement as never,
    deps.escrowReleaseProducer as never,
    deps.settlementRequests as never,
    deps.credibility as never,
  );
}

describe('ReservationsService', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  describe('walk-in (B9)', () => {
    function walkInDeps() {
      const deps = makeDeps();
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 1_800_000,
          name: 'اصلاح مو',
          depositFloorBp: 3_000,
        },
      ]);
      deps.reservationRepository.insertHold.mockImplementation(
        (data: Record<string, unknown>) =>
          Promise.resolve({
            id: 'walkin-1',
            status: ReservationStatus.HELD,
            endTime: new Date('2026-08-22T09:30:00.000Z'),
            ...data,
          }),
      );
      return deps;
    }

    const dto = {
      serviceIds: ['s1'],
      startTime: '2026-08-22T09:00:00.000Z',
      phone: '09120000099',
      clientName: 'مهمان',
    };

    it('takes no deposit, charges no guarantee fee, and owes no commission', async () => {
      // The three facts that make a walk-in a zero-revenue booking, and the
      // ones a future change is most likely to get wrong. Under the deposit
      // model, commission is owed on bookings VAGHTY SOURCED — a person
      // standing in the shop was sourced by the shop.
      const deps = walkInDeps();
      await makeService(deps).createWalkIn('provider-1', dto);

      const [written] = deps.reservationRepository.insertHold.mock.calls[0];
      expect(written.depositRial).toBe(0);
      expect(written.guaranteeFeeRial).toBe(0);
      expect(written.commissionApplies).toBe(false);
      expect(written.remainderRial).toBe(1_800_000);
    });

    it('confirms immediately instead of creating a hold that would expire', async () => {
      const deps = walkInDeps();
      const result = await makeService(deps).createWalkIn('provider-1', dto);

      expect(result.status).toBe(ReservationStatus.CONFIRMED);
      const [written] = deps.reservationRepository.insertHold.mock.calls[0];
      expect(written.holdExpiresAt).toBeNull();
      // A hold-expiry job would cancel an appointment that is happening.
      expect(deps.holdExpiryProducer.schedule).not.toHaveBeenCalled();
    });

    it('does not text anybody about an appointment already under way', async () => {
      // The number was typed by a provider and has never been verified by us.
      const deps = walkInDeps();
      await makeService(deps).createWalkIn('provider-1', dto);

      expect(deps.notifier.notifyConfirmed).not.toHaveBeenCalled();
      expect(deps.remindersProducer.scheduleBoth).not.toHaveBeenCalled();
    });

    it('still schedules the outcome default, or the visit never completes', async () => {
      // The one confirmed-booking side effect that DOES apply. Without it a
      // walk-in sits at `confirmed` forever — invisible to completion rate,
      // to revenue, and to settlement.
      const deps = walkInDeps();
      await makeService(deps).createWalkIn('provider-1', dto);
      expect(deps.outcomeDefaultProducer.schedule).toHaveBeenCalledWith(
        'walkin-1',
        expect.any(Date),
      );
    });

    it('canonicalises the phone so the client is one row, not two', async () => {
      // A provider types `0912…`; the client later logs in as `+98912…`. If
      // these did not resolve to the same row, the visit would disappear from
      // their history the moment they made an account.
      const deps = walkInDeps();
      await makeService(deps).createWalkIn('provider-1', dto);
      expect(deps.clientRepository.findByPhone).toHaveBeenCalledWith(
        '+989120000099',
      );
    });

    it('creates an UNVERIFIED client — we never checked that number', async () => {
      const deps = walkInDeps();
      await makeService(deps).createWalkIn('provider-1', dto);
      expect(deps.clientRepository.createUnverified).toHaveBeenCalledWith(
        '+989120000099',
        'مهمان',
        expect.anything(),
        expect.anything(),
      );
    });

    it('reuses an existing client instead of creating a second one', async () => {
      const deps = walkInDeps();
      deps.clientRepository.findByPhone.mockResolvedValue({
        id: 'existing-client',
        phone: '+989120000099',
      });
      await makeService(deps).createWalkIn('provider-1', dto);

      expect(deps.clientRepository.createUnverified).not.toHaveBeenCalled();
      const [written] = deps.reservationRepository.insertHold.mock.calls[0];
      expect(written.clientId).toBe('existing-client');
    });

    it('refuses a service the provider does not own', async () => {
      const deps = walkInDeps();
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([]);
      await expect(
        makeService(deps).createWalkIn('provider-1', dto),
      ).rejects.toMatchObject({ code: 'SERVICE_NOT_AVAILABLE' });
    });

    it('works with payments switched off — no gateway is involved', async () => {
      // A provider must be able to record their day while PAYMENTS_ENABLED is
      // false. This booking never reaches a gateway, so the switch that
      // governs gateway capture has nothing to say about it.
      const deps = walkInDeps();
      const result = await makeService(deps, {
        'payments.enabled': false,
      }).createWalkIn('provider-1', dto);
      expect(result.status).toBe(ReservationStatus.CONFIRMED);
    });
  });

  describe('payments disabled — free bookings only', () => {
    function paidDeps() {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue({
        id: 'provider-1',
      });
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 100_000,
          name: 'Cut',
          depositFloorBp: 3_000,
        },
      ]);
      return deps;
    }

    function freeDeps() {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue({
        id: 'provider-1',
      });
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 0,
          name: 'Consultation',
          depositFloorBp: 3_000,
        },
      ]);
      deps.reservationRepository.insertHold.mockImplementation(
        (data: Partial<Reservation>) =>
          Promise.resolve(
            makeReservation({ ...data, status: ReservationStatus.HELD }),
          ),
      );
      deps.reservationRepository.lockById.mockImplementation(() =>
        Promise.resolve(
          makeReservation({
            totalPriceRial: 0,
            status: ReservationStatus.HELD,
          }),
        ),
      );
      deps.reservationRepository.save.mockImplementation((r: Reservation) =>
        Promise.resolve(r),
      );
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(
        makeReservation({
          totalPriceRial: 0,
          status: ReservationStatus.CONFIRMED,
        }),
      );
      return deps;
    }

    const freeBooking = {
      providerUsername: 'sara',
      serviceIds: ['s1'],
      startTime: '2026-08-10T09:00:00Z',
    };

    it('refuses a paid booking outright rather than creating an unpayable hold', async () => {
      const deps = paidDeps();
      const service = makeService(deps, { 'payments.enabled': false });

      await expect(
        service.createHold('client-1', freeBooking),
      ).rejects.toMatchObject({
        code: 'PAYMENTS_DISABLED',
      });
      // The whole point: no row, and no slot taken out of circulation.
      expect(deps.reservationRepository.insertHold).not.toHaveBeenCalled();
      expect(deps.slotLock.acquire).not.toHaveBeenCalled();
    });

    it('leaks no slot lock when it refuses — checked before any lock is taken', async () => {
      // Regression: the guard originally sat after slotLock.acquire, so every
      // refused paid booking held a Redis lock for the full TTL and took the
      // slot out of circulation — the exact harm the guard exists to avoid.
      const deps = paidDeps();
      const service = makeService(deps, { 'payments.enabled': false });

      await expect(
        service.createHold('client-1', freeBooking),
      ).rejects.toMatchObject({
        code: 'PAYMENTS_DISABLED',
      });
      expect(deps.slotLock.acquire).not.toHaveBeenCalled();
      expect(deps.slotLock.release).not.toHaveBeenCalled();
      expect(deps.availabilityService.validateSlot).not.toHaveBeenCalled();
    });

    it('still allows a free booking while payments are off', async () => {
      const deps = freeDeps();
      const service = makeService(deps, { 'payments.enabled': false });

      const result = await service.createHold('client-1', freeBooking);

      expect(result.status).toBe(ReservationStatus.CONFIRMED);
    });

    it('charges no platform fee on a free booking', async () => {
      const deps = freeDeps();
      const service = makeService(deps, { 'payments.enabled': false });

      await service.createHold('client-1', freeBooking);

      const inserted = deps.reservationRepository.insertHold.mock.calls[0][0];
      expect(inserted.totalPriceRial).toBe(0);
      expect(inserted.bookingFeeRial).toBe(0);
    });

    it('confirms a free booking immediately instead of parking it in a hold', async () => {
      const deps = freeDeps();
      const service = makeService(deps, { 'payments.enabled': false });

      await service.createHold('client-1', freeBooking);

      // No payment will ever arrive to resolve a hold, so scheduling an
      // expiry job would just cancel the booking ten minutes later.
      expect(deps.holdExpiryProducer.schedule).not.toHaveBeenCalled();
      const saved = deps.reservationRepository.save.mock.calls[0][0];
      expect(saved.status).toBe(ReservationStatus.CONFIRMED);
      expect(saved.holdExpiresAt).toBeNull();
    });

    it('runs the same post-confirm side effects as a paid booking', async () => {
      const deps = freeDeps();
      const service = makeService(deps, { 'payments.enabled': false });

      await service.createHold('client-1', freeBooking);

      // A free booking that skipped its reminders or its outcome-default job
      // would look fine until the appointment was never followed up.
      expect(deps.notifier.notifyConfirmed).toHaveBeenCalled();
      expect(deps.remindersProducer.scheduleBoth).toHaveBeenCalled();
      expect(deps.outcomeDefaultProducer.schedule).toHaveBeenCalled();
      expect(deps.slotLock.release).toHaveBeenCalled();
    });

    it('charges the 3% guarantee fee on a paid booking once payments are enabled', async () => {
      // The flat bookingFeeRial is retired: the client-side charge is now a
      // share of the service price, capped (docs/سند-مدل-درآمدی-Vaghty.md §1).
      const deps = paidDeps();
      deps.reservationRepository.insertHold.mockImplementation(
        (data: Partial<Reservation>) => Promise.resolve(makeReservation(data)),
      );
      const service = makeService(deps, { 'payments.enabled': true });

      await service.createHold('client-1', freeBooking);

      const inserted = deps.reservationRepository.insertHold.mock.calls[0][0];
      // 3% of the 100,000 Rial service.
      expect(inserted.guaranteeFeeRial).toBe(3_000);
      // Deposit defaults to the floor: 30% of 100,000.
      expect(inserted.depositRial).toBe(30_000);
      expect(inserted.remainderRial).toBe(70_000);
      // The retired flat fee is no longer written.
      expect(inserted.bookingFeeRial).toBe(0);
    });

    it('rejects confirm() on a free reservation with an accurate reason', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({
          totalPriceRial: 0,
          status: ReservationStatus.CONFIRMED,
        }),
      );
      const service = makeService(deps, { 'payments.enabled': false });

      // Not HOLD_EXPIRED — that would send the client off to re-book a slot
      // they already hold.
      await expect(service.confirm('res-1')).rejects.toMatchObject({
        code: 'PAYMENT_NOT_REQUIRED',
      });
    });

  describe('paying from wallet credit', () => {
    /** 100,000 Rial service → 30,000 deposit + 3,000 guarantee = 33,000 payable. */
    const PAYABLE = 33_000;

    function walletDeps(balanceRial: number) {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue({
        id: 'provider-1',
      });
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 100_000,
          name: 'Cut',
          depositFloorBp: 3_000,
        },
      ]);
      deps.wallet.getClientBalance.mockResolvedValue(balanceRial);
      deps.reservationRepository.insertHold.mockImplementation(
        (data: Partial<Reservation>) =>
          Promise.resolve(
            makeReservation({ ...data, status: ReservationStatus.HELD }),
          ),
      );
      deps.reservationRepository.lockById.mockImplementation(() =>
        Promise.resolve(
          makeReservation({
            id: 'res-1',
            clientId: 'client-1',
            totalPriceRial: 100_000,
            depositRial: 30_000,
            guaranteeFeeRial: 3_000,
            status: ReservationStatus.HELD,
          }),
        ),
      );
      deps.reservationRepository.save.mockImplementation((r: Reservation) =>
        Promise.resolve(r),
      );
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(
        makeReservation({
          totalPriceRial: 100_000,
          status: ReservationStatus.CONFIRMED,
        }),
      );
      return deps;
    }

    const booking = {
      providerUsername: 'sara',
      serviceIds: ['s1'],
      startTime: '2026-08-10T09:00:00Z',
      useWalletCredit: true,
    };

    it('confirms immediately when credit covers the whole payable amount', async () => {
      const deps = walletDeps(PAYABLE);
      const service = makeService(deps, { 'payments.enabled': true });

      const res = await service.createHold('client-1', booking);

      expect(res.status).toBe(ReservationStatus.CONFIRMED);
      // No gateway hop, and therefore no hold to expire.
      expect(deps.holdExpiryProducer.schedule).not.toHaveBeenCalled();
      expect(deps.paymentsService.createSession).not.toHaveBeenCalled();
    });

    it('records what was applied on the row', async () => {
      const deps = walletDeps(PAYABLE);
      const service = makeService(deps, { 'payments.enabled': true });

      await service.createHold('client-1', booking);

      const inserted = deps.reservationRepository.insertHold.mock.calls[0][0];
      expect(inserted.walletAppliedRial).toBe(PAYABLE);
    });

    it('posts a balanced entry that DEBITS the wallet and credits escrow + revenue', async () => {
      // The sign convention is the thing most worth pinning: legs are
      // accounting-signed, CLIENT_WALLET is a liability, so a positive
      // (debit) leg is what reduces what we owe the client. Getting this
      // backwards would credit the wallet for spending it.
      const deps = walletDeps(PAYABLE);
      const service = makeService(deps, { 'payments.enabled': true });

      await service.createHold('client-1', booking);

      expect(deps.ledger.post).toHaveBeenCalledTimes(1);
      const entry = deps.ledger.post.mock.calls[0][0] as {
        idempotencyKey: string;
        legs: { kind: string; ownerId: string | null; amountRial: number }[];
      };

      const leg = (kind: string) => entry.legs.find((l) => l.kind === kind)!;
      const wallet = leg('client_wallet');
      const escrow = leg('escrow');
      const revenue = leg('revenue_guarantee_fee');

      expect(wallet.amountRial).toBe(PAYABLE);
      expect(wallet.ownerId).toBe('client-1');
      expect(escrow.amountRial).toBe(-30_000);
      expect(revenue.amountRial).toBe(-3_000);

      // Balanced, which the ledger enforces again but which must be true here.
      expect(
        entry.legs.reduce((sum: number, l) => sum + l.amountRial, 0),
      ).toBe(0);
    });

    it('never posts a gateway-wage leg — no gateway was involved', async () => {
      const deps = walletDeps(PAYABLE);
      const service = makeService(deps, { 'payments.enabled': true });

      await service.createHold('client-1', booking);

      const entry = deps.ledger.post.mock.calls[0][0] as {
        legs: { kind: string }[];
      };
      expect(entry.legs.some((l) => l.kind === 'expense_gateway_wage')).toBe(
        false,
      );
      expect(entry.legs.some((l) => l.kind === 'cash_vandar')).toBe(false);
    });

    it('keys the entry on the reservation, so a retry cannot double-charge', async () => {
      const deps = walletDeps(PAYABLE);
      const service = makeService(deps, { 'payments.enabled': true });

      await service.createHold('client-1', booking);

      expect(
        (deps.ledger.post.mock.calls[0][0] as { idempotencyKey: string })
          .idempotencyKey,
      ).toBe(
        'wallet-capture:res-1',
      );
    });

    it('falls back to the gateway when the balance is short, without erroring', async () => {
      // A client who asked to use credit and has too little wants the
      // booking, not a rejection.
      const deps = walletDeps(PAYABLE - 1);
      const service = makeService(deps, { 'payments.enabled': true });

      const res = await service.createHold('client-1', booking);

      expect(res.status).toBe(ReservationStatus.HELD);
      const inserted = deps.reservationRepository.insertHold.mock.calls[0][0];
      expect(inserted.walletAppliedRial).toBe(0);
      expect(deps.ledger.post).not.toHaveBeenCalled();
      expect(deps.holdExpiryProducer.schedule).toHaveBeenCalled();
    });

    it('does not touch the wallet unless asked', async () => {
      const deps = walletDeps(10_000_000);
      const service = makeService(deps, { 'payments.enabled': true });

      await service.createHold('client-1', {
        providerUsername: 'sara',
        serviceIds: ['s1'],
        startTime: '2026-08-10T09:00:00Z',
      });

      expect(deps.wallet.getClientBalance).not.toHaveBeenCalled();
      const inserted = deps.reservationRepository.insertHold.mock.calls[0][0];
      expect(inserted.walletAppliedRial).toBe(0);
    });

    it('rolls the whole booking back when the debit is refused', async () => {
      // The balance can be spent between the read and the lock. The ledger's
      // conditional UPDATE is what catches it, and the reservation must not
      // survive as confirmed-but-unpaid.
      const deps = walletDeps(PAYABLE);
      deps.ledger.post.mockRejectedValueOnce(
        new DomainException('INSUFFICIENT_WALLET_BALANCE'),
      );
      const service = makeService(deps, { 'payments.enabled': true });

      await expect(service.createHold('client-1', booking)).rejects.toThrow();
      expect(deps.reservationRepository.save).not.toHaveBeenCalled();
    });
  });

    it('rejects confirm() on a paid reservation while payments are off', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({
          totalPriceRial: 300_000,
          status: ReservationStatus.HELD,
        }),
      );
      const service = makeService(deps, { 'payments.enabled': false });

      await expect(service.confirm('res-1')).rejects.toMatchObject({
        code: 'PAYMENTS_DISABLED',
      });
      expect(deps.paymentsService.createSession).not.toHaveBeenCalled();
    });
  });

  describe('createHold — the 3-layer double-booking defense', () => {
    it('unknown/unapproved provider throws PROVIDER_NOT_FOUND before any other work', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(
        service.createHold('client-1', {
          providerUsername: 'nobody',
          serviceIds: ['s1'],
          startTime: '2026-08-10T09:00:00Z',
        }),
      ).rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND' });
      expect(
        deps.serviceRepository.findActiveOwnedByIds,
      ).not.toHaveBeenCalled();
    });

    it('a missing/inactive/foreign service id throws SERVICE_NOT_AVAILABLE', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue({
        id: 'provider-1',
      });
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 100_000,
          name: 'Cut',
          depositFloorBp: 3_000,
        },
      ]); // only 1 of 2 requested ids resolved
      const service = makeService(deps);

      await expect(
        service.createHold('client-1', {
          providerUsername: 'sara',
          serviceIds: ['s1', 's2'],
          startTime: '2026-08-10T09:00:00Z',
        }),
      ).rejects.toMatchObject({ code: 'SERVICE_NOT_AVAILABLE' });
    });

    it('an unavailable slot (AvailabilityService throws) propagates and never reaches the Redis lock', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue({
        id: 'provider-1',
      });
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 100_000,
          name: 'Cut',
          depositFloorBp: 3_000,
        },
      ]);
      deps.availabilityService.validateSlot.mockRejectedValue(
        new DomainException('SLOT_UNAVAILABLE'),
      );
      const service = makeService(deps);

      await expect(
        service.createHold('client-1', {
          providerUsername: 'sara',
          serviceIds: ['s1'],
          startTime: '2026-08-10T09:00:00Z',
        }),
      ).rejects.toMatchObject({ code: 'SLOT_UNAVAILABLE' });
      expect(deps.slotLock.acquire).not.toHaveBeenCalled();
    });

    it('a lost Redis lock race throws SLOT_UNAVAILABLE and never inserts a row', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue({
        id: 'provider-1',
      });
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 100_000,
          name: 'Cut',
          depositFloorBp: 3_000,
        },
      ]);
      deps.slotLock.acquire.mockResolvedValue(false);
      const service = makeService(deps);

      await expect(
        service.createHold('client-1', {
          providerUsername: 'sara',
          serviceIds: ['s1'],
          startTime: '2026-08-10T09:00:00Z',
        }),
      ).rejects.toMatchObject({ code: 'SLOT_UNAVAILABLE' });
      expect(deps.reservationRepository.insertHold).not.toHaveBeenCalled();
    });

    it('happy path: sums totals, inserts the hold + line items, schedules hold-expiry', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue({
        id: 'provider-1',
      });
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 100_000,
          name: 'Cut',
          depositFloorBp: 3_000,
        },
        {
          id: 's2',
          durationMin: 20,
          priceRial: 50_000,
          name: 'Wash',
          depositFloorBp: 3_000,
        },
      ]);
      deps.reservationRepository.insertHold.mockImplementation(
        (data: Partial<Reservation>) => Promise.resolve(makeReservation(data)),
      );
      const service = makeService(deps, { 'hold.ttlSeconds': 600 });

      const result = await service.createHold('client-1', {
        providerUsername: 'sara',
        serviceIds: ['s1', 's2'],
        startTime: '2026-08-10T09:00:00Z',
      });

      const insertedArg =
        deps.reservationRepository.insertHold.mock.calls[0][0];
      expect(insertedArg.totalPriceRial).toBe(150_000);
      expect(insertedArg.totalDurationMin).toBe(50);
      expect(deps.lineItemRepository.insertMany).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            serviceId: 's1',
            priceRialSnapshot: 100_000,
          }),
          expect.objectContaining({
            serviceId: 's2',
            priceRialSnapshot: 50_000,
          }),
        ]),
        expect.anything(),
      );
      expect(deps.holdExpiryProducer.schedule).toHaveBeenCalledWith(
        expect.any(String),
        600_000,
      );
      expect(result.status).toBe('held');
    });

    it('a 23P01 exclusion-constraint violation on insert releases the lock and rethrows the ORIGINAL error unchanged', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue({
        id: 'provider-1',
      });
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 100_000,
          name: 'Cut',
          depositFloorBp: 3_000,
        },
      ]);
      const constraintError = Object.assign(new Error('exclusion violation'), {
        code: '23P01',
      });
      deps.dataSource.transaction.mockRejectedValueOnce(constraintError);
      const service = makeService(deps);

      await expect(
        service.createHold('client-1', {
          providerUsername: 'sara',
          serviceIds: ['s1'],
          startTime: '2026-08-10T09:00:00Z',
        }),
      ).rejects.toBe(constraintError);
      expect(deps.slotLock.release).toHaveBeenCalled();
      expect(deps.holdExpiryProducer.schedule).not.toHaveBeenCalled();
    });

    it('any other transaction failure ALSO releases the lock before rethrowing', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue({
        id: 'provider-1',
      });
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        {
          id: 's1',
          durationMin: 30,
          priceRial: 100_000,
          name: 'Cut',
          depositFloorBp: 3_000,
        },
      ]);
      const genericError = new Error('db is on fire');
      deps.dataSource.transaction.mockRejectedValueOnce(genericError);
      const service = makeService(deps);

      await expect(
        service.createHold('client-1', {
          providerUsername: 'sara',
          serviceIds: ['s1'],
          startTime: '2026-08-10T09:00:00Z',
        }),
      ).rejects.toBe(genericError);
      expect(deps.slotLock.release).toHaveBeenCalled();
    });
  });

  describe('getById', () => {
    it('missing reservation -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(service.getById('res-x')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('found -> maps through the detail response', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(
        makeReservation(),
      );
      const service = makeService(deps);
      const result = await service.getById('res-1');
      expect(result.id).toBe('res-1');
    });
  });

  describe('confirm', () => {
    it('missing reservation -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(service.confirm('res-x')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('status is not HELD -> HOLD_EXPIRED', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      const service = makeService(deps);
      await expect(service.confirm('res-1')).rejects.toMatchObject({
        code: 'HOLD_EXPIRED',
      });
    });

    it('holdExpiresAt is null -> HOLD_EXPIRED', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({
          status: ReservationStatus.HELD,
          holdExpiresAt: null,
        }),
      );
      const service = makeService(deps);
      await expect(service.confirm('res-1')).rejects.toMatchObject({
        code: 'HOLD_EXPIRED',
      });
    });

    it('holdExpiresAt already in the past -> HOLD_EXPIRED', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-10T08:00:00Z'));
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({
          status: ReservationStatus.HELD,
          holdExpiresAt: new Date('2026-08-10T07:59:59Z'),
        }),
      );
      const service = makeService(deps);
      await expect(service.confirm('res-1')).rejects.toMatchObject({
        code: 'HOLD_EXPIRED',
      });
    });

    it('a live hold creates a payment session and returns its redirect URL', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-10T08:00:00Z'));
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({
          status: ReservationStatus.HELD,
          holdExpiresAt: new Date('2026-08-10T08:10:00Z'),
        }),
      );
      const service = makeService(deps);
      const result = await service.confirm('res-1');
      expect(result.redirectUrl).toBe('https://gateway/pay');
      expect(deps.paymentsService.createSession).toHaveBeenCalled();
    });
  });

  describe('confirmPayment — the idempotent confirm routine', () => {
    it('a vanished reservation throws NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(
        service.confirmPayment({
          reservationId: 'res-1',
          paymentId: 'pay-1',
          refId: 'ref-1',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('already-resolved (e.g. already CONFIRMED) is an idempotent no-op — no post-commit side effects fire twice', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      const service = makeService(deps);

      const result = await service.confirmPayment({
        reservationId: 'res-1',
        paymentId: 'pay-1',
        refId: 'ref-1',
      });

      expect(result.status).toBe(ReservationStatus.CONFIRMED);
      expect(deps.paymentRepository.markSucceeded).not.toHaveBeenCalled();
      expect(deps.holdExpiryProducer.cancel).not.toHaveBeenCalled();
      expect(deps.notifier.notifyConfirmed).not.toHaveBeenCalled();
    });

    it('a terminal status (e.g. cancelled_provider) is also treated as already-resolved, never re-confirmed', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CANCELLED_PROVIDER }),
      );
      const service = makeService(deps);
      const result = await service.confirmPayment({
        reservationId: 'res-1',
        paymentId: 'pay-1',
        refId: 'ref-1',
      });
      expect(result.status).toBe(ReservationStatus.CANCELLED_PROVIDER);
      expect(deps.paymentRepository.markSucceeded).not.toHaveBeenCalled();
    });

    it('happy path from HELD: marks paid, transitions to confirmed, and runs every post-commit side effect', async () => {
      const deps = makeDeps();
      const held = makeReservation({ status: ReservationStatus.HELD });
      deps.reservationRepository.lockById.mockResolvedValue(held);
      const withDetails = makeReservation({
        status: ReservationStatus.CONFIRMED,
      });
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(
        withDetails,
      );
      const service = makeService(deps);

      const result = await service.confirmPayment({
        reservationId: 'res-1',
        paymentId: 'pay-1',
        refId: 'ref-1',
      });

      expect(deps.paymentRepository.markSucceeded).toHaveBeenCalledWith(
        'pay-1',
        'ref-1',
        expect.anything(),
      );
      expect(deps.holdExpiryProducer.cancel).toHaveBeenCalledWith('res-1');
      expect(deps.slotLock.release).toHaveBeenCalledWith(
        'provider-1',
        held.startTime,
        'res-1',
      );
      expect(deps.notifier.notifyConfirmed).toHaveBeenCalledWith(withDetails);
      expect(deps.remindersProducer.scheduleBoth).toHaveBeenCalledWith(
        withDetails.id,
        withDetails.startTime,
      );
      expect(deps.outcomeDefaultProducer.schedule).toHaveBeenCalledWith(
        withDetails.id,
        withDetails.endTime,
      );
      expect(result).toBe(withDetails);
    });

    it('paid-after-expiry, slot still free: cancelled_client -> confirmed succeeds through the same happy path', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CANCELLED_CLIENT }),
      );
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      const service = makeService(deps);

      const result = await service.confirmPayment({
        reservationId: 'res-1',
        paymentId: 'pay-1',
        refId: 'ref-1',
      });
      expect(result.status).toBe(ReservationStatus.CONFIRMED);
      expect(deps.notifier.notifyConfirmed).toHaveBeenCalled();
    });

    it('paid-after-expiry, slot LOST (23P01 on re-confirm): re-applies the payment, opens a dispute, apologizes — no confirmed side effects', async () => {
      const deps = makeDeps();
      const constraintError = Object.assign(new Error('exclusion violation'), {
        code: '23P01',
      });
      deps.dataSource.transaction.mockRejectedValueOnce(constraintError);
      const staleReservation = makeReservation({
        status: ReservationStatus.CANCELLED_CLIENT,
      });
      deps.reservationRepository.findById.mockResolvedValue(staleReservation);
      deps.disputeRepository.findByReservationId.mockResolvedValue(null);
      const service = makeService(deps);

      const result = await service.confirmPayment({
        reservationId: 'res-1',
        paymentId: 'pay-1',
        refId: 'ref-1',
      });

      expect(result).toBe(staleReservation);
      expect(deps.disputeRepository.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          reservationId: 'res-1',
          raisedByClientId: 'client-1',
        }),
        expect.anything(),
      );
      expect(deps.notifier.notifyPaymentIssue).toHaveBeenCalledWith('client-1');
      expect(deps.notifier.notifyConfirmed).not.toHaveBeenCalled();
      expect(deps.holdExpiryProducer.cancel).not.toHaveBeenCalled();
    });

    it('slot-lost path does not open a SECOND dispute if one already exists', async () => {
      const deps = makeDeps();
      const constraintError = Object.assign(new Error('exclusion violation'), {
        code: '23P01',
      });
      deps.dataSource.transaction.mockRejectedValueOnce(constraintError);
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CANCELLED_CLIENT }),
      );
      deps.disputeRepository.findByReservationId.mockResolvedValue({
        id: 'existing-dispute',
      });
      const service = makeService(deps);

      await service.confirmPayment({
        reservationId: 'res-1',
        paymentId: 'pay-1',
        refId: 'ref-1',
      });

      expect(deps.disputeRepository.insert).not.toHaveBeenCalled();
      expect(deps.notifier.notifyPaymentIssue).toHaveBeenCalled();
    });

    it('slot-lost path with a vanished reservation on re-fetch throws NOT_FOUND', async () => {
      const deps = makeDeps();
      const constraintError = Object.assign(new Error('exclusion violation'), {
        code: '23P01',
      });
      deps.dataSource.transaction.mockRejectedValueOnce(constraintError);
      deps.reservationRepository.findById.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(
        service.confirmPayment({
          reservationId: 'res-1',
          paymentId: 'pay-1',
          refId: 'ref-1',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('a non-23P01 transaction failure is rethrown unchanged, never treated as slot-lost', async () => {
      const deps = makeDeps();
      const genericError = new Error('unrelated db failure');
      deps.dataSource.transaction.mockRejectedValueOnce(genericError);
      const service = makeService(deps);

      await expect(
        service.confirmPayment({
          reservationId: 'res-1',
          paymentId: 'pay-1',
          refId: 'ref-1',
        }),
      ).rejects.toBe(genericError);
      expect(deps.reservationRepository.findById).not.toHaveBeenCalled();
      expect(deps.disputeRepository.insert).not.toHaveBeenCalled();
    });
  });

  describe('releaseHold', () => {
    it('missing -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(service.releaseHold('res-x')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('not HELD -> INVALID_STATE_TRANSITION', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      const service = makeService(deps);
      await expect(service.releaseHold('res-1')).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
    });

    it('happy path: cancels the hold-expiry job and releases the Redis lock', async () => {
      const deps = makeDeps();
      const held = makeReservation({ status: ReservationStatus.HELD });
      deps.reservationRepository.lockById.mockResolvedValue(held);
      const service = makeService(deps);

      await service.releaseHold('res-1');

      expect(deps.holdExpiryProducer.cancel).toHaveBeenCalledWith('res-1');
      expect(deps.slotLock.release).toHaveBeenCalledWith(
        'provider-1',
        held.startTime,
        'res-1',
      );
    });
  });

  describe('cancel', () => {
    it('missing -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(service.cancel('res-x', 'client')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('not CONFIRMED -> INVALID_STATE_TRANSITION for either role', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.HELD }),
      );
      const service = makeService(deps);
      await expect(service.cancel('res-1', 'client')).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
    });

    it('lets a client cancel late, and prices it instead of refusing', async () => {
      // The old hard block is gone on purpose. Refusing a late cancellation
      // never saved the slot — it just turned the cancellation into a
      // no-show, because a client facing the same penalty either way has no
      // reason to tell anyone (docs/سند-مدل-درآمدی-Vaghty.md §3.2).
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-10T08:00:00Z')); // 1h before a 09:00 start
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({
          status: ReservationStatus.CONFIRMED,
          startTime: new Date('2026-08-10T09:00:00Z'),
        }),
      );
      const service = makeService(deps);

      await expect(service.cancel('res-1', 'client')).resolves.toBeUndefined();

      // The four-tier policy decides the cost; the cancellation itself stands.
      expect(deps.settlement.settle).toHaveBeenCalledWith(
        expect.anything(),
        'client_cancel',
        expect.any(Date),
        expect.anything(),
      );
    });

    it('settles a provider cancellation as provider fault', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      const service = makeService(deps);

      await service.cancel('res-1', 'provider');

      expect(deps.settlement.settle).toHaveBeenCalledWith(
        expect.anything(),
        'provider_cancel',
        expect.any(Date),
        expect.anything(),
      );
    });

    it('cancels any pending escrow release when a booking is cancelled', async () => {
      // Settlement already moved the money; a pending release would be a
      // second attempt to move the same funds.
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      const service = makeService(deps);

      await service.cancel('res-1', 'client');

      expect(deps.escrowReleaseProducer.cancel).toHaveBeenCalledWith('res-1');
    });

    it('client cancelling outside the window succeeds and notifies the provider', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-10T05:00:00Z')); // 4h before start, window is 180min
      const deps = makeDeps();
      const reservation = makeReservation({
        status: ReservationStatus.CONFIRMED,
        startTime: new Date('2026-08-10T09:00:00Z'),
      });
      deps.reservationRepository.lockById.mockResolvedValue(reservation);
      const service = makeService(deps);

      await service.cancel('res-1', 'client');

      expect(reservation.status).toBe(ReservationStatus.CANCELLED_CLIENT);
      expect(reservation.cancelledBy).toBe(CancelledBy.CLIENT);
      expect(deps.remindersProducer.cancelBoth).toHaveBeenCalledWith('res-1');
      expect(deps.outcomeDefaultProducer.cancel).toHaveBeenCalledWith('res-1');
      expect(deps.notifier.notifyCancellation).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientType: AuthSubjectType.PROVIDER,
          recipientId: 'provider-1',
        }),
      );
    });

    it('provider cancelling INSIDE what would be the client window still succeeds (no window check for providers)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-10T08:59:00Z')); // 1 minute before start
      const deps = makeDeps();
      const reservation = makeReservation({
        status: ReservationStatus.CONFIRMED,
        startTime: new Date('2026-08-10T09:00:00Z'),
      });
      deps.reservationRepository.lockById.mockResolvedValue(reservation);
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(
        reservation,
      );
      const service = makeService(deps);

      await service.cancel('res-1', 'provider');

      expect(reservation.status).toBe(ReservationStatus.CANCELLED_PROVIDER);
      expect(reservation.cancelledBy).toBe(CancelledBy.PROVIDER);
      expect(deps.notifier.notifyCancellation).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientType: AuthSubjectType.CLIENT,
          recipientId: 'client-1',
          rebookFreeLang: Language.FA,
        }),
      );
    });
  });

  describe('reschedule', () => {
    function setupHappyPath(deps: ReturnType<typeof makeDeps>) {
      const oldReservation = makeReservation({
        status: ReservationStatus.CONFIRMED,
        totalPriceRial: 150_000,
      });
      deps.reservationRepository.findById.mockResolvedValue(oldReservation);
      deps.reservationRepository.lockById.mockResolvedValue(oldReservation);
      deps.lineItemRepository.listByReservation.mockResolvedValue([
        {
          serviceId: 's1',
          serviceNameSnapshot: 'Cut',
          durationMinSnapshot: 30,
          priceRialSnapshot: 100_000,
        },
        {
          serviceId: 's2',
          serviceNameSnapshot: 'Wash',
          durationMinSnapshot: 20,
          priceRialSnapshot: 50_000,
        },
      ]);
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        { id: 's1' },
        { id: 's2' },
      ]);
      // insertHold's real-world default status is HELD (the entity's column
      // default — insertHold never sets it explicitly); reschedule() then
      // transitions HELD -> CONFIRMED itself, so the fixture must start HELD
      // for that transition to be legal.
      deps.reservationRepository.insertHold.mockImplementation(
        (data: Partial<Reservation>) =>
          Promise.resolve(
            makeReservation({
              ...data,
              id: 'res-2',
              status: ReservationStatus.HELD,
            }),
          ),
      );
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(
        makeReservation({ id: 'res-2', status: ReservationStatus.CONFIRMED }),
      );
      return oldReservation;
    }

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-10T05:00:00Z')); // outside the 180min window
    });

    it('missing -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(
        service.reschedule('res-x', { newStartTime: '2026-08-11T09:00:00Z' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('not CONFIRMED -> INVALID_STATE_TRANSITION', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.HELD }),
      );
      const service = makeService(deps);
      await expect(
        service.reschedule('res-1', { newStartTime: '2026-08-11T09:00:00Z' }),
      ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
    });

    it('inside the cancel window (by the OLD start time) -> CANCEL_WINDOW_CLOSED', async () => {
      jest.setSystemTime(new Date('2026-08-10T08:00:00Z')); // 1h before a 09:00 old start
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({
          status: ReservationStatus.CONFIRMED,
          startTime: new Date('2026-08-10T09:00:00Z'),
        }),
      );
      const service = makeService(deps);
      await expect(
        service.reschedule('res-1', { newStartTime: '2026-08-11T09:00:00Z' }),
      ).rejects.toMatchObject({ code: 'CANCEL_WINDOW_CLOSED' });
    });

    it('a line-item service no longer active -> SERVICE_NOT_AVAILABLE', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      deps.lineItemRepository.listByReservation.mockResolvedValue([
        {
          serviceId: 's1',
          priceRialSnapshot: 100_000,
          durationMinSnapshot: 30,
        },
      ]);
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([]); // s1 no longer active
      const service = makeService(deps);
      await expect(
        service.reschedule('res-1', { newStartTime: '2026-08-11T09:00:00Z' }),
      ).rejects.toMatchObject({ code: 'SERVICE_NOT_AVAILABLE' });
    });

    it('a recomputed total that drifts from the original -> RESCHEDULE_PRICE_MISMATCH', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({
          status: ReservationStatus.CONFIRMED,
          totalPriceRial: 999_999,
        }),
      );
      deps.lineItemRepository.listByReservation.mockResolvedValue([
        {
          serviceId: 's1',
          priceRialSnapshot: 100_000,
          durationMinSnapshot: 30,
        },
      ]);
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue([
        { id: 's1' },
      ]);
      const service = makeService(deps);
      await expect(
        service.reschedule('res-1', { newStartTime: '2026-08-11T09:00:00Z' }),
      ).rejects.toMatchObject({ code: 'RESCHEDULE_PRICE_MISMATCH' });
    });

    it('an unavailable new slot propagates SLOT_UNAVAILABLE', async () => {
      const deps = makeDeps();
      setupHappyPath(deps);
      deps.availabilityService.validateSlot.mockRejectedValue(
        new DomainException('SLOT_UNAVAILABLE'),
      );
      const service = makeService(deps);
      await expect(
        service.reschedule('res-1', { newStartTime: '2026-08-11T09:00:00Z' }),
      ).rejects.toMatchObject({ code: 'SLOT_UNAVAILABLE' });
    });

    it('a concurrent status change caught under the row lock re-throws INVALID_STATE_TRANSITION', async () => {
      const deps = makeDeps();
      setupHappyPath(deps);
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CANCELLED_CLIENT }), // changed since the outer check
      );
      const service = makeService(deps);
      await expect(
        service.reschedule('res-1', { newStartTime: '2026-08-11T09:00:00Z' }),
      ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
    });

    it('happy path: carries services/total, links the existing payment, moves jobs old -> new', async () => {
      const deps = makeDeps();
      setupHappyPath(deps);
      deps.paymentRepository.findByReservationId.mockResolvedValue({
        id: 'pay-1',
      });
      const service = makeService(deps);

      const result = await service.reschedule('res-1', {
        newStartTime: '2026-08-11T09:00:00Z',
      });

      expect(deps.paymentRepository.relinkToReservation).toHaveBeenCalledWith(
        'pay-1',
        'res-2',
        expect.anything(),
      );
      expect(deps.remindersProducer.cancelBoth).toHaveBeenCalledWith('res-1');
      expect(deps.outcomeDefaultProducer.cancel).toHaveBeenCalledWith('res-1');
      expect(deps.remindersProducer.scheduleBoth).toHaveBeenCalledWith(
        'res-2',
        expect.any(Date),
      );
      expect(deps.outcomeDefaultProducer.schedule).toHaveBeenCalledWith(
        'res-2',
        expect.any(Date),
      );
      expect(result.id).toBe('res-2');
    });

    it('happy path with no existing payment never calls relinkToReservation', async () => {
      const deps = makeDeps();
      setupHappyPath(deps);
      deps.paymentRepository.findByReservationId.mockResolvedValue(null);
      const service = makeService(deps);

      await service.reschedule('res-1', {
        newStartTime: '2026-08-11T09:00:00Z',
      });

      expect(deps.paymentRepository.relinkToReservation).not.toHaveBeenCalled();
    });
  });

  describe('recordOutcome', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    it('missing -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(
        service.recordOutcome('res-x', 'completed'),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('not CONFIRMED -> INVALID_STATE_TRANSITION', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.HELD }),
      );
      const service = makeService(deps);
      await expect(
        service.recordOutcome('res-1', 'completed'),
      ).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
    });

    it('before endTime -> OUTCOME_TOO_EARLY', async () => {
      jest.setSystemTime(new Date('2026-08-10T09:20:00Z')); // endTime is 09:30
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      const service = makeService(deps);
      await expect(
        service.recordOutcome('res-1', 'completed'),
      ).rejects.toMatchObject({
        code: 'OUTCOME_TOO_EARLY',
      });
    });

    it('past the outcome window -> OUTCOME_WINDOW_CLOSED', async () => {
      jest.setSystemTime(new Date('2026-08-12T10:00:00Z')); // 48h+ after 09:30 endTime
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      const service = makeService(deps);
      await expect(
        service.recordOutcome('res-1', 'completed'),
      ).rejects.toMatchObject({
        code: 'OUTCOME_WINDOW_CLOSED',
      });
    });

    it("outcome='completed' transitions to COMPLETED and never notifies a no-show", async () => {
      jest.setSystemTime(new Date('2026-08-10T10:00:00Z'));
      const deps = makeDeps();
      const reservation = makeReservation({
        status: ReservationStatus.CONFIRMED,
      });
      deps.reservationRepository.lockById.mockResolvedValue(reservation);
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(
        reservation,
      );
      const service = makeService(deps);

      await service.recordOutcome('res-1', 'completed');

      expect(reservation.status).toBe(ReservationStatus.COMPLETED);
      expect(deps.outcomeDefaultProducer.cancel).toHaveBeenCalledWith('res-1');
      expect(deps.notifier.notifyNoShow).not.toHaveBeenCalled();
    });

    it("outcome='no_show_client' transitions to NO_SHOW_CLIENT and notifies the client", async () => {
      jest.setSystemTime(new Date('2026-08-10T10:00:00Z'));
      const deps = makeDeps();
      const reservation = makeReservation({
        status: ReservationStatus.CONFIRMED,
      });
      deps.reservationRepository.lockById.mockResolvedValue(reservation);
      deps.reservationRepository.findByIdWithDetails.mockResolvedValue(
        reservation,
      );
      const service = makeService(deps);

      await service.recordOutcome('res-1', 'no_show_client');

      expect(reservation.status).toBe(ReservationStatus.NO_SHOW_CLIENT);
      expect(deps.notifier.notifyNoShow).toHaveBeenCalledWith(
        'client-1',
        reservation.startTime,
      );
    });
  });

  describe('fileDispute', () => {
    it('missing -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(
        service.fileDispute('client-1', 'res-x', 'reason'),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('status is not no_show_client -> DISPUTE_NOT_ALLOWED', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.COMPLETED }),
      );
      const service = makeService(deps);
      await expect(
        service.fileDispute('client-1', 'res-1', 'reason'),
      ).rejects.toMatchObject({
        code: 'DISPUTE_NOT_ALLOWED',
      });
    });

    it('a second dispute on the same reservation -> DISPUTE_ALREADY_EXISTS', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.NO_SHOW_CLIENT }),
      );
      deps.disputeRepository.findByReservationId.mockResolvedValue({
        id: 'existing',
      });
      const service = makeService(deps);
      await expect(
        service.fileDispute('client-1', 'res-1', 'reason'),
      ).rejects.toMatchObject({
        code: 'DISPUTE_ALREADY_EXISTS',
      });
    });

    it('happy path inserts the dispute and returns it', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.NO_SHOW_CLIENT }),
      );
      deps.disputeRepository.findByReservationId.mockResolvedValue(null);
      const service = makeService(deps);

      await service.fileDispute('client-1', 'res-1', 'I was there on time');

      expect(deps.disputeRepository.insert).toHaveBeenCalledWith({
        reservationId: 'res-1',
        raisedByClientId: 'client-1',
        reason: 'I was there on time',
      });
    });
  });

  describe('reportProviderNoShow', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    it('missing -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(service.reportProviderNoShow('res-x')).rejects.toMatchObject(
        {
          code: 'NOT_FOUND',
        },
      );
    });

    it('not CONFIRMED -> INVALID_STATE_TRANSITION', async () => {
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.HELD }),
      );
      const service = makeService(deps);
      await expect(service.reportProviderNoShow('res-1')).rejects.toMatchObject(
        {
          code: 'INVALID_STATE_TRANSITION',
        },
      );
    });

    it('before endTime -> OUTCOME_TOO_EARLY', async () => {
      jest.setSystemTime(new Date('2026-08-10T09:00:00Z')); // endTime is 09:30
      const deps = makeDeps();
      deps.reservationRepository.lockById.mockResolvedValue(
        makeReservation({ status: ReservationStatus.CONFIRMED }),
      );
      const service = makeService(deps);
      await expect(service.reportProviderNoShow('res-1')).rejects.toMatchObject(
        {
          code: 'OUTCOME_TOO_EARLY',
        },
      );
    });

    it('happy path transitions to NO_SHOW_PROVIDER and cleans up scheduled jobs', async () => {
      jest.setSystemTime(new Date('2026-08-10T10:00:00Z'));
      const deps = makeDeps();
      const reservation = makeReservation({
        status: ReservationStatus.CONFIRMED,
      });
      deps.reservationRepository.lockById.mockResolvedValue(reservation);
      const service = makeService(deps);

      await service.reportProviderNoShow('res-1');

      expect(reservation.status).toBe(ReservationStatus.NO_SHOW_PROVIDER);
      expect(deps.outcomeDefaultProducer.cancel).toHaveBeenCalledWith('res-1');
      expect(deps.remindersProducer.cancelBoth).toHaveBeenCalledWith('res-1');
    });
  });
});
