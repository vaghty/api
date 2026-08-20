import {
  applyBasisPoints,
  BASIS_POINTS_DENOMINATOR,
  clamp,
} from './basis-points.util';

describe('basis-points util', () => {
  describe('applyBasisPoints', () => {
    it('applies the platform’s real rates exactly', () => {
      // 3% guarantee fee on a 5,000,000 Rial service.
      expect(applyBasisPoints(5_000_000, 300)).toBe(150_000);
      // 10% commission on the same service.
      expect(applyBasisPoints(5_000_000, 1_000)).toBe(500_000);
      // 30% deposit floor.
      expect(applyBasisPoints(5_000_000, 3_000)).toBe(1_500_000);
    });

    it('returns the whole amount at 100% and nothing at 0%', () => {
      expect(applyBasisPoints(1_234_567, BASIS_POINTS_DENOMINATOR)).toBe(
        1_234_567,
      );
      expect(applyBasisPoints(1_234_567, 0)).toBe(0);
    });

    it('returns zero for a zero amount', () => {
      expect(applyBasisPoints(0, 300)).toBe(0);
    });

    it('rounds half up', () => {
      // 1 * 5000bp = 0.5 → 1
      expect(applyBasisPoints(1, 5_000)).toBe(1);
      // 1 * 4999bp = 0.4999 → 0
      expect(applyBasisPoints(1, 4_999)).toBe(0);
    });

    it('never returns a fractional Rial', () => {
      for (const amount of [333, 1_001, 7, 999_999]) {
        for (const bp of [1, 300, 1_000, 3_333, 9_999]) {
          expect(Number.isInteger(applyBasisPoints(amount, bp))).toBe(true);
        }
      }
    });

    it('rejects non-integer inputs rather than rounding them silently', () => {
      expect(() => applyBasisPoints(100.5, 300)).toThrow(/integers/);
      expect(() => applyBasisPoints(100, 300.5)).toThrow(/integers/);
    });

    it('rejects negative inputs', () => {
      expect(() => applyBasisPoints(-100, 300)).toThrow(/non-negative/);
      expect(() => applyBasisPoints(100, -300)).toThrow(/non-negative/);
    });

    it('refuses to lose precision instead of returning an off-by-one', () => {
      expect(() => applyBasisPoints(Number.MAX_SAFE_INTEGER, 10_000)).toThrow(
        /overflow/,
      );
    });

    it('handles the largest realistic Iranian booking without complaint', () => {
      // A 100,000,000 Rial (10M Toman) bridal package at 100%.
      expect(applyBasisPoints(100_000_000, 10_000)).toBe(100_000_000);
    });
  });

  describe('clamp', () => {
    it('passes a value already inside the range through untouched', () => {
      expect(clamp(50, 0, 100)).toBe(50);
    });

    it('raises a value below the minimum', () => {
      expect(clamp(-10, 0, 100)).toBe(0);
    });

    it('lowers a value above the maximum', () => {
      expect(clamp(150, 0, 100)).toBe(100);
    });

    it('returns the bound when the range is a single point', () => {
      expect(clamp(42, 7, 7)).toBe(7);
    });
  });
});
