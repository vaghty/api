import {
  LedgerAccountKind,
  LedgerAccountType,
  LedgerOwnerType,
} from '../../common/enums';

/**
 * Pure journal-entry model and the sign rules every money movement obeys.
 * No I/O, no NestJS, no TypeORM — LedgerService is the only consumer, and the
 * pricing calculators are the only producers. Kept pure so the money rules
 * can be tested as data.
 *
 * ── THE SIGN CONVENTION (read this before touching anything below) ────────
 *
 * A posting's `amountRial` is an ACCOUNTING-signed amount:
 *
 *     positive = debit          negative = credit
 *
 * and every entry's legs sum to exactly zero. That is the whole invariant,
 * and it is deliberately expressible without knowing any account's type —
 * which is what lets the database enforce it with a join-free deferred
 * trigger that no application bug can talk its way around.
 *
 * An account's stored `balanceRial`, by contrast, is its NATURAL balance:
 * positive means "this account holds value" for every kind of account. A
 * client wallet with 100,000 Rial in it reads as +100,000, not −100,000, so
 * API responses and the `balance >= 0` guard both say what they mean.
 *
 * Translating between the two is `naturalDelta()` and nothing else. Assets
 * and expenses are debit-normal (a debit increases them); liabilities and
 * revenue are credit-normal (a credit increases them).
 */

/** One leg of an entry, addressed by account identity rather than by row id. */
export interface JournalLeg {
  readonly kind: LedgerAccountKind;
  readonly ownerType: LedgerOwnerType;
  /** Null for platform singletons (revenue, expense, cash). */
  readonly ownerId: string | null;
  /** Accounting-signed: positive debits, negative credits. Never zero. */
  readonly amountRial: number;
}

/** A complete, balanced money movement, ready to post. */
export interface JournalEntry {
  readonly kind: string;
  /**
   * Deterministic key derived from the business event (`capture:{paymentId}`,
   * `release:{reservationId}`, …). Uniquely indexed, so re-posting the same
   * event is a no-op rather than a double-spend. This is what makes BullMQ's
   * at-least-once delivery and duplicate gateway callbacks safe.
   */
  readonly idempotencyKey: string;
  readonly legs: readonly JournalLeg[];
  readonly reservationId?: string | null;
  readonly paymentId?: string | null;
  readonly payoutId?: string | null;
  readonly description?: string | null;
  readonly occurredAt?: Date;
}

/** Which account types grow on a debit. Everything else grows on a credit. */
const DEBIT_NORMAL_TYPES: ReadonlySet<LedgerAccountType> = new Set([
  LedgerAccountType.ASSET,
  LedgerAccountType.EXPENSE,
]);

/** The fixed accounting classification of every account kind. */
const ACCOUNT_TYPE_BY_KIND: Readonly<
  Record<LedgerAccountKind, LedgerAccountType>
> = {
  [LedgerAccountKind.CASH_VANDAR]: LedgerAccountType.ASSET,
  [LedgerAccountKind.CASH_IN_TRANSIT]: LedgerAccountType.ASSET,
  [LedgerAccountKind.CLIENT_WALLET]: LedgerAccountType.LIABILITY,
  [LedgerAccountKind.PROVIDER_WALLET]: LedgerAccountType.LIABILITY,
  [LedgerAccountKind.ESCROW]: LedgerAccountType.LIABILITY,
  [LedgerAccountKind.REVENUE_GUARANTEE_FEE]: LedgerAccountType.REVENUE,
  [LedgerAccountKind.REVENUE_COMMISSION]: LedgerAccountType.REVENUE,
  [LedgerAccountKind.REVENUE_INSTANT_SETTLEMENT]: LedgerAccountType.REVENUE,
  [LedgerAccountKind.REVENUE_SUBSCRIPTION]: LedgerAccountType.REVENUE,
  [LedgerAccountKind.REVENUE_VISIBILITY]: LedgerAccountType.REVENUE,
  [LedgerAccountKind.EXPENSE_GATEWAY_WAGE]: LedgerAccountType.EXPENSE,
  [LedgerAccountKind.EXPENSE_SETTLEMENT_WAGE]: LedgerAccountType.EXPENSE,
  [LedgerAccountKind.EXPENSE_COMPENSATION]: LedgerAccountType.EXPENSE,
};

