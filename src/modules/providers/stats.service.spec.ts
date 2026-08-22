import { StatsService } from './stats.service';
import { ReservationStatus } from '../../common/enums';

/**
 * StatsService's own job is the three things SQL should not do — resolve the
 * window, densify sparse results, and turn ratios into basis points. The
 * aggregates themselves are the repository's and are exercised against a real
 * database by the smoke harness; everything asserted here is arithmetic and
 * calendar handling that a mocked repository is the right tool for.
 */
function makeDeps(
  overrides: {
    counts?: Record<string, unknown>;
    split?: { newBookings: number; returningBookings: number };
    timeseries?: { bucket: string; bookings: number; completed: number; revenueRial: number }[];
    hours?: { hour: number; bookings: number }[];
    repeat?: { distinctClients: number; repeatClients: number };
  } = {},
) {
  const reservations = {
    getProviderStatusCounts: jest.fn().mockResolvedValue(
      overrides.counts ?? {
        byStatus: {},
        completedRevenueRial: 0,
        settledPayableRial: 0,
      },
    ),
    getNewVsReturning: jest
      .fn()
      .mockResolvedValue(
        overrides.split ?? { newBookings: 0, returningBookings: 0 },
      ),
    getTimeseries: jest.fn().mockResolvedValue(overrides.timeseries ?? []),
    getTopServices: jest.fn().mockResolvedValue([]),
    getHourHistogram: jest.fn().mockResolvedValue(overrides.hours ?? []),
    getRepeatClientCounts: jest
      .fn()
      .mockResolvedValue(
        overrides.repeat ?? { distinctClients: 0, repeatClients: 0 },
      ),
  };
  // A cache that always misses and records nothing: every assertion below is
  // about the computation, and a hit would make them assert the mock instead.
  const cache = {
    key: jest.fn((providerId: string, kind: string, parts: string[]) =>
      [kind, providerId, ...parts].join(':'),
    ),
    get: jest.fn().mockResolvedValue(undefined),
    set: jest.fn().mockResolvedValue(undefined),
  };
  return { reservations, cache };
}

function makeService(deps: ReturnType<typeof makeDeps>): StatsService {
  return new StatsService(deps.reservations as never, deps.cache as never);
}

describe('StatsService window resolution', () => {
  it('defaults to the last 30 Tehran days, inclusive of today', async () => {
    const deps = makeDeps();
    const result = await makeService(deps).getSummary('p1', {
      to: '2026-08-30',
    });
    expect(result.to).toBe('2026-08-30');
    expect(result.from).toBe('2026-08-01');
  });

  it('rejects a range longer than a year', async () => {
    await expect(
      makeService(makeDeps()).getSummary('p1', {
        from: '2024-01-01',
        to: '2026-01-01',
      }),
    ).rejects.toMatchObject({ code: 'DATE_OUT_OF_RANGE' });
  });

  it('rejects a backwards range through the same check, not a second one', async () => {
    await expect(
      makeService(makeDeps()).getSummary('p1', {
        from: '2026-08-30',
        to: '2026-08-01',
      }),
    ).rejects.toMatchObject({ code: 'DATE_OUT_OF_RANGE' });
  });

  it('accepts a single day', async () => {
    const result = await makeService(makeDeps()).getSummary('p1', {
      from: '2026-08-22',
      to: '2026-08-22',
    });
    expect(result.from).toBe('2026-08-22');
  });
});

