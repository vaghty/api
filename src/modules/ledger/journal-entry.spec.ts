import {
  accountTypeOf,
  allowsNegativeBalance,
  findJournalEntryProblem,
  JournalEntry,
  JournalLeg,
  legIdentity,
  legsInLockOrder,
  naturalDelta,
} from './journal-entry';
import {
  LedgerAccountKind,
  LedgerAccountType,
  LedgerOwnerType,
} from '../../common/enums';

function leg(overrides: Partial<JournalLeg> = {}): JournalLeg {
  return {
    kind: LedgerAccountKind.CASH_VANDAR,
    ownerType: LedgerOwnerType.PLATFORM,
    ownerId: null,
    amountRial: 1_000,
    ...overrides,
  };
}

function entry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    kind: 'booking_capture',
    idempotencyKey: 'capture:payment-1',
    legs: [
      leg({ amountRial: 1_000 }),
      leg({
        kind: LedgerAccountKind.ESCROW,
        ownerType: LedgerOwnerType.RESERVATION,
        ownerId: 'res-1',
        amountRial: -1_000,
      }),
    ],
    ...overrides,
  };
}

describe('journal-entry', () => {
  describe('accountTypeOf', () => {
    it('classifies every account kind', () => {
      // Exhaustive: a new kind without a classification would surface here
      // rather than as a silently mis-signed balance.
      for (const kind of Object.values(LedgerAccountKind)) {
        expect(Object.values(LedgerAccountType)).toContain(accountTypeOf(kind));
      }
    });

    it('treats cash as an asset and wallets/escrow as liabilities', () => {
      expect(accountTypeOf(LedgerAccountKind.CASH_VANDAR)).toBe(
        LedgerAccountType.ASSET,
      );
      expect(accountTypeOf(LedgerAccountKind.CASH_IN_TRANSIT)).toBe(
        LedgerAccountType.ASSET,
      );
      expect(accountTypeOf(LedgerAccountKind.CLIENT_WALLET)).toBe(
        LedgerAccountType.LIABILITY,
      );
      expect(accountTypeOf(LedgerAccountKind.PROVIDER_WALLET)).toBe(
        LedgerAccountType.LIABILITY,
      );
      expect(accountTypeOf(LedgerAccountKind.ESCROW)).toBe(
        LedgerAccountType.LIABILITY,
      );
    });

    it('treats platform earnings as revenue and gateway costs as expenses', () => {
      expect(accountTypeOf(LedgerAccountKind.REVENUE_GUARANTEE_FEE)).toBe(
        LedgerAccountType.REVENUE,
      );
      expect(accountTypeOf(LedgerAccountKind.REVENUE_COMMISSION)).toBe(
        LedgerAccountType.REVENUE,
      );
      expect(accountTypeOf(LedgerAccountKind.REVENUE_INSTANT_SETTLEMENT)).toBe(
        LedgerAccountType.REVENUE,
      );
      expect(accountTypeOf(LedgerAccountKind.REVENUE_SUBSCRIPTION)).toBe(
        LedgerAccountType.REVENUE,
      );
      expect(accountTypeOf(LedgerAccountKind.REVENUE_VISIBILITY)).toBe(
        LedgerAccountType.REVENUE,
      );
      expect(accountTypeOf(LedgerAccountKind.EXPENSE_GATEWAY_WAGE)).toBe(
        LedgerAccountType.EXPENSE,
      );
      expect(accountTypeOf(LedgerAccountKind.EXPENSE_SETTLEMENT_WAGE)).toBe(
        LedgerAccountType.EXPENSE,
      );
      expect(accountTypeOf(LedgerAccountKind.EXPENSE_COMPENSATION)).toBe(
        LedgerAccountType.EXPENSE,
      );
    });
  });

  describe('allowsNegativeBalance', () => {
    it('permits only provider wallets to go negative', () => {
      expect(allowsNegativeBalance(LedgerAccountKind.PROVIDER_WALLET)).toBe(
        true,
      );
      for (const kind of Object.values(LedgerAccountKind)) {
        if (kind !== LedgerAccountKind.PROVIDER_WALLET) {
          expect(allowsNegativeBalance(kind)).toBe(false);
        }
      }
    });

    it('never lets a client wallet go negative — a client cannot owe Vaghty', () => {
      expect(allowsNegativeBalance(LedgerAccountKind.CLIENT_WALLET)).toBe(
        false,
      );
    });
  });

  describe('naturalDelta', () => {
    it('leaves debit-normal accounts unflipped: a debit grows cash', () => {
      expect(naturalDelta(LedgerAccountKind.CASH_VANDAR, 5_000)).toBe(5_000);
      expect(naturalDelta(LedgerAccountKind.EXPENSE_GATEWAY_WAGE, 700)).toBe(
        700,
      );
    });

    it('flips credit-normal accounts: a credit grows a wallet', () => {
      expect(naturalDelta(LedgerAccountKind.CLIENT_WALLET, -5_000)).toBe(5_000);
      expect(naturalDelta(LedgerAccountKind.ESCROW, -2_500_000)).toBe(
        2_500_000,
      );
      expect(naturalDelta(LedgerAccountKind.REVENUE_COMMISSION, -500_000)).toBe(
        500_000,
      );
    });

    it('flips credit-normal accounts downward too: a debit shrinks a wallet', () => {
      expect(naturalDelta(LedgerAccountKind.CLIENT_WALLET, 5_000)).toBe(-5_000);
    });

    it('round-trips: the natural deltas of a balanced entry across one account net out', () => {
      const credited = naturalDelta(LedgerAccountKind.ESCROW, -1_000);
      const debited = naturalDelta(LedgerAccountKind.ESCROW, 1_000);
      expect(credited + debited).toBe(0);
    });
  });

  describe('legIdentity', () => {
    it('includes owner id when present', () => {
      expect(
        legIdentity(
          leg({
            kind: LedgerAccountKind.CLIENT_WALLET,
            ownerType: LedgerOwnerType.CLIENT,
            ownerId: 'client-1',
          }),
        ),
      ).toBe('client_wallet:client:client-1');
    });

    it('renders a platform singleton with an empty owner segment', () => {
      expect(legIdentity(leg())).toBe('cash_vandar:platform:');
    });
  });

  describe('findJournalEntryProblem', () => {
    it('accepts a balanced two-leg entry', () => {
      expect(findJournalEntryProblem(entry())).toBeNull();
    });

    it('accepts a balanced multi-leg entry', () => {
      const problem = findJournalEntryProblem(
        entry({
          legs: [
            leg({ amountRial: 2_650_000 }),
            leg({
              kind: LedgerAccountKind.ESCROW,
              ownerType: LedgerOwnerType.RESERVATION,
              ownerId: 'res-1',
              amountRial: -2_500_000,
            }),
            leg({
              kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
              amountRial: -150_000,
            }),
          ],
        }),
      );
      expect(problem).toBeNull();
    });

    it('rejects a missing idempotency key', () => {
      expect(
        findJournalEntryProblem(entry({ idempotencyKey: '' })),
      ).toMatchObject({
        reason: 'missing_idempotency_key',
      });
    });

    it('rejects a whitespace-only idempotency key', () => {
      expect(
        findJournalEntryProblem(entry({ idempotencyKey: '   ' })),
      ).toMatchObject({
        reason: 'missing_idempotency_key',
      });
    });

    it('rejects a single-leg entry — double-entry needs two sides', () => {
      expect(
        findJournalEntryProblem(entry({ legs: [leg({ amountRial: 0 })] })),
      ).toMatchObject({ reason: 'too_few_legs' });
    });

    it('rejects an empty entry', () => {
      expect(findJournalEntryProblem(entry({ legs: [] }))).toMatchObject({
        reason: 'too_few_legs',
      });
    });

    it('rejects a non-integer amount — Rial is always whole', () => {
      expect(
        findJournalEntryProblem(
          entry({
            legs: [
              leg({ amountRial: 100.5 }),
              leg({ kind: LedgerAccountKind.ESCROW, amountRial: -100.5 }),
            ],
          }),
        ),
      ).toMatchObject({ reason: 'non_integer_amount' });
    });

    it('rejects a zero-amount leg', () => {
      expect(
        findJournalEntryProblem(
          entry({
            legs: [
              leg({ amountRial: 0 }),
              leg({ kind: LedgerAccountKind.ESCROW, amountRial: 0 }),
            ],
          }),
        ),
      ).toMatchObject({ reason: 'zero_amount_leg' });
    });

    it('rejects two legs against the same account', () => {
      // Each leg issues its own balance UPDATE; the second would read a value
      // the first already changed. Callers must net them first.
      expect(
        findJournalEntryProblem(
          entry({
            legs: [leg({ amountRial: 1_000 }), leg({ amountRial: -1_000 })],
          }),
        ),
      ).toMatchObject({ reason: 'duplicate_account' });
    });

    it('rejects an unbalanced entry and reports the discrepancy', () => {
      const problem = findJournalEntryProblem(
        entry({
          legs: [
            leg({ amountRial: 1_000 }),
            leg({ kind: LedgerAccountKind.ESCROW, amountRial: -900 }),
          ],
        }),
      );
      expect(problem).toMatchObject({ reason: 'unbalanced' });
      expect(problem?.detail).toContain('100');
    });
  });

  describe('legsInLockOrder', () => {
    it('sorts legs by account identity so concurrent entries cannot deadlock', () => {
      const ordered = legsInLockOrder(
        entry({
          legs: [
            leg({ kind: LedgerAccountKind.REVENUE_COMMISSION, amountRial: -1 }),
            leg({ kind: LedgerAccountKind.CASH_VANDAR, amountRial: 2 }),
            leg({
              kind: LedgerAccountKind.CLIENT_WALLET,
              ownerType: LedgerOwnerType.CLIENT,
              ownerId: 'client-1',
              amountRial: -1,
            }),
          ],
        }),
      );
      expect(ordered.map(legIdentity)).toEqual([
        'cash_vandar:platform:',
        'client_wallet:client:client-1',
        'revenue_commission:platform:',
      ]);
    });

    it('is deterministic regardless of the order legs were supplied in', () => {
      const legs = [
        leg({
          kind: LedgerAccountKind.ESCROW,
          ownerType: LedgerOwnerType.RESERVATION,
          ownerId: 'b',
          amountRial: -1,
        }),
        leg({
          kind: LedgerAccountKind.ESCROW,
          ownerType: LedgerOwnerType.RESERVATION,
          ownerId: 'a',
          amountRial: 1,
        }),
      ];
      const forward = legsInLockOrder(entry({ legs })).map(legIdentity);
      const reversed = legsInLockOrder(
        entry({ legs: [...legs].reverse() }),
      ).map(legIdentity);
      expect(forward).toEqual(reversed);
    });

    it('does not mutate the original entry', () => {
      const original = entry();
      const before = original.legs.map(legIdentity);
      legsInLockOrder(original);
      expect(original.legs.map(legIdentity)).toEqual(before);
    });
  });
});
