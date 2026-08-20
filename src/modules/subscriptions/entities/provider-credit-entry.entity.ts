import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { CreditEntryReason, CreditKind } from '../../../common/enums';

/**
 * Append-only credit movements, by the same reasoning as the money ledger:
 * a balance you cannot explain is a balance nobody trusts, and a provider
 * disputing "where did my 200 SMS go" needs a list, not a number.
 *
 * `deltaCredits` is signed — grants positive, consumption negative — and the
 * balance is their sum. A cached balance lives on ProviderCreditBalance;
 * this table is the truth it must always agree with.
 */
@Entity('provider_credit_entries')
@Index(['providerId', 'kind', 'createdAt'])
export class ProviderCreditEntry extends BaseEntity {
  @Column({ type: 'uuid' })
  providerId: string;

  @Column({ type: 'enum', enum: CreditKind })
  kind: CreditKind;

  /** Signed. Never zero — an entry that changes nothing is noise. */
  @Column({ type: 'integer' })
  deltaCredits: number;

  @Column({ type: 'enum', enum: CreditEntryReason })
  reason: CreditEntryReason;

  /**
   * Makes a retried grant a no-op. A renewal job that runs twice must not
   * hand out two months of SMS.
   */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 160 })
  idempotencyKey: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  note: string | null;
}
