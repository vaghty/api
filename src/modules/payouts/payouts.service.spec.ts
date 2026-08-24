import { PayoutsService } from './payouts.service';
import { PayoutPeriod } from './payout-period.util';
import {
  PayoutStatus,
  AuthSubjectType,
  NotificationTemplate,
} from '../../common/enums';

function makePeriod(overrides: Partial<PayoutPeriod> = {}): PayoutPeriod {
  return {
    periodStartDate: '2026-08-01',
    periodEndDate: '2026-08-15',
    periodStartUtc: new Date('2026-07-31T20:30:00Z'),
    periodEndUtc: new Date('2026-08-14T20:30:00Z'),
    ...overrides,
  };
}

function makeDeps() {
  const dataSource = {
    transaction: jest.fn(async (cb: (em: unknown) => unknown) => cb({})),
  };
  const payoutRepository = {
    findByProviderAndPeriod: jest.fn().mockResolvedValue(null),
    insertWithLineItems: jest.fn(),
    findByIdWithLineItems: jest.fn(),
    markPaid: jest.fn(),
    listByPeriod: jest.fn().mockResolvedValue([]),
    // The admin-facing methods enrich every row with who the provider is and
    // whether they may be paid. Defaulted to an empty map so a test that does
    // not care about the enrichment still exercises the fallback path rather
    // than an undefined method.
    findProviderContexts: jest.fn().mockResolvedValue(new Map()),
  };
  const reservationRepository = {
    findPayableInPeriod: jest.fn().mockResolvedValue([]),
  };
  const notificationsService = { notify: jest.fn() };
  return {
    dataSource,
    payoutRepository,
    reservationRepository,
    notificationsService,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): PayoutsService {
  return new PayoutsService(
    deps.dataSource as never,
    deps.payoutRepository as never,
    deps.reservationRepository as never,
    deps.notificationsService as never,
  );
}

describe('PayoutsService', () => {
  describe('runAggregation', () => {
    it('groups payable reservations by provider and creates one payout per provider', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findPayableInPeriod.mockResolvedValue([
        { id: 'res-1', providerId: 'provider-a', totalPriceRial: 100_000 },
        { id: 'res-2', providerId: 'provider-a', totalPriceRial: 200_000 },
        { id: 'res-3', providerId: 'provider-b', totalPriceRial: 300_000 },
      ]);
      deps.payoutRepository.insertWithLineItems.mockImplementation((payout) =>
        Promise.resolve({ id: `payout-${payout.providerId}`, ...payout }),
      );
      const service = makeService(deps);

      const result = await service.runAggregation(makePeriod());

      expect(result.createdCount).toBe(2);
      expect(result.alreadyExistingCount).toBe(0);
      expect(result.reservationsAggregated).toBe(3);
      expect(deps.payoutRepository.insertWithLineItems).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: 'provider-a' }),
        expect.arrayContaining([
          expect.objectContaining({
            reservationId: 'res-1',
            amountRial: 100_000,
          }),
          expect.objectContaining({
            reservationId: 'res-2',
            amountRial: 200_000,
          }),
        ]),
        expect.anything(),
      );
    });

    it('a provider with an existing payout for this exact period is skipped — idempotent re-run', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findPayableInPeriod.mockResolvedValue([
        { id: 'res-1', providerId: 'provider-a', totalPriceRial: 100_000 },
      ]);
      deps.payoutRepository.findByProviderAndPeriod.mockResolvedValue({
        id: 'existing-payout',
      });
      const service = makeService(deps);

      const result = await service.runAggregation(makePeriod());

      expect(result.createdCount).toBe(0);
      expect(result.alreadyExistingCount).toBe(1);
      expect(deps.payoutRepository.insertWithLineItems).not.toHaveBeenCalled();
    });

    it('never sends any notification during aggregation — nothing has been paid yet', async () => {
      const deps = makeDeps();
      deps.reservationRepository.findPayableInPeriod.mockResolvedValue([
        { id: 'res-1', providerId: 'provider-a', totalPriceRial: 100_000 },
      ]);
      const service = makeService(deps);
      await service.runAggregation(makePeriod());
      expect(deps.notificationsService.notify).not.toHaveBeenCalled();
    });

    it('zero payable reservations produces zero payouts', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      const result = await service.runAggregation(makePeriod());
      expect(result.payouts).toEqual([]);
    });
  });

  describe('runAdHoc', () => {
    it('periodStart >= periodEnd -> VALIDATION_ERROR before touching the DB', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.runAdHoc('2026-08-15', '2026-08-01'),
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(
        deps.reservationRepository.findPayableInPeriod,
      ).not.toHaveBeenCalled();
    });

    it('equal start/end is also rejected (not a valid non-empty window)', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.runAdHoc('2026-08-01', '2026-08-01'),
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
    });

    it('a valid window delegates to runAggregation', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.runAdHoc('2026-08-01', '2026-08-15'),
      ).resolves.toEqual([]);
    });
  });

  describe('markPaid', () => {
    it('missing payout -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.payoutRepository.findByIdWithLineItems.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(service.markPaid('payout-x')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('an already-PAID payout is returned unchanged and does NOT re-notify', async () => {
      const deps = makeDeps();
      deps.payoutRepository.findByIdWithLineItems.mockResolvedValue({
        id: 'payout-1',
        status: PayoutStatus.PAID,
      });
      const service = makeService(deps);

      await service.markPaid('payout-1');

      expect(deps.payoutRepository.markPaid).not.toHaveBeenCalled();
      expect(deps.notificationsService.notify).not.toHaveBeenCalled();
    });

    it('a pending payout is marked paid and the provider is notified exactly once', async () => {
      const deps = makeDeps();
      const payout = {
        id: 'payout-1',
        providerId: 'provider-1',
        status: PayoutStatus.PENDING,
        periodStart: '2026-08-01',
        periodEnd: '2026-08-15',
        totalAmountRial: 1_500_000,
        paidAt: null,
      };
      deps.payoutRepository.findByIdWithLineItems.mockResolvedValue(payout);
      deps.payoutRepository.markPaid.mockResolvedValue({
        status: PayoutStatus.PAID,
        paidAt: new Date('2026-08-16T00:00:00Z'),
      });
      const service = makeService(deps);

      await service.markPaid('payout-1');

      expect(deps.payoutRepository.markPaid).toHaveBeenCalledWith('payout-1');
      expect(deps.notificationsService.notify).toHaveBeenCalledWith({
        recipientType: AuthSubjectType.PROVIDER,
        recipientId: 'provider-1',
        template: NotificationTemplate.PAYOUT_SENT,
        params: {
          periodStart: '2026-08-01',
          periodEnd: '2026-08-15',
          amount: '1,500,000',
        },
      });
    });
  });
});
