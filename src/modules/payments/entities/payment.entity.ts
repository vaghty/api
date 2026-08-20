import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  Unique,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Reservation } from '../../reservations/entities/reservation.entity';
import {
  EscrowStatus,
  PaymentGateway,
  PaymentPurpose,
  PaymentStatus,
} from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * One payment per reservation in v1 (enforced by the unique index on
 * reservationId) — no partial payments or multiple attempts represented as
 * separate rows. A retried checkout after a failed attempt reuses this same
 * row rather than creating a second one, since a reservation only ever needs
 * one successful payment.
 */
@Entity('payments')
@Unique('UQ_payments_reservation_purpose', ['reservationId', 'purpose'])
@Check(`"amount_rial" >= 0`)
export class Payment extends BaseEntity {
  // ManyToOne, not OneToOne: a booking can be captured twice (deposit, then
  // remainder). The (reservationId, purpose) unique constraint is what keeps
  // that from meaning "any number of payments".
  @ManyToOne(() => Reservation, (reservation) => reservation.payments, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'reservation_id' })
  reservation: Reservation;

  @Column({ type: 'uuid' })
  reservationId: string;

  /**
   * Deposit or remainder. The unique index is on (reservationId, purpose)
   * rather than reservationId alone — a booking legitimately has two
   * captures once the client settles the balance in the app, but never two
   * of the same kind.
   */
  @Column({
    type: 'enum',
    enum: PaymentPurpose,
    default: PaymentPurpose.DEPOSIT,
  })
  purpose: PaymentPurpose;

  @Column({ type: 'enum', enum: PaymentGateway })
  gateway: PaymentGateway;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  amountRial: number;

  /**
   * The gateway's own transaction identifier (Zarinpal calls this the
   * "Authority"). Used both to call the gateway's server-to-server verify
   * endpoint and to guarantee the webhook/callback handler is idempotent if
   * the gateway calls back more than once for the same transaction.
   */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 100 })
  gatewayReference: string;

  /**
   * The gateway's post-verification receipt id (Zarinpal ref_id). Set in the
   * same transaction that marks the payment succeeded. gatewayReference above
   * remains the pre-payment Authority used for verify + idempotency.
   */
  @Column({ type: 'varchar', length: 100, nullable: true })
  gatewayVerificationRef: string | null;

  @Index()
  @Column({ type: 'enum', enum: PaymentStatus, default: PaymentStatus.PENDING })
  status: PaymentStatus;

  /** Set only after the server-to-server verify call succeeds — never from the client-side redirect alone. */
  @Column({ type: 'timestamptz', nullable: true })
  verifiedAt: Date | null;

  /**
   * Only meaningful once status = 'succeeded' — the escrow-wallet lifecycle
   * (docs/final-product.md §8, docs/roadmap-v1-core.md §1.4): 'held' from
   * the moment payment succeeds, 'released' once SettlementService has
   * decided provider/platform get some or all of it and the payout
   * aggregation has actually called the gateway's release, 'refunded' when
   * the settlement decision left nothing in escrow for this reservation
   * (full refund to the client's wallet). See EscrowStatus's own doc
   * comment in common/enums for the full state meaning.
   */
  @Column({
    type: 'enum',
    enum: EscrowStatus,
    default: EscrowStatus.HELD,
  })
  escrowStatus: EscrowStatus;
}
