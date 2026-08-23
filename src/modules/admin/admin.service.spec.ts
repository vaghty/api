import { AdminService } from './admin.service';
import {
  DisputeResolution,
  DisputeStatus,
  PaymentStatus,
  ProviderStatus,
} from '../../common/enums';

function makeDeps() {
  const providerRepository = {
    findByIdWithProfile: jest.fn(),
    updateStatus: jest.fn(),
    findPagedByStatus: jest.fn().mockResolvedValue([[], 0]),
  };
  const reservationRepository = {
    lockById: jest.fn().mockResolvedValue(null),
    listForAdminPaged: jest.fn().mockResolvedValue([[], 0]),
  };
  // Resolving a dispute now moves money: overturned refunds the client,
  // upheld releases the escrow that the dispute was holding open.
  const dataSource = {
    transaction: jest.fn((cb: (em: unknown) => unknown) => cb({})),
  };
  const settlement = { settle: jest.fn().mockResolvedValue(true) };
  const escrowReleaseProducer = { schedule: jest.fn(), cancel: jest.fn() };
  const disputeRepository = {
    findById: jest.fn(),
    resolve: jest.fn(),
    findByIdWithContext: jest.fn(),
    listPaged: jest.fn().mockResolvedValue([[], 0]),
  };
  const paymentRepository = {
    listForAdminPaged: jest.fn().mockResolvedValue([[], 0]),
  };
  const refundRequestRepository = {
    sumRefundedForPayments: jest.fn().mockResolvedValue(new Map()),
  };
  const publicCacheService = { invalidate: jest.fn() };
  // D4-T11's five fills. All read-only except the credibility override, which
  // is the one place an operator overrules a computed number.
  const clientRepository = {
    findById: jest.fn().mockResolvedValue({ id: 'client-1' }),
    listPaged: jest.fn().mockResolvedValue([[], 0]),
  };
  const credibilityRepository = {
    findByClient: jest.fn().mockResolvedValue(null),
    upsert: jest.fn().mockResolvedValue(undefined),
  };
  const settlementRequestRepository = {
    listPaged: jest.fn().mockResolvedValue([[], 0]),
  };
  const ledgerAccounts = {
    listPagedForAdmin: jest.fn().mockResolvedValue([[], 0]),
  };
  const ledgerTransactions = {
    listPagedForAdmin: jest.fn().mockResolvedValue([[], 0]),
  };
  const notificationsService = { notify: jest.fn() };
  const config = {
    getOrThrow: jest.fn().mockReturnValue('https://vaghty.example'),
  };
  return {
    dataSource,
    settlement,
    escrowReleaseProducer,
    providerRepository,
    reservationRepository,
    disputeRepository,
    paymentRepository,
    refundRequestRepository,
    publicCacheService,
    notificationsService,
    config,
    clientRepository,
    credibilityRepository,
    settlementRequestRepository,
    ledgerAccounts,
    ledgerTransactions,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): AdminService {
  return new AdminService(
    deps.providerRepository as never,
    deps.reservationRepository as never,
    deps.disputeRepository as never,
    deps.paymentRepository as never,
    deps.refundRequestRepository as never,
    deps.publicCacheService as never,
    deps.notificationsService as never,
    deps.config as never,
    deps.dataSource as never,
    deps.settlement as never,
    deps.escrowReleaseProducer as never,
    deps.clientRepository as never,
    deps.credibilityRepository as never,
    deps.settlementRequestRepository as never,
    deps.ledgerAccounts as never,
    deps.ledgerTransactions as never,
  );
}

function makeAdminPayment(id: string) {
  return {
    id,
    reservationId: 'res-1',
    purpose: 'deposit',
    gateway: 'vandar',
    amountRial: 1_000_000,
    status: PaymentStatus.SUCCEEDED,
    gatewayReference: `ref-${id}`,
    gatewayVerificationRef: null,
    verifiedAt: new Date(),
    createdAt: new Date(),
    reservation: {
      clientId: 'client-1',
      startTime: new Date(),
      client: { name: 'Ali', phone: '+989120000001' },
      provider: { displayName: 'Sara', username: 'sara' },
    },
  };
}

function makeProvider(overrides: Record<string, unknown> = {}) {
  return {
    id: 'provider-1',
    username: 'sara',
    status: ProviderStatus.PENDING,
    photos: [],
    ...overrides,
  };
}

describe('AdminService', () => {
  describe('approveProvider', () => {
    it('missing provider -> PROVIDER_NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(service.approveProvider('provider-x')).rejects.toMatchObject(
        {
          code: 'PROVIDER_NOT_FOUND',
        },
      );
    });

    it('not PENDING -> INVALID_STATE_TRANSITION', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider({ status: ProviderStatus.APPROVED }),
      );
      const service = makeService(deps);
      await expect(service.approveProvider('provider-1')).rejects.toMatchObject(
        {
          code: 'INVALID_STATE_TRANSITION',
        },
      );
    });

    it('happy path: updates status, invalidates the public cache, sends PROVIDER_APPROVED', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider(),
      );
      const service = makeService(deps);

      const result = await service.approveProvider('provider-1');

      expect(deps.providerRepository.updateStatus).toHaveBeenCalledWith(
        'provider-1',
        ProviderStatus.APPROVED,
      );
      expect(deps.publicCacheService.invalidate).toHaveBeenCalledWith('sara');
      expect(deps.notificationsService.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          params: { profileUrl: 'https://vaghty.example/sara' },
        }),
      );
      expect(result.status).toBe(ProviderStatus.APPROVED);
    });
  });

  describe('suspendProvider', () => {
    it('missing provider -> PROVIDER_NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(service.suspendProvider('provider-x')).rejects.toMatchObject(
        {
          code: 'PROVIDER_NOT_FOUND',
        },
      );
    });

    it('not APPROVED -> INVALID_STATE_TRANSITION', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider({ status: ProviderStatus.PENDING }),
      );
      const service = makeService(deps);
      await expect(service.suspendProvider('provider-1')).rejects.toMatchObject(
        {
          code: 'INVALID_STATE_TRANSITION',
        },
      );
    });

    it('happy path: suspends, invalidates cache, sends NO notification (v1 has none for suspend)', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider({ status: ProviderStatus.APPROVED }),
      );
      const service = makeService(deps);

      const result = await service.suspendProvider('provider-1');

      expect(deps.providerRepository.updateStatus).toHaveBeenCalledWith(
        'provider-1',
        ProviderStatus.SUSPENDED,
      );
      expect(deps.publicCacheService.invalidate).toHaveBeenCalledWith('sara');
      expect(deps.notificationsService.notify).not.toHaveBeenCalled();
      expect(result.status).toBe(ProviderStatus.SUSPENDED);
    });
  });

  describe('listDisputes', () => {
    it('defaults to the OPEN queue when no status is given', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await service.listDisputes({ page: 1, limit: 20 });
      // `undefined` reaches the repository, whose own default is OPEN. The
      // service does not restate the default: two places holding the same
      // default is how they end up disagreeing.
      expect(deps.disputeRepository.listPaged).toHaveBeenCalledWith(
        1,
        20,
        undefined,
      );
    });

    it('passes `resolved` through — the audit half of the queue', async () => {
      // The regression this pins: the repository hard-coded status = OPEN,
      // so resolving a dispute made its row vanish with no view anywhere in
      // the product able to say what had been decided or why.
      const deps = makeDeps();
      const service = makeService(deps);
      await service.listDisputes({
        page: 2,
        limit: 50,
        status: DisputeStatus.RESOLVED,
      });
      expect(deps.disputeRepository.listPaged).toHaveBeenCalledWith(
        2,
        50,
        DisputeStatus.RESOLVED,
      );
    });
  });

  describe('listPayments', () => {
    it('sums refunds in ONE batched query, not one per row', async () => {
      const deps = makeDeps();
      const rows = [
        makeAdminPayment('payment-1'),
        makeAdminPayment('payment-2'),
        makeAdminPayment('payment-3'),
      ];
      deps.paymentRepository.listForAdminPaged.mockResolvedValue([rows, 3]);
      deps.refundRequestRepository.sumRefundedForPayments.mockResolvedValue(
        new Map([['payment-2', 400_000]]),
      );
      const service = makeService(deps);
      const page = await service.listPayments({ page: 1, limit: 20 });

      expect(
        deps.refundRequestRepository.sumRefundedForPayments,
      ).toHaveBeenCalledTimes(1);
      expect(
        deps.refundRequestRepository.sumRefundedForPayments,
      ).toHaveBeenCalledWith(['payment-1', 'payment-2', 'payment-3']);

      // A payment with no refunds produces no GROUP BY row. It must read as
      // zero refunded and fully refundable — not as undefined, and not as
      // missing from the page.
      expect(page.items.map((i) => i.refundedRial)).toEqual([0, 400_000, 0]);
      expect(page.items.map((i) => i.refundableRial)).toEqual([
        1_000_000, 600_000, 1_000_000,
      ]);
    });

    it("forwards the operator's search term to the repository", async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await service.listPayments({ page: 1, limit: 20, q: '0912' });
      expect(deps.paymentRepository.listForAdminPaged).toHaveBeenCalledWith(
        expect.objectContaining({ q: '0912' }),
      );
    });
  });

  describe('resolveDispute', () => {
    function makeDispute(overrides: Record<string, unknown> = {}) {
      return {
        id: 'dispute-1',
        status: DisputeStatus.OPEN,
        reason: 'I was on time',
        resolutionNote: null,
        createdAt: new Date(),
        resolvedAt: null,
        resolution: null,
        reservation: {
          id: 'res-1',
          status: 'no_show_client',
          startTime: new Date(),
          endTime: new Date(),
          totalPriceRial: 100_000,
          providerId: 'provider-1',
          clientId: 'client-1',
          lineItems: [],
          provider: {
            displayName: 'Sara',
            username: 'sara',
            phone: '+989350000001',
          },
          client: { name: null, phone: '+989120000001' },
          payment: null,
        },
        ...overrides,
      };
    }

    it('missing dispute -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.disputeRepository.findById.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(
        service.resolveDispute(
          'dispute-x',
          { resolution: DisputeResolution.UPHELD },
          'admin-1',
        ),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('an already-resolved dispute -> DISPUTE_ALREADY_RESOLVED, never re-resolved', async () => {
      const deps = makeDeps();
      deps.disputeRepository.findById.mockResolvedValue(
        makeDispute({ status: DisputeStatus.RESOLVED }),
      );
      const service = makeService(deps);
      await expect(
        service.resolveDispute(
          'dispute-1',
          { resolution: DisputeResolution.OVERTURNED },
          'admin-1',
        ),
      ).rejects.toMatchObject({ code: 'DISPUTE_ALREADY_RESOLVED' });
      expect(deps.disputeRepository.resolve).not.toHaveBeenCalled();
    });

    it('upheld: resolves via the repository and does NOT touch reservation.status', async () => {
      const deps = makeDeps();
      deps.disputeRepository.findById.mockResolvedValue(makeDispute());
      deps.disputeRepository.findByIdWithContext.mockResolvedValue(
        makeDispute({
          status: DisputeStatus.RESOLVED,
          resolution: DisputeResolution.UPHELD,
        }),
      );
      const service = makeService(deps);

      const result = await service.resolveDispute(
        'dispute-1',
        { resolution: DisputeResolution.UPHELD, note: 'checked footage' },
        'admin-1',
      );

      expect(deps.disputeRepository.resolve).toHaveBeenCalledWith(
        'dispute-1',
        DisputeResolution.UPHELD,
        'admin-1',
        'checked footage',
      );
      expect(result.resolution).toBe(DisputeResolution.UPHELD);
      expect(result.reservationStatus).toBe('no_show_client');
    });

    it('overturned: resolves via the repository as well', async () => {
      const deps = makeDeps();
      deps.disputeRepository.findById.mockResolvedValue(makeDispute());
      deps.disputeRepository.findByIdWithContext.mockResolvedValue(
        makeDispute({
          status: DisputeStatus.RESOLVED,
          resolution: DisputeResolution.OVERTURNED,
        }),
      );
      const service = makeService(deps);

      const result = await service.resolveDispute(
        'dispute-1',
        { resolution: DisputeResolution.OVERTURNED },
        'admin-1',
      );

      expect(result.resolution).toBe(DisputeResolution.OVERTURNED);
    });
  });
});
