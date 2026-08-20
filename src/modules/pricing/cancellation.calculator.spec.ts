import {
  decideCancellation,
  CancellationInput,
} from './cancellation.calculator';

const SERVICE = 5_000_000;
/** 30% of the service — the penalty base for every tier. */
const FLOOR = 1_500_000;
const FEE = 150_000;
const START = new Date('2026-09-10T12:00:00Z');

function at(hoursBefore: number): Date {
  return new Date(START.getTime() - hoursBefore * 3_600_000);
}

function input(overrides: Partial<CancellationInput> = {}): CancellationInput {
  return {
    depositFloorRial: FLOOR,
    escrowedRial: 2_500_000,
    guaranteeFeeRial: FEE,
    startTime: START,
    now: at(72),
    farHours: 48,
    nearHours: 24,
    midPenaltyBp: 5_000,
    isNoShow: false,
    ...overrides,
  };
}

describe('cancellation calculator', () => {
  describe('the four tiers (§3.4)', () => {
    it('more than 48h out: free, everything back including the fee', () => {
      expect(decideCancellation(input({ now: at(72) }))).toEqual({
        tier: 'free',
        providerPenaltyRial: 0,
        clientRefundRial: 2_500_000,
        guaranteeFeeRefundRial: FEE,
      });
    });

    it('24–48h out: half the floor, fee consumed', () => {
      // The doc's example: 75,000 Toman on a 500,000 Toman service.
      expect(decideCancellation(input({ now: at(36) }))).toEqual({
        tier: 'partial',
        providerPenaltyRial: 750_000,
        clientRefundRial: 1_750_000,
        guaranteeFeeRefundRial: 0,
      });
    });

    it('under 24h: the whole floor, fee consumed', () => {
      expect(decideCancellation(input({ now: at(12) }))).toEqual({
        tier: 'full',
        providerPenaltyRial: FLOOR,
        clientRefundRial: 1_000_000,
        guaranteeFeeRefundRial: 0,
      });
    });

    it('no-show: the whole floor, regardless of the clock', () => {
      const outcome = decideCancellation(
        input({ now: at(999), isNoShow: true }),
      );
      expect(outcome.tier).toBe('no_show');
      expect(outcome.providerPenaltyRial).toBe(FLOOR);
      expect(outcome.guaranteeFeeRefundRial).toBe(0);
    });
  });

  describe('tier boundaries', () => {
    it('treats exactly 48h as the middle tier, not free', () => {
      expect(decideCancellation(input({ now: at(48) })).tier).toBe('partial');
    });

    it('treats a moment past 48h as free', () => {
      expect(
        decideCancellation(input({ now: new Date(at(48).getTime() - 1) })).tier,
      ).toBe('free');
    });

    it('treats exactly 24h as the middle tier, not full', () => {
      expect(decideCancellation(input({ now: at(24) })).tier).toBe('partial');
    });

    it('treats a moment past 24h as full', () => {
      expect(
        decideCancellation(input({ now: new Date(at(24).getTime() + 1) })).tier,
      ).toBe('full');
    });

    it('treats a cancellation after the start time as full', () => {
      expect(decideCancellation(input({ now: at(-1) })).tier).toBe('full');
    });
  });

  describe('the golden rule: everything above the floor always comes back', () => {
    it('refunds the excess in full even on the harshest tier', () => {
      // Client paid 100% but the penalty is still only the 30% floor.
      const outcome = decideCancellation(
        input({ escrowedRial: SERVICE, now: at(1) }),
      );
      expect(outcome.providerPenaltyRial).toBe(FLOOR);
      expect(outcome.clientRefundRial).toBe(SERVICE - FLOOR);
    });

    it('costs a full prepayer exactly 15% when cancelling at 30 hours', () => {
      // §3.3's worked comparison: the old policy charged 50%, this one 15%.
      const outcome = decideCancellation(
        input({ escrowedRial: SERVICE, now: at(30) }),
      );
      expect(outcome.providerPenaltyRial / SERVICE).toBeCloseTo(0.15, 10);
    });

    it('charges a floor-payer and a full-payer the same absolute penalty', () => {
      const minimal = decideCancellation(
        input({ escrowedRial: FLOOR, now: at(1) }),
      );
      const maximal = decideCancellation(
        input({ escrowedRial: SERVICE, now: at(1) }),
      );
      expect(minimal.providerPenaltyRial).toBe(maximal.providerPenaltyRial);
    });
  });

  describe('self-tuning protection', () => {
    it('gives a 70% bridal floor a 70% late-cancellation penalty', () => {
      // §3.4: a salon buys more protection by raising its own floor, with no
      // separate rule needed.
      const bridalFloor = 3_500_000;
      const outcome = decideCancellation(
        input({
          depositFloorRial: bridalFloor,
          escrowedRial: bridalFloor,
          now: at(12),
        }),
      );
      expect(outcome.providerPenaltyRial).toBe(bridalFloor);
      expect(outcome.providerPenaltyRial / SERVICE).toBeCloseTo(0.7, 10);
    });
  });

  describe('safety clamps', () => {
    it('never promises the provider more than was actually collected', () => {
      const outcome = decideCancellation(
        input({ escrowedRial: 500_000, now: at(1) }),
      );
      expect(outcome.providerPenaltyRial).toBe(500_000);
      expect(outcome.clientRefundRial).toBe(0);
    });

    it('never returns a negative refund', () => {
      for (const hours of [72, 36, 12, -5]) {
        const outcome = decideCancellation(
          input({ escrowedRial: 100_000, now: at(hours) }),
        );
        expect(outcome.clientRefundRial).toBeGreaterThanOrEqual(0);
        expect(outcome.providerPenaltyRial).toBeGreaterThanOrEqual(0);
      }
    });

    it('always splits the escrowed amount exactly, with nothing lost', () => {
      for (const hours of [72, 48, 36, 24, 12, 0]) {
        const outcome = decideCancellation(input({ now: at(hours) }));
        expect(outcome.providerPenaltyRial + outcome.clientRefundRial).toBe(
          2_500_000,
        );
      }
    });
  });

  describe('configurability', () => {
    it('honours admin-changed windows in both directions', () => {
      // At the default 48h window, cancelling 60h out is free...
      expect(decideCancellation(input({ now: at(60) })).tier).toBe('free');
      // ...and widening the window to 72h makes that same cancellation cost.
      expect(
        decideCancellation(input({ now: at(60), farHours: 72 })).tier,
      ).toBe('partial');
    });

    it('honours an admin-changed middle penalty', () => {
      expect(
        decideCancellation(input({ now: at(36), midPenaltyBp: 2_500 }))
          .providerPenaltyRial,
      ).toBe(375_000);
    });
  });
});
