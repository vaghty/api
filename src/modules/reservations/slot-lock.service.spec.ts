import { SlotLockService } from './slot-lock.service';

/**
 * ioredis is mocked at module level rather than the constructed instance
 * being partially stubbed — SlotLockService builds its own `new Redis(url)`
 * internally, so the constructor itself has to return a controllable fake.
 */
jest.mock('ioredis', () => {
  return jest.fn().mockImplementation(() => ({
    set: jest.fn(),
    eval: jest.fn(),
    quit: jest.fn().mockResolvedValue('OK'),
  }));
});

function makeConfig(ttlSeconds = 600) {
  const values: Record<string, unknown> = {
    'redis.url': 'redis://localhost:6379',
    'hold.ttlSeconds': ttlSeconds,
  };
  return { getOrThrow: jest.fn((key: string) => values[key]) } as never;
}

describe('SlotLockService', () => {
  const providerId = 'provider-1';
  const startUtc = new Date('2026-08-10T09:00:00Z');

  describe('acquire', () => {
    it('returns true when the underlying SET NX succeeds ("OK")', async () => {
      const service = new SlotLockService(makeConfig());
      const redis = (service as unknown as { redis: { set: jest.Mock } }).redis;
      redis.set.mockResolvedValue('OK');

      const result = await service.acquire(providerId, startUtc, 'res-1');
      expect(result).toBe(true);
      expect(redis.set).toHaveBeenCalledWith(
        `slot:${providerId}:${startUtc.toISOString()}`,
        'res-1',
        'EX',
        600,
        'NX',
      );
    });

    it('returns false when the key already exists (SET NX returns null)', async () => {
      const service = new SlotLockService(makeConfig());
      const redis = (service as unknown as { redis: { set: jest.Mock } }).redis;
      redis.set.mockResolvedValue(null);

      const result = await service.acquire(providerId, startUtc, 'res-2');
      expect(result).toBe(false);
    });

    it('uses the configured hold.ttlSeconds as the EX value', async () => {
      const service = new SlotLockService(makeConfig(120));
      const redis = (service as unknown as { redis: { set: jest.Mock } }).redis;
      redis.set.mockResolvedValue('OK');

      await service.acquire(providerId, startUtc, 'res-3');
      expect(redis.set).toHaveBeenCalledWith(
        expect.any(String),
        'res-3',
        'EX',
        120,
        'NX',
      );
    });
  });

  describe('release', () => {
    it('runs the compare-and-delete Lua script with the key and owning reservationId', async () => {
      const service = new SlotLockService(makeConfig());
      const redis = (service as unknown as { redis: { eval: jest.Mock } })
        .redis;
      redis.eval.mockResolvedValue(1);

      await service.release(providerId, startUtc, 'res-1');
      expect(redis.eval).toHaveBeenCalledWith(
        expect.stringContaining('redis.call("GET", KEYS[1])'),
        1,
        `slot:${providerId}:${startUtc.toISOString()}`,
        'res-1',
      );
    });

    it('is a safe no-op (never throws) when the script returns 0 — key already gone or owned by someone else', async () => {
      const service = new SlotLockService(makeConfig());
      const redis = (service as unknown as { redis: { eval: jest.Mock } })
        .redis;
      redis.eval.mockResolvedValue(0);

      await expect(
        service.release(providerId, startUtc, 'res-1'),
      ).resolves.toBeUndefined();
    });
  });

  describe('onModuleDestroy', () => {
    it('closes the underlying Redis connection', async () => {
      const service = new SlotLockService(makeConfig());
      const redis = (service as unknown as { redis: { quit: jest.Mock } })
        .redis;

      await service.onModuleDestroy();
      expect(redis.quit).toHaveBeenCalled();
    });
  });
});
