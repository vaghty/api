import {
  planSettlement,
  SettlementInput,
  SettlementOutcome,
} from './settlement.calculator';
import { decideCancellation } from './cancellation.calculator';
import { findJournalEntryProblem, legIdentity } from '../ledger/journal-entry';
import { LedgerAccountKind, LedgerTransactionKind } from '../../common/enums';

const SERVICE = 5_000_000;
const FLOOR = 1_500_000;
const DEPOSIT = 2_500_000;
const FEE = 150_000;
const COMMISSION = 500_000;
const START = new Date('2026-09-10T12:00:00Z');

function at(hoursBefore: number): Date {
  return new Date(START.getTime() - hoursBefore * 3_600_000);
}

function input(overrides: Partial<SettlementInput> = {}): SettlementInput {
  return {
    reservationId: 'res-1',
    clientId: 'client-1',
    providerId: 'prov-1',
    outcome: 'completed',
    escrowedRial: DEPOSIT,
    guaranteeFeeRial: FEE,
    commissionRial: COMMISSION,
    compensationRial: 0,
    ...overrides,
  };
}

/** Sum a plan's legs — must always be exactly zero. */
function legSum(plan: ReturnType<typeof planSettlement>): number {
  return (plan.entry?.legs ?? []).reduce(
    (total, leg) => total + leg.amountRial,
    0,
  );
}

function amountFor(
  plan: ReturnType<typeof planSettlement>,
  kind: LedgerAccountKind,
): number {
  return (plan.entry?.legs ?? [])
    .filter((leg) => leg.kind === kind)
    .reduce((total, leg) => total + leg.amountRial, 0);
}

const ALL_OUTCOMES: SettlementOutcome[] = [
  'completed',
  'no_show_client',
  'client_cancel',
  'provider_cancel',
  'no_show_provider',
  'dispute_overturned',
];

function cancellationAt(hoursBefore: number, escrowedRial = DEPOSIT) {
  return decideCancellation({
    depositFloorRial: FLOOR,
    escrowedRial,
    guaranteeFeeRial: FEE,
    startTime: START,
    now: at(hoursBefore),
    farHours: 48,
    nearHours: 24,
    midPenaltyBp: 5_000,
    isNoShow: false,
  });
}

