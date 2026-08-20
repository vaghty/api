import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { CreditKind } from '../../../common/enums';

/**
 * The cached sum of a provider's credit entries, one row per (provider, kind).
 *
 * Cached rather than derived on every send because the consumption path runs
 * inside SMS dispatch, and a SUM over a growing append-only table is the
 * wrong thing to put in that hot path. The nightly invariant sweep is what
 * keeps the cache honest.
 *
 * `CHECK (balance >= 0)` is the overage rule, enforced by the database
 * rather than by the caller: the revenue doc is explicit that running out of
 * credits blocks rather than bills, because a surprise invoice is how a
 * small salon learns to distrust a platform.
 */
@Entity('provider_credit_balances')
@Index(['providerId', 'kind'], { unique: true })
export class ProviderCreditBalance extends BaseEntity {
  @Column({ type: 'uuid' })
  providerId: string;

  @Column({ type: 'enum', enum: CreditKind })
  kind: CreditKind;

  @Column({ type: 'integer', default: 0 })
  balance: number;
}
