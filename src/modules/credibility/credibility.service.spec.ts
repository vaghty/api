import { CredibilityService } from './credibility.service';
import { CredibilityTier, PlatformSettingKey } from '../../common/enums';

function makeDeps() {
  return {
    credibility: {
      findByClient: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue(undefined),
      findStale: jest.fn().mockResolvedValue([]),
    },
    reservations: {
      countOutcomesForClient: jest
        .fn()
        .mockResolvedValue({ noShow: 0, lateCancel: 0, completed: 0 }),
      findOldestStrikeAt: jest.fn().mockResolvedValue(null),
    },
    settings: {
      getSnapshot: jest.fn().mockResolvedValue({
        [PlatformSettingKey.NO_SHOW_WINDOW_DAYS]: 90,
        [PlatformSettingKey.NO_SHOW_STRIKES_TO_MAX_FLOOR]: 2,
      }),
    },
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): CredibilityService {
  return new CredibilityService(
    deps.credibility as never,
    deps.reservations as never,
    deps.settings as never,
  );
}

describe('CredibilityService', () => {
  afterEach(() => jest.useRealTimers());

  describe('getMinDepositBp', () => {
    it('is zero for a client with no record at all', async () => {
      const deps = makeDeps();
      await expect(makeService(deps).getMinDepositBp('c1')).resolves.toBe(0);
    });

    it('returns the stored floor when one exists', async () => {
      const deps = makeDeps();
      deps.credibility.findByClient.mockResolvedValue({
        effectiveMinDepositBp: 10_000,
      });
      await expect(makeService(deps).getMinDepositBp('c1')).resolves.toBe(
        10_000,
      );
    });
  });

  describe('recalculate', () => {
    it('counts only outcomes inside the configured rolling window', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-06-01T00:00:00Z'));
      const deps = makeDeps();
      await makeService(deps).recalculate('c1');

      const [clientId, since] = deps.reservations.countOutcomesForClient.mock
        .calls[0] as [string, Date];
      expect(clientId).toBe('c1');
      // 90 days before 2026-06-01.
      expect(since.toISOString()).toBe('2026-03-03T00:00:00.000Z');
    });

    it('honours a changed window setting rather than a hard-coded 90 days', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-06-01T00:00:00Z'));
      const deps = makeDeps();
      deps.settings.getSnapshot.mockResolvedValue({
        [PlatformSettingKey.NO_SHOW_WINDOW_DAYS]: 30,
        [PlatformSettingKey.NO_SHOW_STRIKES_TO_MAX_FLOOR]: 2,
      });
      await makeService(deps).recalculate('c1');

      const [, since] = deps.reservations.countOutcomesForClient.mock
        .calls[0] as [string, Date];
      expect(since.toISOString()).toBe('2026-05-02T00:00:00.000Z');
    });

    it('persists the assessed tier and floor', async () => {
      const deps = makeDeps();
      deps.reservations.countOutcomesForClient.mockResolvedValue({
        noShow: 2,
        lateCancel: 1,
        completed: 4,
      });
      await makeService(deps).recalculate('c1');

      expect(deps.credibility.upsert).toHaveBeenCalledWith(
        'c1',
        {
          tier: CredibilityTier.RESTRICTED,
          noShowCount: 2,
          lateCancelCount: 1,
          completedCount: 4,
          effectiveMinDepositBp: 10_000,
        },
        undefined,
      );
    });

    it('recomputes downward when strikes age out of the window', async () => {
      // The whole reason counts are derived rather than incremented: an
      // incrementing counter could never walk a client back to WATCH.
      const deps = makeDeps();
      deps.reservations.countOutcomesForClient.mockResolvedValue({
        noShow: 1,
        lateCancel: 0,
        completed: 3,
      });
      await makeService(deps).recalculate('c1');

      expect(deps.credibility.upsert).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({
          tier: CredibilityTier.WATCH,
          effectiveMinDepositBp: 0,
        }),
        undefined,
      );
    });

    it('passes the caller’s transaction down so the write joins the outcome', async () => {
      const deps = makeDeps();
      const em = { marker: true };
      await makeService(deps).recalculate('c1', em as never);

      expect(deps.reservations.countOutcomesForClient).toHaveBeenCalledWith(
        'c1',
        expect.any(Date),
        em,
      );
      expect(deps.credibility.upsert).toHaveBeenCalledWith(
        'c1',
        expect.anything(),
        em,
      );
    });
  });

  describe('recalculateStale', () => {
    it('refreshes each stale record and reports how many it touched', async () => {
      const deps = makeDeps();
      deps.credibility.findStale.mockResolvedValue([
        { clientId: 'c1' },
        { clientId: 'c2' },
      ]);
      await expect(makeService(deps).recalculateStale(50)).resolves.toBe(2);
      expect(deps.reservations.countOutcomesForClient).toHaveBeenCalledTimes(2);
    });
  });

  describe('getOwnRecord', () => {
    const DAY = 24 * 3_600_000;

    it('answers a clean record for a client who has none', async () => {
      const deps = makeDeps();
      // Not a 404. Everyone has a standing, and "you have no strikes" is the
      // answer most clients need to hear.
      await expect(makeService(deps).getOwnRecord('c1')).resolves.toEqual({
        tier: CredibilityTier.NEW,
        minDepositBp: 0,
        noShowCount: 0,
        lateCancelCount: 0,
        completedCount: 0,
        windowDays: 90,
        strikesToMaxFloor: 2,
        restoresAt: null,
      });
    });

    it('reports the STORED floor, not a freshly recomputed one', async () => {
      const deps = makeDeps();
      deps.credibility.findByClient.mockResolvedValue({
        tier: CredibilityTier.RESTRICTED,
        noShowCount: 2,
        lateCancelCount: 0,
        completedCount: 5,
        effectiveMinDepositBp: 10_000,
      });
      // History that would recompute to a CLEAN record. The client must be
      // shown what they are CHARGED against — the stored row — or the screen
      // explaining the price contradicts the price.
      deps.reservations.countOutcomesForClient.mockResolvedValue({
        noShow: 0,
        lateCancel: 0,
        completed: 5,
      });

      const result = await makeService(deps).getOwnRecord('c1');

      expect(result.minDepositBp).toBe(10_000);
      expect(result.noShowCount).toBe(2);
      expect(deps.reservations.countOutcomesForClient).not.toHaveBeenCalled();
    });

    it('dates the oldest strike out one full window from when it happened', async () => {
      const deps = makeDeps();
      deps.credibility.findByClient.mockResolvedValue({
        tier: CredibilityTier.WATCH,
        noShowCount: 1,
        lateCancelCount: 0,
        completedCount: 0,
        effectiveMinDepositBp: 0,
      });
      const struckAt = new Date('2026-06-01T10:00:00.000Z');
      deps.reservations.findOldestStrikeAt.mockResolvedValue(struckAt);

      const result = await makeService(deps).getOwnRecord('c1');

      expect(result.restoresAt).toBe(
        new Date(struckAt.getTime() + 90 * DAY).toISOString(),
      );
    });

    it('does not look up an expiry for a client with nothing to age out', async () => {
      const deps = makeDeps();
      deps.credibility.findByClient.mockResolvedValue({
        tier: CredibilityTier.GOOD,
        noShowCount: 0,
        lateCancelCount: 0,
        completedCount: 9,
        effectiveMinDepositBp: 0,
      });

      const result = await makeService(deps).getOwnRecord('c1');

      expect(result.restoresAt).toBeNull();
      expect(deps.reservations.findOldestStrikeAt).not.toHaveBeenCalled();
    });

    it('reports no expiry when the strike count and the history disagree', async () => {
      // The stored count says there is a strike; the lookup finds none in the
      // window. Rather than inventing a date, say nothing — a wrong date is a
      // promise the platform will break on a day the client is watching for.
      const deps = makeDeps();
      deps.credibility.findByClient.mockResolvedValue({
        tier: CredibilityTier.WATCH,
        noShowCount: 1,
        lateCancelCount: 0,
        completedCount: 0,
        effectiveMinDepositBp: 0,
      });
      deps.reservations.findOldestStrikeAt.mockResolvedValue(null);

      await expect(
        makeService(deps).getOwnRecord('c1'),
      ).resolves.toMatchObject({ restoresAt: null });
    });

    it('counts a penalised late cancellation as something that ages out', async () => {
      const deps = makeDeps();
      deps.credibility.findByClient.mockResolvedValue({
        tier: CredibilityTier.GOOD,
        noShowCount: 0,
        lateCancelCount: 1,
        completedCount: 3,
        effectiveMinDepositBp: 0,
      });
      deps.reservations.findOldestStrikeAt.mockResolvedValue(
        new Date('2026-07-01T00:00:00.000Z'),
      );

      const result = await makeService(deps).getOwnRecord('c1');

      expect(deps.reservations.findOldestStrikeAt).toHaveBeenCalled();
      expect(result.restoresAt).not.toBeNull();
    });
  });
});