describe('settlement calculator', () => {
  describe('the revenue document’s worked example (§1.2)', () => {
    it('splits a completed 500,000 Toman booking exactly as documented', () => {
      // Client deposited 50% (250,000 T) plus a 15,000 T guarantee fee.
      // Salon receives 200,000 T; Vaghty keeps 50,000 T commission.
      const plan = planSettlement(input());

      expect(plan.providerPayableRial).toBe(2_000_000);
      expect(plan.platformCommissionRial).toBe(500_000);
      expect(plan.clientRefundRial).toBe(0);
      expect(legSum(plan)).toBe(0);
    });

    it('earns Vaghty 65,000 Toman on that first booking', () => {
      // Guarantee fee (recognised at capture) plus commission (recognised here).
      const plan = planSettlement(input());
      expect(FEE + plan.platformCommissionRial).toBe(650_000);
    });

    it('earns only the 15,000 Toman fee on the client’s next booking', () => {
      const plan = planSettlement(input({ commissionRial: 0 }));
      expect(plan.platformCommissionRial).toBe(0);
      expect(FEE + plan.platformCommissionRial).toBe(150_000);
      expect(plan.providerPayableRial).toBe(DEPOSIT);
    });
  });

  describe('completed and client no-show', () => {
    it('pays a client no-show exactly like a completed visit', () => {
      const completed = planSettlement(input({ outcome: 'completed' }));
      const noShow = planSettlement(input({ outcome: 'no_show_client' }));

      expect(noShow.providerPayableRial).toBe(completed.providerPayableRial);
      expect(noShow.platformCommissionRial).toBe(
        completed.platformCommissionRial,
      );
      expect(noShow.clientRefundRial).toBe(0);
    });

    it('drains escrow completely', () => {
      const plan = planSettlement(input());
      expect(amountFor(plan, LedgerAccountKind.ESCROW)).toBe(DEPOSIT);
    });

    it('releases the remainder too when it was settled online', () => {
      const plan = planSettlement(input({ escrowedRial: SERVICE }));
      expect(plan.providerPayableRial).toBe(SERVICE - COMMISSION);
      expect(legSum(plan)).toBe(0);
    });

    it('records an escrow release', () => {
      expect(planSettlement(input()).entry?.kind).toBe(
        LedgerTransactionKind.ESCROW_RELEASE,
      );
    });

    it('never pays a commission larger than what is held', () => {
      // Defensive: only reachable if an admin sets the commission rate above
      // the deposit floor, which the settings coherence rule forbids.
      const plan = planSettlement(
        input({ escrowedRial: 100_000, commissionRial: 500_000 }),
      );
      expect(plan.platformCommissionRial).toBe(100_000);
      expect(plan.providerPayableRial).toBe(0);
      expect(legSum(plan)).toBe(0);
    });
  });

  describe('client cancellation', () => {
    it('returns everything, fee included, when cancelled early', () => {
      const plan = planSettlement(
        input({ outcome: 'client_cancel', cancellation: cancellationAt(72) }),
      );
      expect(plan.clientRefundRial).toBe(DEPOSIT + FEE);
      expect(plan.providerPayableRial).toBe(0);
      expect(plan.guaranteeFeeRefundRial).toBe(FEE);
      expect(legSum(plan)).toBe(0);
    });

    it('nets the escrow and fee refunds into a single client-wallet leg', () => {
      // Two legs against one account would issue two balance updates, the
      // second reading a value the first had already changed.
      const plan = planSettlement(
        input({ outcome: 'client_cancel', cancellation: cancellationAt(72) }),
      );
      const walletLegs = (plan.entry?.legs ?? []).filter(
        (leg) => leg.kind === LedgerAccountKind.CLIENT_WALLET,
      );
      expect(walletLegs).toHaveLength(1);
      expect(walletLegs[0].amountRial).toBe(-(DEPOSIT + FEE));
    });

    it('splits at the middle tier and consumes the fee', () => {
      const plan = planSettlement(
        input({ outcome: 'client_cancel', cancellation: cancellationAt(36) }),
      );
      expect(plan.providerPayableRial).toBe(750_000);
      expect(plan.clientRefundRial).toBe(DEPOSIT - 750_000);
      expect(plan.guaranteeFeeRefundRial).toBe(0);
      expect(legSum(plan)).toBe(0);
    });

    it('forfeits the whole floor inside 24 hours', () => {
      const plan = planSettlement(
        input({ outcome: 'client_cancel', cancellation: cancellationAt(12) }),
      );
      expect(plan.providerPayableRial).toBe(FLOOR);
      expect(plan.clientRefundRial).toBe(DEPOSIT - FLOOR);
      expect(legSum(plan)).toBe(0);
    });

    it('takes no commission on a cancellation penalty', () => {
      const plan = planSettlement(
        input({ outcome: 'client_cancel', cancellation: cancellationAt(12) }),
      );
      expect(plan.platformCommissionRial).toBe(0);
    });

    it('refuses to plan a cancellation without a tier decision', () => {
      expect(() => planSettlement(input({ outcome: 'client_cancel' }))).toThrow(
        /requires a cancellation outcome/,
      );
    });
  });

  describe('provider fault', () => {
    it.each([
      'provider_cancel',
      'no_show_provider',
      'dispute_overturned',
    ] as const)('makes the client whole on %s', (outcome) => {
      const plan = planSettlement(input({ outcome }));
      expect(plan.clientRefundRial).toBe(DEPOSIT + FEE);
      expect(plan.providerPayableRial).toBe(0);
      expect(plan.guaranteeFeeRefundRial).toBe(FEE);
      expect(legSum(plan)).toBe(0);
    });

    it('charges the compensation to the provider, not to Vaghty', () => {
      // §4.1: if a salon could cancel for free the guarantee would be a lie.
      const plan = planSettlement(
        input({ outcome: 'provider_cancel', compensationRial: 500_000 }),
      );
      expect(plan.compensationRial).toBe(500_000);
      // Positive on a liability account = the provider's balance goes DOWN.
      expect(amountFor(plan, LedgerAccountKind.PROVIDER_WALLET)).toBe(500_000);
      expect(plan.clientRefundRial).toBe(DEPOSIT + FEE + 500_000);
      expect(legSum(plan)).toBe(0);
    });

    it('reverses the guarantee-fee revenue recognised at capture', () => {
      const plan = planSettlement(input({ outcome: 'no_show_provider' }));
      // Positive on a revenue account = revenue goes DOWN.
      expect(amountFor(plan, LedgerAccountKind.REVENUE_GUARANTEE_FEE)).toBe(
        FEE,
      );
    });

    it('records a provider-fault refund', () => {
      expect(
        planSettlement(input({ outcome: 'provider_cancel' })).entry?.kind,
      ).toBe(LedgerTransactionKind.PROVIDER_FAULT_REFUND);
    });
  });

  describe('degenerate cases', () => {
    it('produces no entry at all for a completed free booking', () => {
      const plan = planSettlement(
        input({ escrowedRial: 0, guaranteeFeeRial: 0, commissionRial: 0 }),
      );
      expect(plan.entry).toBeNull();
    });

    it('produces no entry for a provider cancellation that collected nothing', () => {
      const plan = planSettlement(
        input({
          outcome: 'provider_cancel',
          escrowedRial: 0,
          guaranteeFeeRial: 0,
          compensationRial: 0,
        }),
      );
      expect(plan.entry).toBeNull();
    });

    it('rejects an unknown outcome rather than settling silently', () => {
      expect(() =>
        planSettlement(input({ outcome: 'nonsense' as SettlementOutcome })),
      ).toThrow(/Unhandled settlement outcome/);
    });
  });

  describe('invariants across every outcome', () => {
    it('always produces a postable entry', () => {
      for (const outcome of ALL_OUTCOMES) {
        const plan = planSettlement(
          input({
            outcome,
            compensationRial: outcome === 'provider_cancel' ? 500_000 : 0,
            cancellation:
              outcome === 'client_cancel' ? cancellationAt(36) : undefined,
          }),
        );
        if (plan.entry) {
          expect(findJournalEntryProblem(plan.entry)).toBeNull();
        }
      }
    });

    it('always balances, across a wide sweep of amounts and timings', () => {
      const escrowAmounts = [0, 1, 100_000, DEPOSIT, SERVICE];
      const fees = [0, 1, FEE];
      const commissions = [0, 1, COMMISSION];
      const hours = [72, 48, 36, 24, 12, 0];

      for (const escrowedRial of escrowAmounts) {
        for (const guaranteeFeeRial of fees) {
          for (const commissionRial of commissions) {
            for (const outcome of ALL_OUTCOMES) {
              const plan = planSettlement(
                input({
                  outcome,
                  escrowedRial,
                  guaranteeFeeRial,
                  commissionRial,
                  cancellation:
                    outcome === 'client_cancel'
                      ? cancellationAt(
                          hours[escrowedRial % hours.length],
                          escrowedRial,
                        )
                      : undefined,
                }),
              );
              expect(legSum(plan)).toBe(0);
              if (plan.entry) {
                expect(findJournalEntryProblem(plan.entry)).toBeNull();
              }
            }
          }
        }
      }
    });

    it('never emits two legs against the same account', () => {
      for (const outcome of ALL_OUTCOMES) {
        const plan = planSettlement(
          input({
            outcome,
            compensationRial: 250_000,
            cancellation:
              outcome === 'client_cancel' ? cancellationAt(72) : undefined,
          }),
        );
        const identities = (plan.entry?.legs ?? []).map(legIdentity);
        expect(new Set(identities).size).toBe(identities.length);
      }
    });

    it('never emits a zero-amount leg', () => {
      for (const outcome of ALL_OUTCOMES) {
        const plan = planSettlement(
          input({
            outcome,
            commissionRial: 0,
            compensationRial: 0,
            cancellation:
              outcome === 'client_cancel' ? cancellationAt(72) : undefined,
          }),
        );
        for (const leg of plan.entry?.legs ?? []) {
          expect(leg.amountRial).not.toBe(0);
        }
      }
    });

    it('keys every outcome to one settlement per reservation', () => {
      for (const outcome of ALL_OUTCOMES) {
        const plan = planSettlement(
          input({
            outcome,
            cancellation:
              outcome === 'client_cancel' ? cancellationAt(72) : undefined,
          }),
        );
        expect(plan.entry?.idempotencyKey).toBe('settle:res-1');
      }
    });
  });
});
