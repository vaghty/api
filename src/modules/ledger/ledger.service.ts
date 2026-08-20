import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  LedgerAccountRepository,
  AccountIdentity,
} from './repositories/ledger-account.repository';
import { LedgerTransactionRepository } from './repositories/ledger-transaction.repository';
import {
  LedgerPostingRepository,
  LedgerPostingInsert,
} from './repositories/ledger-posting.repository';
import { LedgerAccount } from './entities/ledger-account.entity';
import { LedgerTransaction } from './entities/ledger-transaction.entity';
import {
  JournalEntry,
  accountTypeOf,
  allowsNegativeBalance,
  findJournalEntryProblem,
  legIdentity,
  legsInLockOrder,
  naturalDelta,
} from './journal-entry';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
} from '../../common/enums';
import { DomainException } from '../../common/exceptions/domain.exception';

export interface PostResult {
  /** False when this idempotency key had already been posted — a safe no-op. */
  readonly created: boolean;
  readonly transaction: LedgerTransaction;
}

export interface LedgerInvariantReport {
  readonly globalPostingSumRial: number;
  readonly unbalancedTransactionIds: string[];
  readonly driftedAccounts: Array<{
    id: string;
    balanceRial: number;
    postedRial: number;
  }>;
  readonly healthy: boolean;
}

/**
 * The only class permitted to move money.
 *
 * Everything else in the application — booking capture, escrow release,
 * cancellation settlement, payouts, refunds — expresses what it wants as a
 * balanced JournalEntry and hands it here. That single chokepoint is what
 * makes the money layer auditable: there is exactly one code path that writes
 * a balance, and it is this one.
 *
 * Three properties it guarantees, in order of how much they matter:
 *
 * 1. **Idempotence.** Posting the same idempotency key twice performs the
 *    work once. Callers do not need locks, de-duplication tables, or
 *    exactly-once delivery from BullMQ; they need a deterministic key.
 * 2. **Balance.** An entry whose legs do not sum to zero cannot be written,
 *    checked here and again by a deferred trigger at COMMIT.
 * 3. **No overdraft.** An account not marked `allowNegative` cannot be pushed
 *    below zero, enforced by a conditional UPDATE rather than a read-then-write.
 *
 * What it deliberately does NOT do is call anything external. No gateway, no
 * HTTP, no queue. Those belong outside the transaction — see the outbox
 * pattern in docs/api-gap.md §5.5 — because a network call inside a database
 * transaction holds row locks for as long as the remote end feels like taking.
 */
@Injectable()
export class LedgerService {
  private readonly logger = new Logger(LedgerService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly accountRepository: LedgerAccountRepository,
    private readonly transactionRepository: LedgerTransactionRepository,
    private readonly postingRepository: LedgerPostingRepository,
  ) {}

