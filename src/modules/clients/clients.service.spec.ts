import { ClientsService } from './clients.service';
import { ReservationStatus, Language } from '../../common/enums';

function makeDeps() {
  const clientRepository = {
    findById: jest.fn(),
    updateProfile: jest.fn(),
  };
  const reservationRepository = {
    listForClient: jest.fn(),
  };
  // getMyCredibility is a straight delegation to CredibilityService, which
  // owns its own suite; the double here only satisfies the constructor.
  const credibility = {
    getOwnRecord: jest.fn(),
  };
  return { clientRepository, reservationRepository, credibility };
}

function makeService(deps: ReturnType<typeof makeDeps>): ClientsService {
  return new ClientsService(
    deps.clientRepository as never,
    deps.reservationRepository as never,
    deps.credibility as never,
  );
}

function makeClient(overrides: Record<string, unknown> = {}) {
  return {
    id: 'client-1',
    phone: '+989121234567',
    name: null,
    preferredLang: Language.FA,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeReservation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'res-1',
    status: ReservationStatus.CONFIRMED,
    startTime: new Date('2026-05-01T10:00:00Z'),
    endTime: new Date('2026-05-01T10:30:00Z'),
    totalPriceRial: 500_000,
    totalDurationMin: 30,
    provider: {
      displayName: 'Sara',
      username: 'sara',
      address: 'Tehran',
      phone: '+989129999999',
    },
    ...overrides,
  };
}

describe('ClientsService', () => {
  describe('getMe', () => {
    it('maps the found client onto ClientResponse', async () => {
      const deps = makeDeps();
      deps.clientRepository.findById.mockResolvedValue(
        makeClient({ name: 'Ali' }),
      );
      const service = makeService(deps);

      const result = await service.getMe('client-1');

      expect(result).toEqual({
        id: 'client-1',
        phone: '+989121234567',
        name: 'Ali',
        preferredLang: Language.FA,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
    });

    it('throws a plain Error (not a DomainException) when the JWT-backed row is missing', async () => {
      const deps = makeDeps();
      deps.clientRepository.findById.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(service.getMe('client-x')).rejects.toThrow(
        'Client client-x not found despite a valid JWT',
      );
    });
  });

  describe('updateMe', () => {
    it('builds a patch containing only the provided fields and returns the updated response', async () => {
      const deps = makeDeps();
      deps.clientRepository.updateProfile.mockResolvedValue(
        makeClient({ name: 'New Name' }),
      );
      const service = makeService(deps);

      const result = await service.updateMe('client-1', { name: 'New Name' });

      expect(deps.clientRepository.updateProfile).toHaveBeenCalledWith(
        'client-1',
        {
          name: 'New Name',
        },
      );
      expect(result.name).toBe('New Name');
    });

    it('includes preferredLang in the patch when provided', async () => {
      const deps = makeDeps();
      deps.clientRepository.updateProfile.mockResolvedValue(
        makeClient({ preferredLang: Language.EN }),
      );
      const service = makeService(deps);

      await service.updateMe('client-1', { preferredLang: Language.EN });

      expect(deps.clientRepository.updateProfile).toHaveBeenCalledWith(
        'client-1',
        {
          preferredLang: Language.EN,
        },
      );
    });

    it('short-circuits to a plain read (never calls updateProfile) for an empty patch', async () => {
      const deps = makeDeps();
      deps.clientRepository.findById.mockResolvedValue(makeClient());
      const service = makeService(deps);

      await service.updateMe('client-1', {});

      expect(deps.clientRepository.updateProfile).not.toHaveBeenCalled();
      expect(deps.clientRepository.findById).toHaveBeenCalledWith('client-1');
    });
  });

  describe('listReservations', () => {
    it('maps rows through ClientReservationResponse.fromEntity and wraps them in Paginated', async () => {
      const deps = makeDeps();
      const reservation = makeReservation();
      deps.reservationRepository.listForClient.mockResolvedValue([
        [reservation],
        1,
      ]);
      const service = makeService(deps);

      const result = await service.listReservations('client-1', {
        page: 1,
        limit: 20,
      });

      expect(deps.reservationRepository.listForClient).toHaveBeenCalledWith(
        'client-1',
        {
          status: undefined,
          page: 1,
          limit: 20,
        },
      );
      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(20);
      expect(result.items[0]).toMatchObject({
        id: 'res-1',
        providerDisplayName: 'Sara',
        providerPhone: '+989129999999',
      });
    });

    it('forwards an explicit status filter', async () => {
      const deps = makeDeps();
      deps.reservationRepository.listForClient.mockResolvedValue([[], 0]);
      const service = makeService(deps);

      await service.listReservations('client-1', {
        status: ReservationStatus.HELD,
        page: 2,
        limit: 10,
      });

      expect(deps.reservationRepository.listForClient).toHaveBeenCalledWith(
        'client-1',
        {
          status: ReservationStatus.HELD,
          page: 2,
          limit: 10,
        },
      );
    });
  });
});
