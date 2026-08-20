import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { LedgerPosting } from '../entities/ledger-posting.entity';
import { returnedRows } from '../../../common/utils/raw-result.util';

export interface LedgerPostingInsert {
  transactionId: string;
  accountId: string;
  /** Accounting-signed: positive debits, negative credits. */
  amountRial: number;
}

/**
 * The ONLY class allowed to touch TypeORM for the ledger_postings table.
 * Insert-and-read only: there is deliberately no update or delete method,
 * matching the database triggers that reject both outright.
 */
@Injectable()
export class LedgerPostingRepository {
  constructor(
    @InjectRepository(LedgerPosting)
    private readonly repo: Repository<LedgerPosting>,
  ) {}

  private scoped(em?: EntityManager): Repository<LedgerPosting> {
    return em ? em.getRepository(LedgerPosting) : this.repo;
  }

  /**
   * All legs of one entry, in a single statement so the deferred balance
   * trigger sees a complete entry rather than firing per row mid-way.
   */
  async insertMany(
    rows: LedgerPostingInsert[],
    em: EntityManager,
  ): Promise<LedgerPosting[]> {
    const repo = this.scoped(em);
    return repo.save(rows.map((row) => repo.create(row)));
  }

  listByAccountPaged(
    accountId: string,
    page: number,
    limit: number,
  ): Promise<[LedgerPosting[], number]> {
    return this.repo.findAndCount({
      where: { accountId },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
      relations: { transaction: true },
    });
  }

  /**
   * The global double-entry invariant: every Rial debited somewhere was
   * credited somewhere else, so the sum across the entire table is zero.
   * Any other result means money was invented or destroyed.
   */
  async sumAllPostings(em?: EntityManager): Promise<number> {
    const manager = em ?? this.repo.manager;
    const rows = returnedRows<{ total: string }>(
      await manager.query(
        `SELECT COALESCE(SUM(amount_rial), 0)::bigint AS total FROM ledger_postings`,
      ),
    );
    return Number(rows[0].total);
  }

  /** Entries whose legs do not sum to zero. Should always be empty. */
  async findUnbalancedTransactionIds(em?: EntityManager): Promise<string[]> {
    const manager = em ?? this.repo.manager;
    const rows = returnedRows<{ transaction_id: string }>(
      await manager.query(
        `SELECT transaction_id
         FROM ledger_postings
        GROUP BY transaction_id
       HAVING SUM(amount_rial) <> 0 OR COUNT(*) < 2`,
      ),
    );
    return rows.map((row) => row.transaction_id);
  }
}
