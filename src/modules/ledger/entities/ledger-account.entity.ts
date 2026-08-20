import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import {
  LedgerAccountKind,
  LedgerAccountType,
  LedgerOwnerType,
} from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * One bucket money can sit in: a client's wallet, a provider's wallet, one
 * reservation's escrow, the Vandar cash position, or a platform revenue or
 * expense line.
 *
 * Identity is (kind, ownerType, ownerId), enforced by a unique index declared
 * `NULLS NOT DISTINCT` in the migration — without that, Postgres would treat
 * every platform singleton's NULL ownerId as distinct and happily create a
 * second REVENUE_COMMISSION account. Accounts are created lazily and
 * race-safely by LedgerService via INSERT ... ON CONFLICT DO NOTHING.
 *
 * `ownerType`/`ownerId` are deliberately a generic pair rather than three
 * nullable foreign keys. A future Business → Branch → Staff hierarchy (the
 * زنجیره‌ای plan) must be able to own a wallet without migrating this table,
 * and escrow is owned by a RESERVATION, which is not a person at all. The
 * cost of that generality is no FK enforcement on ownerId, which is accepted
 * deliberately: an orphaned balance must survive for auditing even if the
 * thing it belonged to is gone.
 *
 * `balanceRial` is the NATURAL balance (positive = this account holds value,
 * for every kind), which is not the same sign as the raw posting sum — see
 * journal-entry.ts for the full convention. It is a cache of the postings,
 * never independent truth, and only LedgerService may write it.
 */
@Entity('ledger_accounts')
@Index(['ownerType', 'ownerId'])
export class LedgerAccount extends BaseEntity {
  @Column({ type: 'enum', enum: LedgerAccountKind })
  kind: LedgerAccountKind;

  /**
   * Denormalized from `kind` (the mapping is fixed in journal-entry.ts) so
   * that reporting queries can group assets/liabilities/revenue/expenses in
   * plain SQL without teaching the database the enum mapping.
   */
  @Column({ type: 'enum', enum: LedgerAccountType })
  type: LedgerAccountType;

  @Column({ type: 'enum', enum: LedgerOwnerType })
  ownerType: LedgerOwnerType;

  /** Null for platform singletons (cash, revenue and expense lines). */
  @Column({ type: 'uuid', nullable: true })
  ownerId: string | null;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  balanceRial: number;

  /**
   * Whether this account's natural balance may go below zero. True only for
   * provider wallets, which carry real receivables (compensation charges, and
   * refunds landing after a payout). The `balance_rial >= 0 OR allow_negative`
   * check is the database's backstop behind the service's compare-and-set.
   */
  @Column({ type: 'boolean', default: false })
  allowNegative: boolean;
}
