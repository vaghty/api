import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { DigitalWallet } from './digital-wallet.entity';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { WalletLedgerReason } from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * The source of truth for a wallet's balance — DigitalWallet.balanceRial is
 * a cache of SUM(amountRial) over this table, never the other way around.
 * `amountRial` is signed: positive = credit (a refund landing in the
 * wallet), negative = debit (balance spent on a new reservation, or a
 * manual admin correction). Immutable once inserted — a mistaken entry gets
 * a compensating entry, never an UPDATE/DELETE, so the ledger stays a
 * genuine audit trail (the same append-only discipline PayoutLineItem and
 * ReservationLineItem already follow for their own domains).
 */
@Entity('wallet_ledger_entries')
@Index(['walletId', 'createdAt'])
export class WalletLedgerEntry extends BaseEntity {
  @ManyToOne(() => DigitalWallet, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'wallet_id' })
  wallet: DigitalWallet;

  @Column({ type: 'uuid' })
  walletId: string;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  amountRial: number;

  @Column({ type: 'enum', enum: WalletLedgerReason })
  reason: WalletLedgerReason;

  /** The reservation that caused (credit) or consumed (debit) this entry, when applicable. Null for a manual admin adjustment. */
  @ManyToOne(() => Reservation, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'reservation_id' })
  reservation: Reservation | null;

  @Column({ type: 'uuid', nullable: true })
  reservationId: string | null;
}
