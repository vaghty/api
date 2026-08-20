import { ProvidersService } from './providers.service';
import { derivePlaceholderUsername } from './utils/username-placeholder.util';
import {
  ProviderCategory,
  ProviderStatus,
  SubscriptionStatus,
  Language,
  ReservationStatus,
} from '../../common/enums';

function makeDeps() {
  const providerRepository = {
    findByIdWithProfile: jest.fn(),
    updateProfile: jest.fn(),
    existsByUsername: jest.fn(),
    setUsername: jest.fn(),
  };
  const serviceRepository = {
    countActiveByProvider: jest.fn(),
  };
  const workingHoursRepository = {
    countByProvider: jest.fn(),
  };
  const reservationRepository = {
    listForProviderCalendar: jest.fn(),
  };
  return {
    providerRepository,
    serviceRepository,
    workingHoursRepository,
    reservationRepository,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): ProvidersService {
  return new ProvidersService(
    deps.providerRepository as never,
    deps.serviceRepository as never,
    deps.workingHoursRepository as never,
    deps.reservationRepository as never,
  );
}

function makeProvider(overrides: Record<string, unknown> = {}) {
  const phone = '+989121234567';
  return {
    id: 'provider-1',
    username: derivePlaceholderUsername(phone),
    phone,
    phoneVerifiedAt: new Date('2026-01-01T00:00:00Z'),
    displayName: 'Sara',
    category: ProviderCategory.BARBER,
    bio: null,
    address: null,
    status: ProviderStatus.APPROVED,
    subscriptionStatus: SubscriptionStatus.ACTIVE,
    preferredLang: Language.FA,
    photos: [],
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('ProvidersService', () => {
  describe('getMe', () => {
    it('combines the profile with computeProfileComplete', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider(),
      );
      deps.serviceRepository.countActiveByProvider.mockResolvedValue(1);
      deps.workingHoursRepository.countByProvider.mockResolvedValue(1);
      const service = makeService(deps);

      const result = await service.getMe('provider-1');

      expect(result.profileComplete).toBe(true);
      expect(result.id).toBe('provider-1');
    });

    it('throws a plain Error when the JWT-backed row is missing', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(service.getMe('provider-x')).rejects.toThrow(
        'Provider provider-x not found despite a valid JWT',
      );
    });
  });

  describe('updateMe', () => {
    it('builds a patch of only the provided fields and re-reads afterward', async () => {
      const deps = makeDeps();
      deps.providerRepository.updateProfile.mockResolvedValue(undefined);
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider({ displayName: 'New Name' }),
      );
      deps.serviceRepository.countActiveByProvider.mockResolvedValue(0);
      deps.workingHoursRepository.countByProvider.mockResolvedValue(0);
      const service = makeService(deps);

      const result = await service.updateMe('provider-1', {
        displayName: 'New Name',
      });

      expect(deps.providerRepository.updateProfile).toHaveBeenCalledWith(
        'provider-1',
        {
          displayName: 'New Name',
        },
      );
      expect(result.displayName).toBe('New Name');
    });

    it('short-circuits to a plain read for an empty patch', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider(),
      );
      deps.serviceRepository.countActiveByProvider.mockResolvedValue(0);
      deps.workingHoursRepository.countByProvider.mockResolvedValue(0);
      const service = makeService(deps);

      await service.updateMe('provider-1', {});

      expect(deps.providerRepository.updateProfile).not.toHaveBeenCalled();
    });
  });

  describe('setUsername', () => {
    it('rejects a reserved username', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider(),
      );
      const service = makeService(deps);

      await expect(
        service.setUsername('provider-1', { username: 'admin' }),
      ).rejects.toMatchObject({ code: 'USERNAME_RESERVED' });
      expect(deps.providerRepository.existsByUsername).not.toHaveBeenCalled();
    });

    // Deliberate behaviour change: this used to be set-once. A provider who
    // typoed their shop name on day one had no way back, and hand-editing a
    // unique column in support is a worse answer than allowing the rename.
    it('allows renaming a username that was already chosen', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider({ username: 'already-chosen' }),
      );
      const service = makeService(deps);

      await service.setUsername('provider-1', { username: 'new-name' });

      expect(deps.providerRepository.setUsername).toHaveBeenCalledWith(
        'provider-1',
        'new-name',
      );
    });

    it('treats re-submitting the current username as a no-op, not a conflict', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider({ username: 'already-chosen' }),
      );
      const service = makeService(deps);

      await service.setUsername('provider-1', { username: 'already-chosen' });

      // No uniqueness probe and no write — a form that always sends its field
      // must not fail on an unchanged save.
      expect(deps.providerRepository.existsByUsername).not.toHaveBeenCalled();
      expect(deps.providerRepository.setUsername).not.toHaveBeenCalled();
    });

    it('rejects a username already taken by someone else', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider(),
      );
      deps.providerRepository.existsByUsername.mockResolvedValue(true);
      const service = makeService(deps);

      await expect(
        service.setUsername('provider-1', { username: 'sara' }),
      ).rejects.toMatchObject({ code: 'USERNAME_TAKEN' });
      expect(deps.providerRepository.setUsername).not.toHaveBeenCalled();
    });

    it('sets the username and returns the refreshed profile on success', async () => {
      const deps = makeDeps();
      deps.providerRepository.findByIdWithProfile
        .mockResolvedValueOnce(makeProvider())
        .mockResolvedValueOnce(makeProvider({ username: 'sara' }));
      deps.providerRepository.existsByUsername.mockResolvedValue(false);
      deps.serviceRepository.countActiveByProvider.mockResolvedValue(0);
      deps.workingHoursRepository.countByProvider.mockResolvedValue(0);
      const service = makeService(deps);

      const result = await service.setUsername('provider-1', {
        username: 'sara',
      });

      expect(deps.providerRepository.setUsername).toHaveBeenCalledWith(
        'provider-1',
        'sara',
      );
      expect(result.username).toBe('sara');
    });
  });

  describe('computeProfileComplete', () => {
    it('is false when there are no active services even with working hours set', async () => {
      const deps = makeDeps();
      deps.serviceRepository.countActiveByProvider.mockResolvedValue(0);
      deps.workingHoursRepository.countByProvider.mockResolvedValue(3);
      const service = makeService(deps);

      expect(await service.computeProfileComplete('provider-1')).toBe(false);
    });

    it('is false when there are no working-hours rows even with active services', async () => {
      const deps = makeDeps();
      deps.serviceRepository.countActiveByProvider.mockResolvedValue(2);
      deps.workingHoursRepository.countByProvider.mockResolvedValue(0);
      const service = makeService(deps);

      expect(await service.computeProfileComplete('provider-1')).toBe(false);
    });

    it('is true once both are non-zero', async () => {
      const deps = makeDeps();
      deps.serviceRepository.countActiveByProvider.mockResolvedValue(1);
      deps.workingHoursRepository.countByProvider.mockResolvedValue(1);
      const service = makeService(deps);

      expect(await service.computeProfileComplete('provider-1')).toBe(true);
    });
  });

  describe('listReservations', () => {
    it('converts query from/to strings to Dates and maps rows to Paginated', async () => {
      const deps = makeDeps();
      const reservation = {
        id: 'res-1',
        status: ReservationStatus.CONFIRMED,
        startTime: new Date('2026-05-01T10:00:00Z'),
        endTime: new Date('2026-05-01T10:30:00Z'),
        totalPriceRial: 500_000,
        totalDurationMin: 30,
        client: { name: 'Ali', phone: '+989120000000' },
      };
      deps.reservationRepository.listForProviderCalendar.mockResolvedValue([
        [reservation],
        1,
      ]);
      const service = makeService(deps);

      const result = await service.listReservations('provider-1', {
        from: '2026-05-01',
        to: '2026-05-31',
        page: 1,
        limit: 20,
      });

      expect(
        deps.reservationRepository.listForProviderCalendar,
      ).toHaveBeenCalledWith('provider-1', {
        from: new Date('2026-05-01'),
        to: new Date('2026-05-31'),
        status: undefined,
        page: 1,
        limit: 20,
      });
      expect(result.total).toBe(1);
      expect(result.items[0]).toMatchObject({
        id: 'res-1',
        clientPhone: '+989120000000',
      });
    });

    it('passes undefined from/to when the query omits them', async () => {
      const deps = makeDeps();
      deps.reservationRepository.listForProviderCalendar.mockResolvedValue([
        [],
        0,
      ]);
      const service = makeService(deps);

      await service.listReservations('provider-1', { page: 1, limit: 20 });

      expect(
        deps.reservationRepository.listForProviderCalendar,
      ).toHaveBeenCalledWith('provider-1', {
        from: undefined,
        to: undefined,
        status: undefined,
        page: 1,
        limit: 20,
      });
    });
  });
});