/**
 * Account kinds whose natural balance may legitimately go below zero.
 *
 * Only provider wallets. A provider can be charged goodwill compensation for
 * their own cancellation (revenue doc §4.1 is explicit that it comes out of
 * the salon's account, not Vaghty's), and a refund can land after their
 * earnings were already paid out. Both leave a genuine receivable, and
 * refusing to record it would be worse than carrying it: payouts are blocked
 * until the balance is cleared, but the debt stays visible and auditable.
 *
 * Client wallets deliberately are NOT in this set — a client can never owe
 * Vaghty money, so a negative client balance is always a bug and the
 * compare-and-set guard should reject it.
 */
const NEGATIVE_ALLOWED_KINDS: ReadonlySet<LedgerAccountKind> = new Set([
  LedgerAccountKind.PROVIDER_WALLET,
]);

export function accountTypeOf(kind: LedgerAccountKind): LedgerAccountType {
  return ACCOUNT_TYPE_BY_KIND[kind];
}

export function allowsNegativeBalance(kind: LedgerAccountKind): boolean {
  return NEGATIVE_ALLOWED_KINDS.has(kind);
}

/**
 * Convert an accounting-signed posting into the change it makes to the
 * account's natural balance. The single point of truth for the sign flip —
 * if this is wrong, every balance in the system is wrong, which is why it is
 * three lines long and exhaustively tested.
 */
export function naturalDelta(
  kind: LedgerAccountKind,
  amountRial: number,
): number {
  return DEBIT_NORMAL_TYPES.has(accountTypeOf(kind)) ? amountRial : -amountRial;
}

/** Stable identity string for an account, used for de-duplication and ordering. */
export function legIdentity(leg: JournalLeg): string {
  return `${leg.kind}:${leg.ownerType}:${leg.ownerId ?? ''}`;
}

export interface JournalEntryProblem {
  readonly reason:
    | 'too_few_legs'
    | 'zero_amount_leg'
    | 'non_integer_amount'
    | 'unbalanced'
    | 'missing_idempotency_key'
    | 'duplicate_account';
  readonly detail: string;
}

/**
 * Everything that makes an entry unpostable, checked before any row is
 * written. Returns null when the entry is sound.
 *
 * `duplicate_account` matters more than it looks: two legs touching the same
 * account would each issue their own balance UPDATE, and the second would
 * read a value the first had already changed. Callers must net such legs
 * together before posting, so this is rejected rather than silently summed —
 * a caller that produced two legs for one account probably did so by mistake.
 */
export function findJournalEntryProblem(
  entry: JournalEntry,
): JournalEntryProblem | null {
  if (!entry.idempotencyKey || entry.idempotencyKey.trim().length === 0) {
    return {
      reason: 'missing_idempotency_key',
      detail: 'idempotencyKey is required',
    };
  }
  if (entry.legs.length < 2) {
    return {
      reason: 'too_few_legs',
      detail: `an entry needs at least 2 legs, got ${entry.legs.length}`,
    };
  }

  const seen = new Set<string>();
  let total = 0;
  for (const leg of entry.legs) {
    if (!Number.isInteger(leg.amountRial)) {
      return {
        reason: 'non_integer_amount',
        detail: `${legIdentity(leg)} has non-integer amount ${leg.amountRial}`,
      };
    }
    if (leg.amountRial === 0) {
      return {
        reason: 'zero_amount_leg',
        detail: `${legIdentity(leg)} has a zero amount`,
      };
    }
    const identity = legIdentity(leg);
    if (seen.has(identity)) {
      return {
        reason: 'duplicate_account',
        detail: `${identity} appears in more than one leg; net them before posting`,
      };
    }
    seen.add(identity);
    total += leg.amountRial;
  }

  if (total !== 0) {
    return {
      reason: 'unbalanced',
      detail: `legs sum to ${total}, expected 0`,
    };
  }
  return null;
}

/**
 * Legs ordered by account identity.
 *
 * Balance updates are applied in this order so two concurrent entries
 * touching the same pair of accounts always lock them the same way round.
 * Without it, entry A holding account 1 while waiting on 2, and entry B
 * holding 2 while waiting on 1, is a textbook deadlock — and under load it
 * would show up as random failed payments rather than anything obviously
 * wrong with the ledger.
 */
export function legsInLockOrder(entry: JournalEntry): JournalLeg[] {
  return [...entry.legs].sort((a, b) =>
    legIdentity(a).localeCompare(legIdentity(b)),
  );
}
