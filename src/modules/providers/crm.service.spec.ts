import { CrmService, CLIENT_HISTORY_LIMIT } from './crm.service';
import { CredibilityTier, ReservationStatus } from '../../common/enums';

const ROW = {
  clientId: 'client-1',
  name: 'محمد رضایی',
  phone: '+989350000001',
  visits: 4,
  completed: 3,
  noShows: 1,
  cancellations: 0,
  firstVisitAt: new Date('2026-05-01T09:00:00Z'),
  lastVisitAt: new Date('2026-08-01T09:00:00Z'),
  lifetimeValueRial: 5_400_000,
};

function makeDeps(overrides: { aggregate?: unknown; record?: unknown } = {}) {
  const reservations = {
    listProviderClientsPaged: jest.fn().mockResolvedValue([[ROW], 1]),
    getProviderClientAggregate: jest
      .fn()
      .mockResolvedValue(
        'aggregate' in overrides ? overrides.aggregate : ROW,
      ),
    listProviderClientHistory: jest.fn().mockResolvedValue([]),
  };
  const credibility = {
    findByClient: jest
      .fn()
      .mockResolvedValue('record' in overrides ? overrides.record : null),
  };
  const knownClients = { wasRegisteredBefore: jest.fn().mockResolvedValue(false) };
  return { reservations, credibility, knownClients };
}

function makeService(deps: ReturnType<typeof makeDeps>): CrmService {
  return new CrmService(
    deps.reservations as never,
    deps.credibility as never,
    deps.knownClients as never,
  );
}

describe('CrmService.listClients', () => {
  it('returns the roster in the pagination envelope', async () => {
    const result = await makeService(makeDeps()).listClients('p1', {
      page: 1,
      limit: 20,
      sort: 'recent',
    });
    expect(result.total).toBe(1);
    expect(result.items[0].phone).toBe('+989350000001');
    expect(result.items[0].lifetimeValueRial).toBe(5_400_000);
  });

  it('serialises dates as ISO strings and nulls as null', async () => {
    const deps = makeDeps();
    deps.reservations.listProviderClientsPaged.mockResolvedValue([
      [{ ...ROW, name: null, firstVisitAt: null, lastVisitAt: null }],
      1,
    ]);
    const result = await makeService(deps).listClients('p1', {
      page: 1,
      limit: 20,
      sort: 'recent',
    });
    expect(result.items[0].name).toBeNull();
    expect(result.items[0].firstVisitAt).toBeNull();
  });

  it('passes the search term and sort straight through', async () => {
    const deps = makeDeps();
    await makeService(deps).listClients('p1', {
      page: 2,
      limit: 10,
      q: '0912',
      sort: 'value',
    });
    expect(deps.reservations.listProviderClientsPaged).toHaveBeenCalledWith(
      'p1',
      { page: 2, limit: 10, q: '0912', sort: 'value' },
    );
  });
});

describe('CrmService.getClient', () => {
  it('is NOT_FOUND for a client this provider has never served', async () => {
    // The security property, and it is a consequence of the aggregate
    // returning null rather than a separate check that could be forgotten:
    // without it, any provider account could walk UUIDs to discover which
    // clients exist on the platform.
    await expect(
      makeService(makeDeps({ aggregate: null })).getClient('p1', 'stranger'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reports a client with no credibility row as NEW with a zero floor', async () => {
    // No record means no history, not a broken lookup.
    const result = await makeService(makeDeps()).getClient('p1', 'client-1');
    expect(result.credibilityTier).toBe(CredibilityTier.NEW);
    expect(result.credibilityMinDepositBp).toBe(0);
  });

  it('surfaces the tier and floor when a record exists', async () => {
    const deps = makeDeps({
      record: { tier: CredibilityTier.WATCH, effectiveMinDepositBp: 5000 },
    });
    const result = await makeService(deps).getClient('p1', 'client-1');
    expect(result.credibilityTier).toBe(CredibilityTier.WATCH);
    expect(result.credibilityMinDepositBp).toBe(5000);
  });

  it('bounds the history rather than paginating it', async () => {
    const deps = makeDeps();
    await makeService(deps).getClient('p1', 'client-1');
    expect(deps.reservations.listProviderClientHistory).toHaveBeenCalledWith(
      'p1',
      'client-1',
      CLIENT_HISTORY_LIMIT,
    );
  });

  it('asks the roster about the client by PHONE, which is its key', async () => {
    const deps = makeDeps();
    await makeService(deps).getClient('p1', 'client-1');
    const [providerId, phone] =
      deps.knownClients.wasRegisteredBefore.mock.calls[0];
    expect(providerId).toBe('p1');
    expect(phone).toBe('+989350000001');
  });

  it('renders history through the shared provider-reservation shape', async () => {
    const deps = makeDeps();
    deps.reservations.listProviderClientHistory.mockResolvedValue([
      {
        id: 'r1',
        status: ReservationStatus.COMPLETED,
        startTime: new Date('2026-08-01T09:00:00Z'),
        endTime: new Date('2026-08-01T09:30:00Z'),
        totalPriceRial: 1_800_000,
        totalDurationMin: 30,
        client: { name: 'محمد رضایی', phone: '+989350000001' },
        depositRial: 0,
        guaranteeFeeRial: 0,
        remainderRial: 1_800_000,
        walletAppliedRial: 0,
        depositFloorBp: 3000,
      },
    ]);
    const result = await makeService(deps).getClient('p1', 'client-1');
    expect(result.history).toHaveLength(1);
    expect(result.history[0].clientName).toBe('محمد رضایی');
  });
});
