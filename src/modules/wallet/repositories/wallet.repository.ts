import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { DigitalWallet } from '../entities/digital-wallet.entity';

/**
 * The ONLY class allowed to touch TypeORM for the digital_wallets table.
 */
@Injectable()
export class WalletRepository {
  constructor(
    @InjectRepository(DigitalWallet)
    private readonly repo: Repository<DigitalWallet>,
  ) {}

  private scoped(em?: EntityManager): Repository<DigitalWallet> {
    return em ? em.getRepository(DigitalWallet) : this.repo;
  }

  findByClientId(
    clientId: string,
    em?: EntityManager,
  ): Promise<DigitalWallet | null> {
    return this.scoped(em).findOne({ where: { clientId } });
  }

  /**
   * findOne with a pessimistic write lock, keyed by clientId. MUST be
   * called with an `em` already inside `dataSource.transaction(...)` —
   * mirrors ReservationRepository.lockById exactly, for the identical
   * reason: every balance mutation must serialize against concurrent
   * mutations of the SAME wallet, without blocking unrelated wallets.
   */
  lockByClientId(
    clientId: string,
    em: EntityManager,
  ): Promise<DigitalWallet | null> {
    return this.scoped(em).findOne({
      where: { clientId },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /** Creates the wallet row the first time a client is ever credited. `em` REQUIRED — always called from inside the same transaction as the first ledger insert. */
  insert(clientId: string, em: EntityManager): Promise<DigitalWallet> {
    const repo = this.scoped(em);
    return repo.save(repo.create({ clientId, balanceRial: 0 }));
  }

  /** Persists a new balance. `em` REQUIRED — always part of the credit/debit transaction, never called standalone (a bare balance write with no matching ledger row would break the "ledger is truth" invariant). */
  updateBalance(
    id: string,
    balanceRial: number,
    em: EntityManager,
  ): Promise<void> {
    return this.scoped(em)
      .update({ id }, { balanceRial })
      .then(() => undefined);
  }
}
