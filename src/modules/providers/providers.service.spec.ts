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
    listByProvider: jest.fn().mockResolvedValue([]),
  };
  const exceptionRepository = {
    listInRange: jest.fn().mockResolvedValue([]),
  };
  const reservationRepository = {
    listForProviderCalendar: jest.fn(),
    listForProviderRange: jest.fn().mockResolvedValue([]),
  };
  return {
    providerRepository,
    serviceRepository,
    workingHoursRepository,
    exceptionRepository,
    reservationRepository,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): ProvidersService {
  return new ProvidersService(
    deps.providerRepository as never,
    deps.serviceRepository as never,
    deps.workingHoursRepository as never,
    deps.exceptionRepository as never,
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

  describe('getAgenda (B6)', () => {
    it('accepts exactly 62 days and rejects 63', async () => {
      const deps = makeDeps();
      const service = makeService(deps);

      // 2026-08-01 .. 2026-10-01 inclusive is 62 days.
      await expect(
        service.getAgenda('provider-1', { from: '2026-08-01', to: '2026-10-01' }),
      ).resolves.toBeDefined();

      await expect(
        service.getAgenda('provider-1', { from: '2026-08-01', to: '2026-10-02' }),
      ).rejects.toMatchObject({ code: 'DATE_OUT_OF_RANGE' });
    });

    it('treats a single day as a valid 1-day range', async () => {
      const deps = makeDeps();
      const service = makeService(deps);

      await expect(
        service.getAgenda('provider-1', { from: '2026-08-01', to: '2026-08-01' }),
      ).resolves.toMatchObject({ from: '2026-08-01', to: '2026-08-01' });
    });

    it('rejects a backwards range rather than returning nothing', async () => {
      // Silently returning [] here would render as "no bookings this month",
      // which is the same pixels as a real empty month.
      const deps = makeDeps();
      const service = makeService(deps);

      await expect(
        service.getAgenda('provider-1', { from: '2026-08-10', to: '2026-08-01' }),
      ).rejects.toMatchObject({ code: 'DATE_OUT_OF_RANGE' });
    });

    it('queries the half-open UTC interval for the Tehran days requested', async () => {
      const deps = makeDeps();
      const service = makeService(deps);

      await service.getAgenda('provider-1', {
        from: '2026-08-01',
        to: '2026-08-31',
      });

      const [providerId, from, to] =
        deps.reservationRepository.listForProviderRange.mock.calls[0];
      expect(providerId).toBe('provider-1');
      // Tehran is UTC+3:30, so local midnight is 20:30 UTC the previous day.
      expect(from.toISOString()).toBe('2026-07-31T20:30:00.000Z');
      // Half-open: the end is the START of 2026-09-01 local, so a booking at
      // 23:59 local on the 31st is still inside the range.
      expect(to.toISOString()).toBe('2026-08-31T20:30:00.000Z');
    });

    it('range-filters exceptions but returns the full weekly template', async () => {
      const deps = makeDeps();
      const service = makeService(deps);

      const result = await service.getAgenda('provider-1', {
        from: '2026-08-01',
        to: '2026-08-31',
      });

      expect(deps.exceptionRepository.listInRange).toHaveBeenCalledWith(
        'provider-1',
        '2026-08-01',
        '2026-08-31',
      );
      expect(deps.workingHoursRepository.listByProvider).toHaveBeenCalledWith(
        'provider-1',
      );
      // groupByDay always yields 7 entries, even with zero rows.
      expect(result.workingHours).toHaveLength(7);
    });
  });

  describe('checkUsernameAvailability (B10)', () => {
    it('reports a malformed name as `format`, not as a 400', async () => {
      const deps = makeDeps();
      const service = makeService(deps);

      await expect(
        service.checkUsernameAvailability('Bad Name!'),
      ).resolves.toEqual({
        username: 'Bad Name!',
        available: false,
        reason: 'format',
      });
      expect(deps.providerRepository.existsByUsername).not.toHaveBeenCalled();
    });

    it('distinguishes `reserved` from `taken`', async () => {
      // A provider told "taken" for a reserved word tries admin1, admin2, ...
      const deps = makeDeps();
      const service = makeService(deps);

      await expect(service.checkUsernameAvailability('admin')).resolves.toEqual({
        username: 'admin',
        available: false,
        reason: 'reserved',
      });
      expect(deps.providerRepository.existsByUsername).not.toHaveBeenCalled();
    });

    it('reports an existing name as `taken`', async () => {
      const deps = makeDeps();
      deps.providerRepository.existsByUsername.mockResolvedValue(true);
      const service = makeService(deps);

      await expect(
        service.checkUsernameAvailability('sara_barber'),
      ).resolves.toEqual({
        username: 'sara_barber',
        available: false,
        reason: 'taken',
      });
    });

    it('reports a free, well-formed, unreserved name as available', async () => {
      const deps = makeDeps();
      deps.providerRepository.existsByUsername.mockResolvedValue(false);
      const service = makeService(deps);

      await expect(
        service.checkUsernameAvailability('sara_barber'),
      ).resolves.toEqual({
        username: 'sara_barber',
        available: true,
        reason: null,
      });
    });

    it('runs the same checks setUsername runs, in the same order', async () => {
      // The preview must not be able to disagree with the commit: a name the
      // preview calls free must be one setUsername accepts.
      const deps = makeDeps();
      deps.providerRepository.existsByUsername.mockResolvedValue(false);
      const service = makeService(deps);

      const preview = await service.checkUsernameAvailability('vaghty');
      expect(preview.reason).toBe('reserved');

      deps.providerRepository.findByIdWithProfile.mockResolvedValue(
        makeProvider(),
      );
      await expect(
        service.setUsername('provider-1', { username: 'vaghty' }),
      ).rejects.toMatchObject({ code: 'USERNAME_RESERVED' });
    });
  });
});
