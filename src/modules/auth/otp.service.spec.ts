import { OtpService } from './otp.service';
import { OtpPurpose } from '../../common/enums';
import { hashWithPepper } from '../../common/utils/crypto.util';

const CONFIG_VALUES: Record<string, number> = {
  'throttle.otpPerPhonePerHour': 5,
  'otp.length': 5,
  'otp.ttlSeconds': 120,
  'otp.maxAttempts': 5,
};

function makeConfig(overrides: Record<string, number> = {}) {
  const values = { ...CONFIG_VALUES, ...overrides };
  return { getOrThrow: jest.fn((key: string) => values[key]) } as never;
}

function makeRepo() {
  return {
    countRequestsSince: jest.fn().mockResolvedValue(0),
    invalidateActive: jest.fn(),
    insert: jest.fn(),
    findActive: jest.fn(),
    incrementAttempts: jest.fn(),
    markConsumed: jest.fn(),
  };
}

describe('OtpService', () => {
  const originalPepper = process.env.OTP_PEPPER;
  beforeAll(() => {
    process.env.OTP_PEPPER = 'test-otp-pepper-0123456789';
  });
  afterAll(() => {
    process.env.OTP_PEPPER = originalPepper;
  });

  describe('issue', () => {
    it('at or above the per-phone hourly cap -> OTP_RATE_LIMITED, no code minted', async () => {
      const repo = makeRepo();
      repo.countRequestsSince.mockResolvedValue(5);
      const service = new OtpService(repo as never, makeConfig());

      await expect(
        service.issue('+989120000001', OtpPurpose.CLIENT_LOGIN),
      ).rejects.toMatchObject({ code: 'OTP_RATE_LIMITED' });
      expect(repo.insert).not.toHaveBeenCalled();
    });

    it('under the cap: invalidates the previous active code, inserts a hashed new one, returns the plaintext once', async () => {
      const repo = makeRepo();
      const service = new OtpService(repo as never, makeConfig());

      const result = await service.issue('+989120000001', OtpPurpose.CLIENT_LOGIN);

      expect(repo.invalidateActive).toHaveBeenCalledWith('+989120000001', OtpPurpose.CLIENT_LOGIN);
      expect(result.code).toMatch(/^\d{5}$/);
      expect(result.expiresInSeconds).toBe(120);

      const insertedArg = repo.insert.mock.calls[0][0];
      expect(insertedArg.phone).toBe('+989120000001');
      expect(insertedArg.purpose).toBe(OtpPurpose.CLIENT_LOGIN);
      expect(insertedArg.codeHash).toBe(hashWithPepper(result.code));
      expect(insertedArg.codeHash).not.toBe(result.code); // never stored in the clear
    });
  });

  describe('verify', () => {
    it('no active code (expired, consumed, or never requested) -> OTP_EXPIRED', async () => {
      const repo = makeRepo();
      repo.findActive.mockResolvedValue(null);
      const service = new OtpService(repo as never, makeConfig());

      await expect(
        service.verify('+989120000001', OtpPurpose.CLIENT_LOGIN, '12345'),
      ).rejects.toMatchObject({ code: 'OTP_EXPIRED' });
    });

    it('exceeding max attempts burns the code and throws OTP_MAX_ATTEMPTS', async () => {
      const repo = makeRepo();
      repo.findActive.mockResolvedValue({ id: 'otp-1', codeHash: hashWithPepper('99999') });
      repo.incrementAttempts.mockResolvedValue(6); // > maxAttempts (5)
      const service = new OtpService(repo as never, makeConfig());

      await expect(
        service.verify('+989120000001', OtpPurpose.CLIENT_LOGIN, '00000'),
      ).rejects.toMatchObject({ code: 'OTP_MAX_ATTEMPTS' });
      expect(repo.markConsumed).toHaveBeenCalledWith('otp-1');
    });

    it('attempts counted BEFORE comparison: a wrong guess still increments even on eventual mismatch', async () => {
      const repo = makeRepo();
      repo.findActive.mockResolvedValue({ id: 'otp-1', codeHash: hashWithPepper('11111') });
      repo.incrementAttempts.mockResolvedValue(1);
      const service = new OtpService(repo as never, makeConfig());

      await expect(
        service.verify('+989120000001', OtpPurpose.CLIENT_LOGIN, '00000'),
      ).rejects.toMatchObject({ code: 'OTP_INVALID' });
      expect(repo.incrementAttempts).toHaveBeenCalledWith('otp-1');
      // A wrong guess within the attempt budget does NOT consume the code —
      // the user gets to try again.
      expect(repo.markConsumed).not.toHaveBeenCalled();
    });

    it('a correct code consumes it and resolves silently', async () => {
      const repo = makeRepo();
      repo.findActive.mockResolvedValue({ id: 'otp-1', codeHash: hashWithPepper('54321') });
      repo.incrementAttempts.mockResolvedValue(1);
      const service = new OtpService(repo as never, makeConfig());

      await expect(
        service.verify('+989120000001', OtpPurpose.CLIENT_LOGIN, '54321'),
      ).resolves.toBeUndefined();
      expect(repo.markConsumed).toHaveBeenCalledWith('otp-1');
    });

    it('exactly at maxAttempts (not over) still allows a correct-code verify', async () => {
      const repo = makeRepo();
      repo.findActive.mockResolvedValue({ id: 'otp-1', codeHash: hashWithPepper('54321') });
      repo.incrementAttempts.mockResolvedValue(5); // === maxAttempts, not >
      const service = new OtpService(repo as never, makeConfig());

      await expect(
        service.verify('+989120000001', OtpPurpose.CLIENT_LOGIN, '54321'),
      ).resolves.toBeUndefined();
    });
  });
});
