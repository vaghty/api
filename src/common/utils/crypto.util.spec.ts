import {
  constantTimeEquals,
  generateOtpCode,
  generateRefreshToken,
  hashWithPepper,
} from './crypto.util';

describe('crypto.util', () => {
  const ORIGINAL_PEPPER = process.env.OTP_PEPPER;

  beforeEach(() => {
    process.env.OTP_PEPPER = 'test-pepper-at-least-16-chars';
  });

  afterAll(() => {
    process.env.OTP_PEPPER = ORIGINAL_PEPPER;
  });

  describe('hashWithPepper', () => {
    it('is deterministic for the same value + pepper (stable across "restarts")', () => {
      expect(hashWithPepper('123456')).toBe(hashWithPepper('123456'));
    });

    it('produces a different hash when the pepper changes', () => {
      const withFirst = hashWithPepper('123456');
      process.env.OTP_PEPPER = 'a-completely-different-pepper';
      expect(hashWithPepper('123456')).not.toBe(withFirst);
    });

    it('produces a different hash for a different value', () => {
      expect(hashWithPepper('123456')).not.toBe(hashWithPepper('123457'));
    });

    it('emits lowercase hex of sha256 length (64 chars)', () => {
      expect(hashWithPepper('x')).toMatch(/^[0-9a-f]{64}$/);
    });

    it('throws loudly when the pepper is missing', () => {
      delete process.env.OTP_PEPPER;
      expect(() => hashWithPepper('123456')).toThrow(/OTP_PEPPER/);
    });
  });

  describe('generateOtpCode', () => {
    it('always returns exactly `length` digits, incl. leading zeros', () => {
      for (let i = 0; i < 2000; i++) {
        const code = generateOtpCode(5);
        expect(code).toMatch(/^\d{5}$/);
        expect(code).toHaveLength(5);
      }
    });

    it('varies across calls (not a constant)', () => {
      const codes = new Set(
        Array.from({ length: 50 }, () => generateOtpCode(6)),
      );
      expect(codes.size).toBeGreaterThan(1);
    });

    it('rejects a non-positive length', () => {
      expect(() => generateOtpCode(0)).toThrow();
    });
  });

  describe('constantTimeEquals', () => {
    it('is true for identical strings', () => {
      expect(constantTimeEquals('abc123', 'abc123')).toBe(true);
    });

    it('is false for different same-length strings', () => {
      expect(constantTimeEquals('abc123', 'abc124')).toBe(false);
    });

    it('is false (not a throw) for unequal lengths', () => {
      expect(constantTimeEquals('abc', 'abcdef')).toBe(false);
    });
  });

  describe('generateRefreshToken', () => {
    it('returns a base64url token', () => {
      expect(generateRefreshToken()).toMatch(/^[A-Za-z0-9_-]+$/);
    });

    it('is non-repeating across calls', () => {
      const tokens = new Set(
        Array.from({ length: 100 }, () => generateRefreshToken()),
      );
      expect(tokens.size).toBe(100);
    });
  });
});