describe('StatsService summary arithmetic', () => {
  const counts = {
    byStatus: {
      [ReservationStatus.COMPLETED]: 7,
      [ReservationStatus.NO_SHOW_CLIENT]: 2,
      [ReservationStatus.CANCELLED_CLIENT]: 1,
      [ReservationStatus.CONFIRMED]: 3,
    },
    completedRevenueRial: 14_000_000,
    settledPayableRial: 12_600_000,
  };

  it('counts a future confirmed booking as a booking but not as decided', async () => {
    // The reason completion rate has its own denominator. Counting the three
    // confirmed-but-not-yet-happened bookings as failures is how a provider
    // with a busy week ahead opens the app to a completion rate of 0%.
    const result = await makeService(makeDeps({ counts })).getSummary('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });
    expect(result.bookings).toBe(13);
    expect(result.decidedBookings).toBe(10);
  });

  it('expresses rates as basis-point integers over the decided denominator', async () => {
    const result = await makeService(makeDeps({ counts })).getSummary('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });
    expect(result.completionRateBp).toBe(7000);
    expect(result.noShowRateBp).toBe(2000);
  });

  it('returns zero rates rather than NaN when nothing has been decided', async () => {
    // NaN reaches JSON as null and every consumer guesses differently at what
    // to render. `decidedBookings: 0` beside the zero is what distinguishes
    // "a quiet month" from "a bad one".
    const result = await makeService(makeDeps()).getSummary('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });
    expect(result.completionRateBp).toBe(0);
    expect(result.noShowRateBp).toBe(0);
    expect(result.decidedBookings).toBe(0);
  });

  it('reports gross and net separately, because they answer different questions', async () => {
    const result = await makeService(makeDeps({ counts })).getSummary('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });
    expect(result.grossRevenueRial).toBe(14_000_000);
    expect(result.netEarnedRial).toBe(12_600_000);
  });

  it('rounds the average ticket to whole Rial and is zero on no completions', async () => {
    const result = await makeService(makeDeps({ counts })).getSummary('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });
    expect(result.averageTicketRial).toBe(Math.round(14_000_000 / 7));

    const empty = await makeService(makeDeps()).getSummary('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });
    expect(empty.averageTicketRial).toBe(0);
  });
});

describe('StatsService timeseries zero-fill', () => {
  it('emits every day in the range, including the empty ones', async () => {
    const deps = makeDeps({
      timeseries: [
        { bucket: '2026-08-03', bookings: 2, completed: 1, revenueRial: 500 },
      ],
    });
    const result = await makeService(deps).getTimeseries('p1', {
      from: '2026-08-01',
      to: '2026-08-05',
      bucket: 'day',
    });

    expect(result.points).toHaveLength(5);
    expect(result.points.map((p) => p.bucket)).toEqual([
      '2026-08-01',
      '2026-08-02',
      '2026-08-03',
      '2026-08-04',
      '2026-08-05',
    ]);
    expect(result.points[2]).toEqual({
      bucket: '2026-08-03',
      bookings: 2,
      completed: 1,
      revenueRial: 500,
    });
    expect(result.points[0].bookings).toBe(0);
  });

  it('starts weekly buckets at the week CONTAINING `from`, not at `from`', async () => {
    // date_trunc('week') returns Mondays. If the spine started at `from`
    // instead, the first week's rows would match no point and vanish from the
    // chart — a silent hole exactly where a range begins.
    const deps = makeDeps({
      timeseries: [
        { bucket: '2026-08-03', bookings: 4, completed: 4, revenueRial: 900 },
      ],
    });
    const result = await makeService(deps).getTimeseries('p1', {
      from: '2026-08-05',
      to: '2026-08-20',
      bucket: 'week',
    });

    expect(result.points[0].bucket).toBe('2026-08-03');
    expect(result.points[0].bookings).toBe(4);
  });
});

describe('StatsService breakdown densification', () => {
  it('returns all 24 hours so the histogram has a fixed width', async () => {
    const deps = makeDeps({ hours: [{ hour: 14, bookings: 6 }] });
    const result = await makeService(deps).getBreakdown('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });

    expect(result.hourHistogram).toHaveLength(24);
    expect(result.hourHistogram[0]).toEqual({ hour: 0, bookings: 0 });
    expect(result.hourHistogram[14]).toEqual({ hour: 14, bookings: 6 });
  });

  it('computes the repeat-client rate over PEOPLE, not bookings', async () => {
    const deps = makeDeps({
      repeat: { distinctClients: 8, repeatClients: 3 },
    });
    const result = await makeService(deps).getBreakdown('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });
    expect(result.repeatClientRateBp).toBe(3750);
  });

  it('does not divide by zero when the provider had no clients', async () => {
    const result = await makeService(makeDeps()).getBreakdown('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });
    expect(result.repeatClientRateBp).toBe(0);
  });
});

describe('StatsService caching', () => {
  it('serves a hit without touching the database', async () => {
    const deps = makeDeps();
    const cached = { from: 'x', to: 'y' };
    deps.cache.get.mockResolvedValue(cached);

    const result = await makeService(deps).getSummary('p1', {
      from: '2026-08-01',
      to: '2026-08-30',
    });

    expect(result).toBe(cached);
    expect(deps.reservations.getProviderStatusCounts).not.toHaveBeenCalled();
  });

  it('keys on the resolved window, so two ranges cannot share an answer', async () => {
    const deps = makeDeps();
    const service = makeService(deps);
    await service.getSummary('p1', { from: '2026-08-01', to: '2026-08-30' });
    await service.getSummary('p1', { from: '2026-07-01', to: '2026-07-30' });

    const keys = deps.cache.set.mock.calls.map((call) => call[0] as string);
    expect(new Set(keys).size).toBe(2);
  });

  it('keys the timeseries on the bucket too', async () => {
    const deps = makeDeps();
    const service = makeService(deps);
    const range = { from: '2026-08-01', to: '2026-08-10' };
    await service.getTimeseries('p1', { ...range, bucket: 'day' });
    await service.getTimeseries('p1', { ...range, bucket: 'week' });

    const keys = deps.cache.set.mock.calls.map((call) => call[0] as string);
    expect(new Set(keys).size).toBe(2);
  });
});
