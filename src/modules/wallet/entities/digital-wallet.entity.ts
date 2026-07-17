import { Entity, Column, OneToOne, JoinColumn, Index, Check } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Client } from '../../clients/entities/client.entity';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * One row per client, created lazily on first credit (WalletService). This
 * is a Vaghty LIABILITY (custody), not revenue (docs/final-product.md §9.1)
 * — the balance belongs to the client; Vaghty is only holding it until it's
 * spent on a new reservation or (outside this pass's scope) withdrawn.
 * `balanceRial` is a denormalized running total, always reconstructible by
 * summing WalletLedgerEntry — the same "totals are cached, the line items
 * are truth" pattern already used by Payout.totalAmountRial and
 * Reservation.totalPriceRial. Never write this column directly outside a
 * transaction that also inserts the matching ledger row (WalletService is
 * the only class allowed to do either).
 */
@Entity('digital_wallets')
@Check(`"balance_rial" >= 0`)
export class DigitalWallet extends BaseEntity {
  @OneToOne(() => Client, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'client_id' })
  client: Client;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  clientId: string;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  balanceRial: number;
}
