import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { LedgerTransaction } from './ledger-transaction.entity';
import { LedgerAccount } from './ledger-account.entity';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * One leg of a journal entry — the atom of the whole money layer, and the
 * only place a Rial is ever recorded as having moved.
 *
 * `amountRial` is ACCOUNTING-signed: positive debits, negative credits. Every
 * entry's legs sum to exactly zero, which is why the deferred trigger that
 * enforces it needs no join and cannot be fooled. Note this is NOT the same
 * sign as the owning account's `balanceRial` — see journal-entry.ts.
 *
 * Strictly append-only, enforced by a database trigger that rejects UPDATE
 * and DELETE outright rather than by convention. A mistaken posting is
 * corrected with a compensating entry, never by editing history: the ledger's
 * value is that it is evidence, and evidence that can be rewritten is not
 * evidence. Balances are reconstructible by summing this table at any time,
 * which is exactly what the nightly invariant sweep does.
 */
@Entity('ledger_postings')
@Index(['accountId', 'createdAt'])
export class LedgerPosting extends BaseEntity {
  @ManyToOne(() => LedgerTransaction, (transaction) => transaction.postings, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'transaction_id' })
  transaction: LedgerTransaction;

  @Index()
  @Column({ type: 'uuid' })
  transactionId: string;

  @ManyToOne(() => LedgerAccount, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'account_id' })
  account: LedgerAccount;

  @Column({ type: 'uuid' })
  accountId: string;

  /** Accounting-signed. Never zero — a no-op leg is a bug, not a rounding artefact. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  amountRial: number;
}