  /**
   * Write one balanced entry inside the caller's transaction.
   *
   * `em` is required rather than optional: money movement is almost always
   * one part of a larger atomic change (a reservation transitions AND its
   * escrow is funded), and letting this open its own transaction would make
   * it silently possible to commit half of that. Use `postStandalone` for the
   * genuinely isolated cases.
   */
  async post(entry: JournalEntry, em: EntityManager): Promise<PostResult> {
    const problem = findJournalEntryProblem(entry);
    if (problem) {
      // Never reachable from a well-formed request — this is a programming
      // error in whichever calculator produced the entry, so it is logged in
      // full rather than merely surfaced to the caller.
      this.logger.error(
        `Refusing to post ${entry.idempotencyKey}: ${problem.reason} — ${problem.detail}`,
      );
      throw new DomainException('LEDGER_IMBALANCE', { reason: problem.reason });
    }

    const { created, transaction } =
      await this.transactionRepository.insertIfAbsent(
        {
          kind: entry.kind as LedgerTransactionKind,
          idempotencyKey: entry.idempotencyKey,
          reservationId: entry.reservationId ?? null,
          paymentId: entry.paymentId ?? null,
          payoutId: entry.payoutId ?? null,
          description: entry.description ?? null,
          occurredAt: entry.occurredAt,
        },
        em,
      );

    // Already posted. Returning here — before any posting or balance write —
    // is the entire idempotency guarantee; falling through would double the
    // money. Treated as success because the caller's intent is satisfied.
    if (!created) {
      this.logger.debug(
        `Ledger entry ${entry.idempotencyKey} already posted; skipping.`,
      );
      return { created: false, transaction };
    }

    // Resolve (creating on first use) and mutate accounts in a single
    // deterministic order, so concurrent entries touching the same accounts
    // can queue rather than deadlock against each other.
    const orderedLegs = legsInLockOrder(entry);
    const postings: LedgerPostingInsert[] = [];

    for (const leg of orderedLegs) {
      const account = await this.accountRepository.getOrCreate(
        { kind: leg.kind, ownerType: leg.ownerType, ownerId: leg.ownerId },
        {
          type: accountTypeOf(leg.kind),
          allowNegative: allowsNegativeBalance(leg.kind),
        },
        em,
      );
      postings.push({
        transactionId: transaction.id,
        accountId: account.id,
        amountRial: leg.amountRial,
      });

      const delta = naturalDelta(leg.kind, leg.amountRial);
      const applied = await this.accountRepository.applyDelta(
        account.id,
        delta,
        em,
      );
      if (!applied) {
        // The only way to get here is a guarded account that would go
        // negative. Throwing rolls back the whole entry, so a partially
        // applied movement is impossible.
        throw new DomainException('INSUFFICIENT_WALLET_BALANCE', {
          account: legIdentity(leg),
        });
      }
    }

    await this.postingRepository.insertMany(postings, em);

    return { created: true, transaction };
  }

  /**
   * Post an entry that genuinely stands alone (a manual admin adjustment, a
   * reconciliation correction). Opens and owns its transaction.
   */
  postStandalone(entry: JournalEntry): Promise<PostResult> {
    return this.dataSource.transaction((em) => this.post(entry, em));
  }

  /**
   * Natural balance of an account, or 0 when it has never been used. A wallet
   * that has never received money is indistinguishable from one holding
   * nothing, and callers should not have to care which.
   */
  async getBalance(
    identity: AccountIdentity,
    em?: EntityManager,
  ): Promise<number> {
    const account = await this.accountRepository.findByIdentity(identity, em);
    return account?.balanceRial ?? 0;
  }

  /** Convenience for the common "one owner, one wallet kind" lookup. */
  getWalletBalance(
    kind: LedgerAccountKind.CLIENT_WALLET | LedgerAccountKind.PROVIDER_WALLET,
    ownerId: string,
    em?: EntityManager,
  ): Promise<number> {
    const ownerType =
      kind === LedgerAccountKind.CLIENT_WALLET
        ? LedgerOwnerType.CLIENT
        : LedgerOwnerType.PROVIDER;
    return this.getBalance({ kind, ownerType, ownerId }, em);
  }

  listAccountsForOwner(
    ownerType: LedgerOwnerType,
    ownerId: string,
  ): Promise<LedgerAccount[]> {
    return this.accountRepository.listByOwner(ownerType, ownerId);
  }

  /**
   * The three checks the nightly sweep runs. All three should be trivially
   * satisfied at all times; any failure is a money-correctness incident and
   * is deliberately reported rather than repaired, because the right fix
   * depends on which side is wrong.
   */
  async checkInvariants(): Promise<LedgerInvariantReport> {
    const [globalPostingSumRial, unbalancedTransactionIds, driftedAccounts] =
      await Promise.all([
        this.postingRepository.sumAllPostings(),
        this.postingRepository.findUnbalancedTransactionIds(),
        this.accountRepository.findBalanceDrift(),
      ]);

    const healthy =
      globalPostingSumRial === 0 &&
      unbalancedTransactionIds.length === 0 &&
      driftedAccounts.length === 0;

    if (!healthy) {
      this.logger.error(
        `Ledger invariant violation: sum=${globalPostingSumRial}, ` +
          `unbalanced=${unbalancedTransactionIds.length}, drifted=${driftedAccounts.length}`,
      );
    }

    return {
      globalPostingSumRial,
      unbalancedTransactionIds,
      driftedAccounts,
      healthy,
    };
  }
}
