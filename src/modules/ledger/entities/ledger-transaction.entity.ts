import { Entity, Column, Index, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { LedgerTransactionKind } from '../../../common/enums';
import { LedgerPosting } from './ledger-posting.entity';

/**
 * One balanced money movement — the journal entry header. Its legs live in
 * LedgerPosting and always sum to zero (enforced by a deferred constraint
 * trigger at COMMIT, not merely in application code).
 *
 * `idempotencyKey` is the load-bearing column of the entire money layer. Every
 * business event derives a deterministic key (`capture:{paymentId}`,
 * `release:{reservationId}`, `payout:{payoutId}`, …) and the unique index
 * turns "post this entry" into an operation that is safe to run any number of
 * times. That is what makes BullMQ's at-least-once delivery, duplicate
 * gateway callbacks, and a double-tapped button all harmless without a single
 * distributed lock.
 *
 * The three nullable domain references are for tracing and reporting only —
 * an entry's meaning comes from its legs, not from what it points at. They
 * are plain uuid columns rather than foreign keys on purpose: the ledger is
 * an audit record and must outlive any row it happens to mention.
 */
@Entity('ledger_transactions')
@Index(['reservationId'])
@Index(['occurredAt'])
export class LedgerTransaction extends BaseEntity {
  @Column({ type: 'enum', enum: LedgerTransactionKind })
  kind: LedgerTransactionKind;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 160 })
  idempotencyKey: string;

  @Column({ type: 'uuid', nullable: true })
  reservationId: string | null;

  @Column({ type: 'uuid', nullable: true })
  paymentId: string | null;

  @Column({ type: 'uuid', nullable: true })
  payoutId: string | null;

  /**
   * When the money event happened, which is not always when the row was
   * written — a settlement confirmed by a poll is dated to the settlement,
   * not to the poll. Financial reports group on this; `createdAt` stays the
   * literal insert time for debugging.
   */
  @Column({ type: 'timestamptz', default: () => 'now()' })
  occurredAt: Date;

  @Column({ type: 'varchar', length: 255, nullable: true })
  description: string | null;

  @OneToMany(() => LedgerPosting, (posting) => posting.transaction)
  postings: LedgerPosting[];
}
