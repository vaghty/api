import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { WalletLedgerEntry } from '../entities/wallet-ledger-entry.entity';
import { WalletLedgerReason } from '../../../common/enums';

type LedgerInsertData = {
  walletId: string;
  amountRial: number;
  reason: WalletLedgerReason;
  reservationId?: string | null;
};

/**
 * The ONLY class allowed to touch TypeORM for the wallet_ledger_entries
 * table. Insert-only by design (see the entity's own header comment) — no
 * update/delete method exists here on purpose.
 */
@Injectable()
export class WalletLedgerEntryRepository {
  constructor(
    @InjectRepository(WalletLedgerEntry)
    private readonly repo: Repository<WalletLedgerEntry>,
  ) {}

  private scoped(em?: EntityManager): Repository<WalletLedgerEntry> {
    return em ? em.getRepository(WalletLedgerEntry) : this.repo;
  }

  /** `em` REQUIRED — always inserted in the same transaction as the wallet balance update it justifies. */
  insert(
    data: LedgerInsertData,
    em: EntityManager,
  ): Promise<WalletLedgerEntry> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  /** GET /clients/me/wallet's transaction-history tab. Newest first. */
  listByWalletPaged(
    walletId: string,
    opts: { page: number; limit: number },
  ): Promise<[WalletLedgerEntry[], number]> {
    return this.repo.findAndCount({
      where: { walletId },
      order: { createdAt: 'DESC' },
      skip: (opts.page - 1) * opts.limit,
      take: opts.limit,
    });
  }
}
