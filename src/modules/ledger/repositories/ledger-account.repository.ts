import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, Repository } from 'typeorm';
import { LedgerAccount } from '../entities/ledger-account.entity';
import {
  LedgerAccountKind,
  LedgerAccountType,
  LedgerOwnerType,
} from '../../../common/enums';
import { returnedRows } from '../../../common/utils/raw-result.util';

export interface AccountIdentity {
  kind: LedgerAccountKind;
  ownerType: LedgerOwnerType;
  ownerId: string | null;
}

/**
 * The ONLY class allowed to touch TypeORM for the ledger_accounts table.
 * Every mutating method requires an EntityManager: an account balance must
 * never move outside the transaction that also writes the postings
 * explaining the movement.
 */
@Injectable()
export class LedgerAccountRepository {
  constructor(
    @InjectRepository(LedgerAccount)
    private readonly repo: Repository<LedgerAccount>,
  ) {}

  private scoped(em?: EntityManager): Repository<LedgerAccount> {
    return em ? em.getRepository(LedgerAccount) : this.repo;
  }

  findByIdentity(
    identity: AccountIdentity,
    em?: EntityManager,
  ): Promise<LedgerAccount | null> {
    return this.scoped(em).findOne({
      where: {
        kind: identity.kind,
        ownerType: identity.ownerType,
        ownerId: identity.ownerId === null ? undefined : identity.ownerId,
      },
    });
  }

  /**
   * Fetch the account for an identity, creating it on first use.
   *
   * `ON CONFLICT DO NOTHING` rather than a check-then-insert: two concurrent
   * first-ever postings to the same wallet would both see "no account" and
   * both insert, and the loser would get a unique violation that aborts its
   * whole transaction. Letting Postgres resolve the race and then re-reading
   * is the only version that is correct under concurrency.
   *
   * The re-read after a conflict is not optional — a conflict means someone
   * else's row won, and we need *their* row id to post against.
   */
  async getOrCreate(
    identity: AccountIdentity,
    attributes: { type: LedgerAccountType; allowNegative: boolean },
    em: EntityManager,
  ): Promise<LedgerAccount> {
    const inserted = returnedRows<{ id: string }>(
      await em.query(
        `INSERT INTO ledger_accounts
         (kind, type, owner_type, owner_id, balance_rial, allow_negative)
       VALUES ($1, $2, $3, $4, 0, $5)
       ON CONFLICT DO NOTHING
       RETURNING id`,
        [
          identity.kind,
          attributes.type,
          identity.ownerType,
          identity.ownerId,
          attributes.allowNegative,
        ],
      ),
    );

    if (inserted.length > 0) {
      return this.findByIdOrFail(inserted[0].id, em);
    }

    const existing = await this.findByIdentityRaw(identity, em);
    if (!existing) {
      // Unreachable in practice: the insert conflicted, so a row exists.
      // Treated as a hard error rather than a retry loop because a missing
      // row here would mean the unique index does not match this lookup.
      throw new Error(
        `ledger account ${identity.kind}:${identity.ownerType}:${identity.ownerId ?? ''} conflicted on insert but could not be read back`,
      );
    }
    return existing;
  }

  /**
   * Identity lookup that treats a NULL ownerId as a value rather than as
   * "unknown", matching the `NULLS NOT DISTINCT` unique index. TypeORM's
   * `where` cannot express `IS NOT DISTINCT FROM`, so this is raw.
   */
  private async findByIdentityRaw(
    identity: AccountIdentity,
    em: EntityManager,
  ): Promise<LedgerAccount | null> {
    const rows = returnedRows<{ id: string }>(
      await em.query(
        `SELECT id FROM ledger_accounts
        WHERE kind = $1 AND owner_type = $2 AND owner_id IS NOT DISTINCT FROM $3`,
        [identity.kind, identity.ownerType, identity.ownerId],
      ),
    );
    return rows.length > 0 ? this.findByIdOrFail(rows[0].id, em) : null;
  }

  async findByIdOrFail(id: string, em?: EntityManager): Promise<LedgerAccount> {
    return this.scoped(em).findOneOrFail({ where: { id } });
  }

