import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { ProviderCreditEntry } from '../entities/provider-credit-entry.entity';
import { ProviderCreditBalance } from '../entities/provider-credit-balance.entity';
import { CreditEntryReason, CreditKind } from '../../../common/enums';
import { returnedRows } from '../../../common/utils/raw-result.util';

/**
 * The ONLY class allowed to touch TypeORM for the two credit tables.
 *
 * Balance moves are compare-and-set, exactly like the money ledger's guarded
 * debit — a read-modify-write would let two concurrent SMS sends both see
 * "1 credit left" and both spend it.
 */
@Injectable()
export class ProviderCreditRepository {
  constructor(
    @InjectRepository(ProviderCreditEntry)
    private readonly entries: Repository<ProviderCreditEntry>,
    @InjectRepository(ProviderCreditBalance)
    private readonly balances: Repository<ProviderCreditBalance>,
  ) {}

  /**
   * Record a movement. Returns false when the key was already used — a
   * retried grant is a no-op, not a second month of credits.
   */
  async insertEntry(
    data: {
      providerId: string;
      kind: CreditKind;
      deltaCredits: number;
      reason: CreditEntryReason;
      idempotencyKey: string;
      note?: string | null;
    },
    em: EntityManager,
  ): Promise<boolean> {
    const result = await em
      .createQueryBuilder()
      .insert()
      .into(ProviderCreditEntry)
      .values(data)
      .orIgnore()
      .execute();
    return (result.identifiers?.[0]?.id ?? null) !== null;
  }

  /** Grants and refunds: always safe, so no guard. */
  async credit(
    providerId: string,
    kind: CreditKind,
    amount: number,
    em: EntityManager,
  ): Promise<void> {
    await em.query(
      `INSERT INTO provider_credit_balances (provider_id, kind, balance)
            VALUES ($1, $2, $3)
       ON CONFLICT (provider_id, kind)
       DO UPDATE SET balance = provider_credit_balances.balance + $3,
                     updated_at = now()`,
      [providerId, kind, amount],
    );
  }

  /**
   * Spend credits, refusing rather than going negative.
   *
   * The `balance >= $3` predicate is the overage rule in one line: a
   * provider who has run out is blocked, never billed. Returns false when
   * there was not enough, which the caller turns into a domain error.
   */
  async tryDebit(
    providerId: string,
    kind: CreditKind,
    amount: number,
    em: EntityManager,
  ): Promise<boolean> {
    const rows = returnedRows<{ balance: number }>(
      await em.query(
        `UPDATE provider_credit_balances
            SET balance = balance - $3, updated_at = now()
          WHERE provider_id = $1 AND kind = $2 AND balance >= $3
          RETURNING balance`,
        [providerId, kind, amount],
      ),
    );
    return rows.length === 1;
  }

  async getBalance(
    providerId: string,
    kind: CreditKind,
    em?: EntityManager,
  ): Promise<number> {
    const repo = em ? em.getRepository(ProviderCreditBalance) : this.balances;
    const row = await repo.findOne({ where: { providerId, kind } });
    return row?.balance ?? 0;
  }

  listEntries(
    providerId: string,
    kind: CreditKind,
    limit: number,
  ): Promise<ProviderCreditEntry[]> {
    return this.entries.find({
      where: { providerId, kind },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /**
   * Cached balances that disagree with their own entries. Should always be
   * empty; the nightly sweep reports rather than repairs, for the same
   * reason the money ledger does.
   */
  async findBalanceDrift(): Promise<
    Array<{ providerId: string; kind: string; balance: number; posted: number }>
  > {
    const rows = returnedRows<{
      provider_id: string;
      kind: string;
      balance: string;
      posted: string;
    }>(
      await this.balances.manager.query(
        `SELECT b.provider_id, b.kind, b.balance,
                COALESCE(SUM(e.delta_credits), 0) AS posted
           FROM provider_credit_balances b
           LEFT JOIN provider_credit_entries e
                  ON e.provider_id = b.provider_id AND e.kind = b.kind
          GROUP BY b.provider_id, b.kind, b.balance
         HAVING b.balance <> COALESCE(SUM(e.delta_credits), 0)`,
      ),
    );
    return rows.map((r) => ({
      providerId: r.provider_id,
      kind: r.kind,
      balance: Number(r.balance),
      posted: Number(r.posted),
    }));
  }
}
