import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, Repository } from 'typeorm';
import { LedgerTransaction } from '../entities/ledger-transaction.entity';
import { LedgerTransactionKind } from '../../../common/enums';
import { returnedRows } from '../../../common/utils/raw-result.util';

export interface LedgerTransactionInsert {
  kind: LedgerTransactionKind;
  idempotencyKey: string;
  reservationId?: string | null;
  paymentId?: string | null;
  payoutId?: string | null;
  description?: string | null;
  occurredAt?: Date;
}

/** The ONLY class allowed to touch TypeORM for the ledger_transactions table. */
@Injectable()
export class LedgerTransactionRepository {
  constructor(
    @InjectRepository(LedgerTransaction)
    private readonly repo: Repository<LedgerTransaction>,
  ) {}

  private scoped(em?: EntityManager): Repository<LedgerTransaction> {
    return em ? em.getRepository(LedgerTransaction) : this.repo;
  }

  /**
   * Insert the entry header, or report that this idempotency key was already
   * used. Returns `{ created: false }` instead of throwing on a duplicate.
   *
   * `ON CONFLICT DO NOTHING` is essential rather than stylistic. Catching a
   * unique-violation in application code would not work here: in Postgres a
   * failed statement poisons the surrounding transaction, so the handler
   * could not go on to read the existing row — every retry would have to
   * abort and start again. Letting the insert succeed-with-zero-rows keeps
   * the transaction healthy and makes "already posted" an ordinary branch.
   */
  async insertIfAbsent(
    data: LedgerTransactionInsert,
    em: EntityManager,
  ): Promise<{ created: boolean; transaction: LedgerTransaction }> {
    const inserted = returnedRows<{ id: string }>(
      await em.query(
        `INSERT INTO ledger_transactions
         (kind, idempotency_key, reservation_id, payment_id, payout_id, description, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, now()))
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
        [
          data.kind,
          data.idempotencyKey,
          data.reservationId ?? null,
          data.paymentId ?? null,
          data.payoutId ?? null,
          data.description ?? null,
          data.occurredAt ?? null,
        ],
      ),
    );

    if (inserted.length > 0) {
      return {
        created: true,
        transaction: await this.scoped(em).findOneOrFail({
          where: { id: inserted[0].id },
        }),
      };
    }

    return {
      created: false,
      transaction: await this.scoped(em).findOneOrFail({
        where: { idempotencyKey: data.idempotencyKey },
      }),
    };
  }

  findByIdempotencyKey(
    idempotencyKey: string,
    em?: EntityManager,
  ): Promise<LedgerTransaction | null> {
    return this.scoped(em).findOne({ where: { idempotencyKey } });
  }

  findByIdWithPostings(
    id: string,
    em?: EntityManager,
  ): Promise<LedgerTransaction | null> {
    return this.scoped(em).findOne({
      where: { id },
      relations: { postings: true },
    });
  }

  /**
   * The admin finance drill-down's transaction list (D4-T11), newest first.
   *
   * Loads `postings` so one row reads as a complete journal entry — both
   * legs, summing to zero. A transaction list without its postings shows an
   * operator that something happened and not what moved, which is the one
   * question they opened the ledger to answer.
   *
   * And each posting's `account`, for the same reason one step further in: a
   * leg identified only by `accountId` is a UUID, and «this moved 500,000 to
   * a UUID» is not an audit trail. One nested join, not a per-row lookup.
   */
  listPagedForAdmin(opts: {
    kind?: LedgerTransactionKind;
    reservationId?: string;
    page: number;
    limit: number;
  }): Promise<[LedgerTransaction[], number]> {
    const where: FindOptionsWhere<LedgerTransaction> = {};
    if (opts.kind) {
      where.kind = opts.kind;
    }
    if (opts.reservationId) {
      where.reservationId = opts.reservationId;
    }
    return this.repo.findAndCount({
      where,
      relations: { postings: { account: true } },
      order: { occurredAt: 'DESC', id: 'ASC' },
      skip: (opts.page - 1) * opts.limit,
      take: opts.limit,
    });
  }

  listByReservation(
    reservationId: string,
    em?: EntityManager,
  ): Promise<LedgerTransaction[]> {
    return this.scoped(em).find({
      where: { reservationId },
      relations: { postings: true },
      order: { occurredAt: 'ASC', createdAt: 'ASC' },
    });
  }
}
