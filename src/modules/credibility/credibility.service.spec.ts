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
});
