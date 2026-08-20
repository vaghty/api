import { VandarTokenService } from './vandar-token.service';

/**
 * ioredis is mocked at module level, matching SlotLockService's own spec:
 * VandarTokenService builds its own `new Redis(url)` in the constructor, so
 * stubbing the instance afterwards would leave a real, open connection behind
 * and jest would never exit.
 */
jest.mock('ioredis', () => {
  return jest.fn().mockImplementation(() => ({
    set: jest.fn().mockResolvedValue('OK'),
    eval: jest.fn().mockResolvedValue(1),
    quit: jest.fn().mockResolvedValue('OK'),
  }));
});

const HOUR = 3_600_000;

function makeDeps(stored: Record<string, unknown> | null) {
  const credentials = {
    findByBusiness: jest.fn().mockResolvedValue(stored),
    seedIfAbsent: jest.fn().mockResolvedValue(true),
    rotate: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    getOrThrow: jest.fn((key: string) =>
      key === 'redis.url' ? 'redis://localhost:6379' : 'vaghty',
    ),
    get: jest.fn(),
  };
  return { credentials, config };
}

function credential(over: Record<string, unknown> = {}) {
  return {
    businessName: 'vaghty',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    accessTokenExpiresAt: new Date(Date.now() + 96 * HOUR),
    refreshTokenExpiresAt: new Date(Date.now() + 9 * 24 * HOUR),
    rotationCount: 0,
    ...over,
  };
}

/** These tests are about the refresh DECISION, not the distributed lock. */
function makeService(deps: ReturnType<typeof makeDeps>): VandarTokenService {
  return new VandarTokenService(
    deps.config as never,
    deps.credentials as never,
  );
}

describe('VandarTokenService freshness', () => {
  describe('ensureFresh', () => {
    it('does nothing while the access token is comfortably alive', async () => {
      const deps = makeDeps(credential());
      const result = await makeService(deps).ensureFresh();

      expect(result.outcome).toBe('not_due');
      expect(deps.credentials.rotate).not.toHaveBeenCalled();
    });

    it('reports failure instead of throwing when nothing is stored', async () => {
      // A throw here would kill the worker and poison the repeatable schedule.
      const deps = makeDeps(null);
      const result = await makeService(deps).ensureFresh();

      expect(result.outcome).toBe('failed');
      expect(result.healthy).toBe(false);
    });

    it('reports failure rather than throwing when the refresh token has lapsed', async () => {
      const deps = makeDeps(
        credential({
          accessTokenExpiresAt: new Date(Date.now() + HOUR),
          refreshTokenExpiresAt: new Date(Date.now() - HOUR),
        }),
      );
      const result = await makeService(deps).ensureFresh();

      expect(result.outcome).toBe('failed');
      expect(deps.credentials.rotate).not.toHaveBeenCalled();
    });
  });

  describe('getFreshness', () => {
    it('is healthy while the refresh token has more than a day left', async () => {
      const deps = makeDeps(credential());
      const freshness = await makeService(deps).getFreshness();

      expect(freshness.healthy).toBe(true);
      expect(freshness.rotationCount).toBe(0);
      expect(freshness.hoursUntilAccessExpiry).toBeGreaterThan(90);
    });

    it('turns unhealthy once the REFRESH token is within a day of death', async () => {
      // The access token can always be replaced while the refresh token
      // lives; once it does not, only a human can recover.
      const deps = makeDeps(
        credential({ refreshTokenExpiresAt: new Date(Date.now() + 12 * HOUR) }),
      );
      const freshness = await makeService(deps).getFreshness();

      expect(freshness.healthy).toBe(false);
    });

    it('stays healthy when the ACCESS token is nearly dead but refresh is fine', async () => {
      const deps = makeDeps(
        credential({ accessTokenExpiresAt: new Date(Date.now() + HOUR) }),
      );
      const freshness = await makeService(deps).getFreshness();

      expect(freshness.healthy).toBe(true);
    });

    it('reports unhealthy when there is no credential at all', async () => {
      const deps = makeDeps(null);
      await expect(makeService(deps).getFreshness()).resolves.toMatchObject({
        outcome: 'failed',
        healthy: false,
      });
    });
  });
});
