import { AdminService } from './admin.service';
import {
  DisputeResolution,
  DisputeStatus,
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
    listOpenPaged: jest.fn().mockResolvedValue([[], 0]),
  };
  const paymentRepository = {
    listForAdminPaged: jest.fn().mockResolvedValue([[], 0]),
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