  /**
   * Apply a natural-balance delta, refusing to overdraw an account that is
   * not allowed to go negative.
   *
   * A single conditional UPDATE, deliberately: read-then-write would let two
   * concurrent debits both observe a sufficient balance and both proceed.
   * Here the predicate is evaluated by Postgres under the row lock the UPDATE
   * itself takes, so the second one simply matches no rows.
   *
   * Returns true when the row was updated, false when the guard rejected it.
   * The `balance_rial >= 0 OR allow_negative` CHECK constraint is the
   * backstop if this guard is ever bypassed.
   */
  async applyDelta(
    accountId: string,
    naturalDeltaRial: number,
    em: EntityManager,
  ): Promise<boolean> {
    const updated = returnedRows<{ id: string }>(
      await em.query(
        `UPDATE ledger_accounts
          SET balance_rial = balance_rial + $2, updated_at = now()
        WHERE id = $1
          AND (allow_negative = true OR balance_rial + $2 >= 0)
        RETURNING id`,
        [accountId, naturalDeltaRial],
      ),
    );
    return updated.length === 1;
  }

  /**
   * Accounts of one kind carrying a positive natural balance — i.e. whom we
   * owe money. The payout run's input.
   *
   * Deliberately reads the ledger rather than aggregating reservations: a
   * provider's balance already accounts for settled bookings, compensation
   * charges and reversed payouts, and re-deriving it from reservations would
   * be a second answer that can disagree with the first.
   */
  findWithPositiveBalance(
    kind: LedgerAccountKind,
    limit: number,
  ): Promise<LedgerAccount[]> {
    return this.repo
      .createQueryBuilder('a')
      .where('a.kind = :kind', { kind })
      .andWhere('a.balance_rial > 0')
      .orderBy('a.balance_rial', 'DESC')
      .take(limit)
      .getMany();
  }

  /**
   * The admin finance drill-down's account list (D4-T11).
   *
   * Ordered by kind then owner so the platform singletons (cash, the five
   * revenue lines, the three expense lines) group together and are readable
   * as a trial balance, rather than interleaved with thousands of per-client
   * wallets in creation order.
   */
  listPagedForAdmin(opts: {
    kind?: LedgerAccountKind;
    ownerType?: LedgerOwnerType;
    ownerId?: string;
    page: number;
    limit: number;
  }): Promise<[LedgerAccount[], number]> {
    const where: FindOptionsWhere<LedgerAccount> = {};
    if (opts.kind) {
      where.kind = opts.kind;
    }
    if (opts.ownerType) {
      where.ownerType = opts.ownerType;
    }
    if (opts.ownerId) {
      where.ownerId = opts.ownerId;
    }
    return this.repo.findAndCount({
      where,
      order: { kind: 'ASC', ownerId: 'ASC', id: 'ASC' },
      skip: (opts.page - 1) * opts.limit,
      take: opts.limit,
    });
  }

  listByOwner(
    ownerType: LedgerOwnerType,
    ownerId: string,
    em?: EntityManager,
  ): Promise<LedgerAccount[]> {
    return this.scoped(em).find({ where: { ownerType, ownerId } });
  }

  /**
   * Every account whose cached balance disagrees with the sum of its own
   * postings. The nightly invariant sweep's core query; it should always
   * return zero rows, and any row it does return is a money-correctness
   * incident rather than a warning.
   *
   * The CASE mirrors naturalDelta() in SQL: assets and expenses are
   * debit-normal, liabilities and revenue credit-normal.
   */
  async findBalanceDrift(
    em?: EntityManager,
  ): Promise<Array<{ id: string; balanceRial: number; postedRial: number }>> {
    const manager = em ?? this.repo.manager;
    const rows = returnedRows<{
      id: string;
      balance_rial: string;
      posted_rial: string;
    }>(
      await manager.query(
        `SELECT a.id,
              a.balance_rial::bigint AS balance_rial,
              COALESCE(SUM(
                CASE WHEN a.type IN ('asset', 'expense') THEN p.amount_rial
                     ELSE -p.amount_rial END
              ), 0)::bigint AS posted_rial
         FROM ledger_accounts a
         LEFT JOIN ledger_postings p ON p.account_id = a.id
        GROUP BY a.id, a.balance_rial
       HAVING a.balance_rial <> COALESCE(SUM(
                CASE WHEN a.type IN ('asset', 'expense') THEN p.amount_rial
                     ELSE -p.amount_rial END
              ), 0)`,
      ),
    );

    return rows.map((row) => ({
      id: row.id,
      balanceRial: Number(row.balance_rial),
      postedRial: Number(row.posted_rial),
    }));
  }
}
