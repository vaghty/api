import { PublicService } from './public.service';
import { ProviderCategory } from '../../common/enums';

function makeDeps() {
  const providerRepository = { findApprovedByUsername: jest.fn() };
  const providerPhotoRepository = { listByProvider: jest.fn() };
  const serviceRepository = { listByProvider: jest.fn() };
  const availabilityService = {
    computeDay: jest.fn(),
    findNextAvailable: jest.fn(),
  };
  const cache = { get: jest.fn(), set: jest.fn() };
  return {
    providerRepository,
    providerPhotoRepository,
    serviceRepository,
    availabilityService,
    cache,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): PublicService {
  return new PublicService(
    deps.providerRepository as never,
    deps.providerPhotoRepository as never,
    deps.serviceRepository as never,
    deps.availabilityService as never,
    deps.cache as never,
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
});
