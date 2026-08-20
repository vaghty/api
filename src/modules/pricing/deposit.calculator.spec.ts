import {
  assertDepositWithinBand,
  computeBlendedDepositFloor,
  computeDepositFloor,
  computeRemainder,
} from './deposit.calculator';
import { DomainException } from '../../common/exceptions/domain.exception';

/**
 * Returns the error code a call throws. Typed, unlike
 * `expect.objectContaining`, so the assertion is checked at compile time
 * rather than matched against `any`.
 */
function domainCodeOf(call: () => void): string {
  try {
    call();
  } catch (error) {
    return (error as DomainException).code;
  }
  throw new Error('expected the call to throw a DomainException');
}

/** 500,000 Toman — the worked example throughout the revenue document. */
const SERVICE = 5_000_000;

function floorFor(
  overrides: Partial<Parameters<typeof computeDepositFloor>[0]> = {},
) {
  return computeDepositFloor({
    servicePriceRial: SERVICE,
    serviceDepositFloorBp: 3_000,
    platformMinDepositFloorBp: 3_000,
    clientMinDepositFloorBp: 0,
    ...overrides,
  });
}

describe('deposit calculator', () => {
  describe('computeDepositFloor', () => {
    it('takes the strictest of the layers', () => {
      expect(floorFor().effectiveFloorBp).toBe(3_000);
      expect(floorFor().floorRial).toBe(1_500_000);
    });

    it('lets a provider demand more than the platform minimum', () => {
      // A bridal package at 70%, per §2.1's worked layering.
      const floor = floorFor({ serviceDepositFloorBp: 7_000 });
      expect(floor.effectiveFloorBp).toBe(7_000);
      expect(floor.floorRial).toBe(3_500_000);
    });

    it('never lets a provider go below the platform minimum', () => {
      const floor = floorFor({ serviceDepositFloorBp: 1_000 });
      expect(floor.effectiveFloorBp).toBe(3_000);
    });

    it('lets a client’s no-show history override both', () => {
      // Two no-shows in 90 days ⇒ 100% floor everywhere (§4.5).
      const floor = floorFor({ clientMinDepositFloorBp: 10_000 });
      expect(floor.effectiveFloorBp).toBe(10_000);
      expect(floor.floorRial).toBe(SERVICE);
    });

    it('keeps the provider’s higher floor when the client’s minimum is lower', () => {
      const floor = floorFor({
        serviceDepositFloorBp: 7_000,
        clientMinDepositFloorBp: 5_000,
      });
      expect(floor.effectiveFloorBp).toBe(7_000);
    });

    it('caps the deposit at the service price', () => {
      expect(floorFor().maxRial).toBe(SERVICE);
    });

    it('collapses to a zero band for a free booking', () => {
      const floor = floorFor({ servicePriceRial: 0 });
      expect(floor.floorRial).toBe(0);
      expect(floor.maxRial).toBe(0);
    });
  });

  describe('assertDepositWithinBand', () => {
    it('accepts a deposit exactly at the floor', () => {
      expect(() =>
        assertDepositWithinBand(1_500_000, floorFor()),
      ).not.toThrow();
    });

    it('accepts the client paying the whole price', () => {
      expect(() => assertDepositWithinBand(SERVICE, floorFor())).not.toThrow();
    });

    it('accepts anything in between — layer three is the client’s choice', () => {
      expect(() =>
        assertDepositWithinBand(2_500_000, floorFor()),
      ).not.toThrow();
    });

    it('rejects a deposit under the floor', () => {
      expect(
        domainCodeOf(() => assertDepositWithinBand(1_499_999, floorFor())),
      ).toBe('DEPOSIT_BELOW_FLOOR');
    });

    it('rejects prepaying more than the service costs', () => {
      expect(
        domainCodeOf(() => assertDepositWithinBand(SERVICE + 1, floorFor())),
      ).toBe('DEPOSIT_ABOVE_TOTAL');
    });

    it('rejects a fractional Rial', () => {
      expect(
        domainCodeOf(() => assertDepositWithinBand(2_500_000.5, floorFor())),
      ).toBe('DEPOSIT_BELOW_FLOOR');
    });

    it('accepts a zero deposit on a free booking', () => {
      expect(() =>
        assertDepositWithinBand(0, floorFor({ servicePriceRial: 0 })),
      ).not.toThrow();
    });
  });

  describe('computeRemainder', () => {
    it('is what is still owed at the chair', () => {
      expect(computeRemainder(SERVICE, 2_500_000)).toBe(2_500_000);
    });

    it('is zero when the client prepaid in full', () => {
      expect(computeRemainder(SERVICE, SERVICE)).toBe(0);
    });
  });
});

describe('computeBlendedDepositFloor', () => {
  it('blends per-service floors rather than taking the strictest', () => {
    // A 30% trim beside a 70% bridal package: charging 70% on the trim would
    // over-collect, charging 30% on the package would under-protect.
    const floor = computeBlendedDepositFloor(
      [
        { priceRial: 1_000_000, depositFloorBp: 3_000 },
        { priceRial: 9_000_000, depositFloorBp: 7_000 },
      ],
      3_000,
      0,
    );
    expect(floor.floorRial).toBe(300_000 + 6_300_000);
    expect(floor.maxRial).toBe(10_000_000);
    expect(floor.effectiveFloorBp).toBe(6_600);
  });

  it('matches the single-service result when there is only one service', () => {
    const blended = computeBlendedDepositFloor(
      [{ priceRial: SERVICE, depositFloorBp: 3_000 }],
      3_000,
      0,
    );
    expect(blended.floorRial).toBe(1_500_000);
    expect(blended.effectiveFloorBp).toBe(3_000);
  });

  it('raises a too-low blend to the platform minimum', () => {
    // Every service is below the platform floor, so the booking total governs.
    const floor = computeBlendedDepositFloor(
      [
        { priceRial: 1_000_000, depositFloorBp: 1_000 },
        { priceRial: 1_000_000, depositFloorBp: 1_000 },
      ],
      3_000,
      0,
    );
    expect(floor.floorRial).toBe(600_000);
    expect(floor.effectiveFloorBp).toBe(3_000);
  });

  it('lets a client credibility floor override the blend entirely', () => {
    const floor = computeBlendedDepositFloor(
      [{ priceRial: SERVICE, depositFloorBp: 3_000 }],
      3_000,
      10_000,
    );
    expect(floor.floorRial).toBe(SERVICE);
    expect(floor.effectiveFloorBp).toBe(10_000);
  });

  it('never demands more than the booking is worth', () => {
    const floor = computeBlendedDepositFloor(
      [{ priceRial: SERVICE, depositFloorBp: 10_000 }],
      10_000,
      10_000,
    );
    expect(floor.floorRial).toBeLessThanOrEqual(floor.maxRial);
  });

  it('collapses safely for a free booking', () => {
    const floor = computeBlendedDepositFloor(
      [{ priceRial: 0, depositFloorBp: 3_000 }],
      3_000,
      0,
    );
    expect(floor.floorRial).toBe(0);
    expect(floor.maxRial).toBe(0);
    // No price to take a share of, so the rate reported is the booking floor.
    expect(floor.effectiveFloorBp).toBe(3_000);
  });

  it('handles an empty line-item list without dividing by zero', () => {
    const floor = computeBlendedDepositFloor([], 3_000, 0);
    expect(floor).toEqual({
      effectiveFloorBp: 3_000,
      floorRial: 0,
      maxRial: 0,
    });
  });
});
