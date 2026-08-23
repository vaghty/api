import { PublicService } from './public.service';
import { ProviderCategory } from '../../common/enums';

function makeDeps() {
  const providerRepository = { findApprovedByUsername: jest.fn() };
  const providerPhotoRepository = { listByProvider: jest.fn() };
  const serviceRepository = {
    listByProvider: jest.fn(),
    findActiveOwnedByIds: jest.fn(),
  };
  const availabilityService = {
    computeDay: jest.fn(),
    findNextAvailable: jest.fn(),
  };
  const cache = { get: jest.fn(), set: jest.fn() };
  // getQuote reads the live settings snapshot, the same one the hold path
  // reads. Defaults mirror PLATFORM_SETTING_DEFINITIONS so a quote assertion
  // reads against the shipped policy rather than invented numbers.
  const platformSettings = {
    getSnapshot: jest.fn().mockResolvedValue({
      min_deposit_floor_bp: 3000,
      guarantee_fee_rate_bp: 300,
      guarantee_fee_cap_rial: 1_000_000,
    }),
  };
  // No reviews by default — the ordinary state for a provider, and what every
  // pre-existing test in this file assumes.
  const reviews = {
    aggregateForProvider: jest
      .fn()
      .mockResolvedValue({ average: null, count: 0 }),
    listVisibleByProvider: jest.fn().mockResolvedValue([[], 0]),
  };
  // Nobody signed in, or a client with a clean record — the same zero, and
  // the default every pre-existing test in this file was written against.
  const credibility = {
    getMinDepositBp: jest.fn().mockResolvedValue(0),
  };
  return {
    providerRepository,
    providerPhotoRepository,
    serviceRepository,
    availabilityService,
    cache,
    platformSettings,
    reviews,
    credibility,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): PublicService {
  return new PublicService(
    deps.providerRepository as never,
    deps.providerPhotoRepository as never,
    deps.serviceRepository as never,
    deps.availabilityService as never,
    deps.cache as never,
    deps.platformSettings as never,
    deps.reviews as never,
    deps.credibility as never,
  );
}

function makeProvider(overrides: Record<string, unknown> = {}) {
  return {
    id: 'provider-1',
    username: 'sara',
    displayName: 'Sara',
    category: ProviderCategory.BARBER,
    bio: null,
    address: null,
    ...overrides,
  };
}

describe('PublicService', () => {
  describe('getProfile', () => {
    it('returns the cached response without hitting any repository', async () => {
      const deps = makeDeps();
      const cached = { username: 'sara' };
      deps.cache.get.mockReturnValue(cached);
      const service = makeService(deps);

      const result = await service.getProfile('sara');

      expect(result).toBe(cached);
      expect(
        deps.providerRepository.findApprovedByUsername,
      ).not.toHaveBeenCalled();
    });

    it('on a cache miss, loads photos+services in parallel, builds and caches the response', async () => {
      const deps = makeDeps();
      deps.cache.get.mockReturnValue(undefined);
      deps.providerRepository.findApprovedByUsername.mockResolvedValue(
        makeProvider(),
      );
      deps.providerPhotoRepository.listByProvider.mockResolvedValue([]);
      deps.serviceRepository.listByProvider.mockResolvedValue([]);
      const service = makeService(deps);

      const result = await service.getProfile('sara');

      expect(deps.serviceRepository.listByProvider).toHaveBeenCalledWith(
        'provider-1',
        {
          activeOnly: true,
        },
      );
      expect(result.username).toBe('sara');
      expect(deps.cache.set).toHaveBeenCalledWith('sara', result);
    });

    it('throws PROVIDER_NOT_FOUND for an unknown/unapproved username', async () => {
      const deps = makeDeps();
      deps.cache.get.mockReturnValue(undefined);
      deps.providerRepository.findApprovedByUsername.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(service.getProfile('ghost')).rejects.toMatchObject({
        code: 'PROVIDER_NOT_FOUND',
      });
      expect(deps.cache.set).not.toHaveBeenCalled();
    });
  });

  describe('getAvailability', () => {
    it('resolves the provider then delegates to AvailabilityService.computeDay', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue(
        makeProvider(),
      );
      deps.availabilityService.computeDay.mockResolvedValue({
        open: [],
        busy: [],
        free: [],
      });
      const service = makeService(deps);

      const result = await service.getAvailability('sara', '2026-08-20');

      expect(deps.availabilityService.computeDay).toHaveBeenCalledWith(
        'provider-1',
        '2026-08-20',
      );
      expect(result.date).toBe('2026-08-20');
    });

    it('throws PROVIDER_NOT_FOUND before ever calling AvailabilityService', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(
        service.getAvailability('ghost', '2026-08-20'),
      ).rejects.toMatchObject({
        code: 'PROVIDER_NOT_FOUND',
      });
      expect(deps.availabilityService.computeDay).not.toHaveBeenCalled();
    });
  });

  describe('getNextAvailable', () => {
    it('resolves the provider then delegates to AvailabilityService.findNextAvailable', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue(
        makeProvider(),
      );
      const startTime = new Date('2026-08-20T09:00:00Z');
      deps.availabilityService.findNextAvailable.mockResolvedValue(startTime);
      const service = makeService(deps);

      const result = await service.getNextAvailable('sara', 30);

      expect(deps.availabilityService.findNextAvailable).toHaveBeenCalledWith(
        'provider-1',
        30,
      );
      expect(result.startTime).toBe(startTime.toISOString());
    });

    it('throws PROVIDER_NOT_FOUND before ever calling AvailabilityService', async () => {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(service.getNextAvailable('ghost', 30)).rejects.toMatchObject(
        {
          code: 'PROVIDER_NOT_FOUND',
        },
      );
      expect(deps.availabilityService.findNextAvailable).not.toHaveBeenCalled();
    });
  });

  describe('getQuote', () => {
    /** 1,000,000 Rial service with a 30% own-floor, unless overridden. */
    function svc(overrides: Record<string, unknown> = {}) {
      return {
        id: 'svc-1',
        priceRial: 1_000_000,
        durationMin: 30,
        depositFloorBp: 3000,
        ...overrides,
      };
    }

    function arrange(services: unknown[]) {
      const deps = makeDeps();
      deps.providerRepository.findApprovedByUsername.mockResolvedValue(
        makeProvider(),
      );
      deps.serviceRepository.findActiveOwnedByIds.mockResolvedValue(services);
      return deps;
    }

    it('omitting depositRial quotes the floor, not zero and not the full price', async () => {
      const deps = arrange([svc()]);
      const result = await makeService(deps).getQuote('sara', {
        serviceIds: ['svc-1'],
      });

      expect(result.minDepositRial).toBe(300_000);
      expect(result.depositRial).toBe(300_000);
      expect(result.depositClamped).toBe(false);
      // 3% of the SERVICE price, not of the deposit.
      expect(result.guaranteeFeeRial).toBe(30_000);
      expect(result.payableNowRial).toBe(330_000);
      expect(result.remainderRial).toBe(700_000);
    });

    it('a deposit below the floor clamps UP and reports it', async () => {
      const deps = arrange([svc()]);
      const result = await makeService(deps).getQuote('sara', {
        serviceIds: ['svc-1'],
        depositRial: 1,
      });
      expect(result.depositRial).toBe(300_000);
      expect(result.depositClamped).toBe(true);
    });

    it('a deposit above the price clamps DOWN — nobody prepays more than the service costs', async () => {
      const deps = arrange([svc()]);
      const result = await makeService(deps).getQuote('sara', {
        serviceIds: ['svc-1'],
        depositRial: 99_000_000,
      });
      expect(result.depositRial).toBe(1_000_000);
      expect(result.remainderRial).toBe(0);
      expect(result.depositClamped).toBe(true);
    });

    it('paying above the floor does not change the guarantee fee', async () => {
      const deps = arrange([svc()]);
      const atFloor = await makeService(deps).getQuote('sara', {
        serviceIds: ['svc-1'],
      });
      const inFull = await makeService(arrange([svc()])).getQuote('sara', {
        serviceIds: ['svc-1'],
        depositRial: 1_000_000,
      });
      expect(inFull.guaranteeFeeRial).toBe(atFloor.guaranteeFeeRial);
    });

    it("floorReason is 'service' when the provider asks for more than the platform minimum", async () => {
      const deps = arrange([svc({ depositFloorBp: 5000 })]);
      const result = await makeService(deps).getQuote('sara', {
        serviceIds: ['svc-1'],
      });
      expect(result.floorReason).toBe('service');
      expect(result.minDepositRial).toBe(500_000);
    });

    it("floorReason is 'platform' when the platform minimum binds", async () => {
      const deps = arrange([svc({ depositFloorBp: 1000 })]);
      const result = await makeService(deps).getQuote('sara', {
        serviceIds: ['svc-1'],
      });
      expect(result.floorReason).toBe('platform');
      expect(result.minDepositRial).toBe(300_000);
    });

    it("floorReason is 'credibility' when the caller's own history binds", async () => {
      const deps = arrange([svc({ depositFloorBp: 5000 })]);
      deps.credibility.getMinDepositBp.mockResolvedValue(10_000);
      const result = await makeService(deps).getQuote(
        'sara',
        { serviceIds: ['svc-1'] },
        'client-1',
      );
      expect(result.floorReason).toBe('credibility');
      expect(result.credibilityFloorBp).toBe(10_000);
      expect(result.minDepositRial).toBe(1_000_000);
      expect(deps.credibility.getMinDepositBp).toHaveBeenCalledWith('client-1');
    });

    it('an anonymous quote never consults credibility at all', async () => {
      const deps = arrange([svc()]);
      const result = await makeService(deps).getQuote('sara', {
        serviceIds: ['svc-1'],
      });
      // Not merely "returns zero": the lookup must not happen. A public
      // endpoint that reaches into anyone's credibility record on an
      // anonymous request is one refactor away from being an oracle again.
      expect(deps.credibility.getMinDepositBp).not.toHaveBeenCalled();
      expect(result.credibilityFloorBp).toBe(0);
    });

    it("a credibility floor the salon already exceeded is not blamed on the client", async () => {
      // The salon asks 100%; a restricted client's 100% floor changed
      // nothing, so telling them it is their fault would be false.
      const deps = arrange([svc({ depositFloorBp: 10_000 })]);
      deps.credibility.getMinDepositBp.mockResolvedValue(10_000);
      const result = await makeService(deps).getQuote(
        'sara',
        { serviceIds: ['svc-1'] },
        'client-1',
      );
      expect(result.floorReason).toBe('service');
      expect(result.credibilityFloorBp).toBe(10_000);
    });

    it('a free basket takes no deposit and no guarantee fee', async () => {
      const deps = arrange([svc({ priceRial: 0 })]);
      const result = await makeService(deps).getQuote('sara', {
        serviceIds: ['svc-1'],
      });
      expect(result.isFree).toBe(true);
      expect(result.guaranteeFeeRial).toBe(0);
      expect(result.payableNowRial).toBe(0);
    });

    it('sums a multi-service basket', async () => {
      const deps = arrange([
        svc({ id: 'a', priceRial: 1_000_000, durationMin: 30 }),
        svc({ id: 'b', priceRial: 2_000_000, durationMin: 20 }),
      ]);
      const result = await makeService(deps).getQuote('sara', {
        serviceIds: ['a', 'b'],
      });
      expect(result.totalPriceRial).toBe(3_000_000);
      expect(result.totalDurationMin).toBe(50);
      expect(result.minDepositRial).toBe(900_000);
    });

    it('a basket referencing an unavailable service is SERVICE_NOT_AVAILABLE, not a 404', async () => {
      const deps = arrange([svc()]);
      await expect(
        makeService(deps).getQuote('sara', { serviceIds: ['svc-1', 'gone'] }),
      ).rejects.toMatchObject({ code: 'SERVICE_NOT_AVAILABLE' });
    });

    it('never prices against an identity the CALLER supplied', async () => {
      // The oracle this guards against is documented on QuoteResponse: a
      // public quote that varies by a stranger's no-show history discloses
      // that history to anyone who can name them.
      //
      // It used to be guarded by asserting CredibilityService was not even a
      // dependency. That stopped being the property once an authenticated
      // quote started applying the CALLER's own floor — which is not a
      // disclosure, because a bearer token identifies only its holder. The
      // property that survives is this one: the only way to influence which
      // record is read is to hold a token for it. Nothing in the query does.
      const deps = arrange([svc()]);
      const result = await makeService(deps).getQuote('sara', {
        serviceIds: ['svc-1'],
        // Every shape the plan's rejected `clientPhone` could have taken.
        clientPhone: '09120000000',
        clientId: 'someone-else',
      } as never);

      expect(deps.credibility.getMinDepositBp).not.toHaveBeenCalled();
      expect(result.minDepositRial).toBe(300_000);
      expect(result.floorReason).toBe('platform');
    });
  });
});
