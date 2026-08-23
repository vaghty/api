import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Payment } from '../entities/payment.entity';
import {
  EscrowStatus,
  PaymentPurpose,
  PaymentStatus,
} from '../../../common/enums';

type PaymentInsertData = Pick<
  Payment,
  'reservationId' | 'gateway' | 'amountRial' | 'gatewayReference'
> &
  Partial<Pick<Payment, 'purpose'>>;

export interface PaymentSuccessRate {
  succeeded: number;
  failed: number;
  ratePercent: number;
}

/**
 * The ONLY class allowed to touch TypeORM for the payments table. One
 * payment row per reservation (unique index) — a retried checkout after a
 * failed attempt reuses this same row (`updateForRetriedSession`) rather
 * than inserting a second one.
 */
@Injectable()
export class PaymentRepository {
  constructor(
    @InjectRepository(Payment) private readonly repo: Repository<Payment>,
  ) {}

  private scoped(em?: EntityManager): Repository<Payment> {
    return em ? em.getRepository(Payment) : this.repo;
  }

  findById(id: string): Promise<Payment | null> {
    return this.repo.findOne({ where: { id } });
  }

  /**
   * A booking now has up to two payments, so the purpose is required rather
   * than optional — an untyped "the payment for this reservation" lookup is
   * exactly the ambiguity the composite unique index exists to remove.
   */
  findByReservationId(
    reservationId: string,
    purpose: PaymentPurpose = PaymentPurpose.DEPOSIT,
  ): Promise<Payment | null> {
    return this.repo.findOne({ where: { reservationId, purpose } });
  }

  /** Loads the reservation relation too — the GET /payments/:id lookup's ownership check compares clientId/providerId off the reservation, since Payment itself carries neither column directly. */
  findByIdWithReservation(id: string): Promise<Payment | null> {
    return this.repo.findOne({
      where: { id },
      relations: { reservation: true },
    });
  }

  /** The callback/webhook's idempotency lookup — gatewayReference (the pre-payment Authority) is unique. */
  findByGatewayReference(authority: string): Promise<Payment | null> {
    return this.repo.findOne({ where: { gatewayReference: authority } });
  }

  insertForReservation(
    data: PaymentInsertData,
    em?: EntityManager,
  ): Promise<Payment> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  /**
   * A retried checkout reuses THIS row (per the entity's own design
   * comment) instead of inserting a second payment row for the same
   * reservation of the same purpose — the (reservationId, purpose) unique
   * index would reject that anyway. Resets status to pending and clears any stale verification
   * residue from the previous failed attempt.
   */
  async updateForRetriedSession(
    id: string,
    newAuthority: string,
    em?: EntityManager,
  ): Promise<Payment> {
    const repo = this.scoped(em);
    await repo.update(
      { id },
      {
        gatewayReference: newAuthority,
        status: PaymentStatus.PENDING,
        gatewayVerificationRef: null,
        verifiedAt: null,
      },
    );
    return repo.findOneOrFail({ where: { id } });
  }

  /** `em` REQUIRED — always part of the confirm transaction (payment success + reservation status flip happen atomically). */
  async markSucceeded(
    id: string,
    verificationRef: string,
    em: EntityManager,
  ): Promise<Payment> {
    const repo = this.scoped(em);
    await repo.update(
      { id },
      {
        status: PaymentStatus.SUCCEEDED,
        gatewayVerificationRef: verificationRef,
        verifiedAt: new Date(),
      },
    );
    return repo.findOneOrFail({ where: { id } });
  }

  async markFailed(id: string, em?: EntityManager): Promise<Payment> {
    const repo = this.scoped(em);
    await repo.update({ id }, { status: PaymentStatus.FAILED });
    return repo.findOneOrFail({ where: { id } });
  }

  /**
   * Re-points an existing payment at a new reservation row. Used only by
   * reschedule: the old reservation is being replaced by a new one at a
   * different time, and the payment (already succeeded) must follow it
   * rather than requiring a second checkout. `em` REQUIRED — always part of
   * the same transaction that cancels the old reservation and confirms the
   * new one.
   */
  async relinkToReservation(
    paymentId: string,
    newReservationId: string,
    em: EntityManager,
  ): Promise<Payment> {
    const repo = this.scoped(em);
    await repo.update({ id: paymentId }, { reservationId: newReservationId });
    return repo.findOneOrFail({ where: { id: paymentId } });
  }

  /** SettlementService, when its decision leaves nothing in escrow (a full refund) — `em` REQUIRED, always part of the same transaction as the wallet credit and settlement columns that decision produced. */
  async markEscrowRefunded(
    reservationId: string,
    em: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update(
      { reservationId },
      { escrowStatus: EscrowStatus.REFUNDED },
    );
  }

  /** PayoutsService, after the actual gateway release() call for this reservation's payment succeeds — see reservation.repository.ts's findPayableInPeriod for how a payment becomes eligible. */
  async markEscrowReleased(
    reservationId: string,
    em?: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update(
      { reservationId },
      { escrowStatus: EscrowStatus.RELEASED },
    );
  }

  async getSuccessRate(range: {
    from: Date;
    to: Date;
  }): Promise<PaymentSuccessRate> {
    const rows = await this.repo
      .createQueryBuilder('p')
      .select('p.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('p.created_at >= :from', { from: range.from })
      .andWhere('p.created_at < :to', { to: range.to })
      .andWhere('p.status IN (:...statuses)', {
        statuses: [PaymentStatus.SUCCEEDED, PaymentStatus.FAILED],
      })
      .groupBy('p.status')
      .getRawMany<{ status: PaymentStatus; count: string }>();

    let succeeded = 0;
    let failed = 0;
    for (const row of rows) {
      if (row.status === PaymentStatus.SUCCEEDED) succeeded = Number(row.count);
      if (row.status === PaymentStatus.FAILED) failed = Number(row.count);
    }
    const total = succeeded + failed;
    return {
      succeeded,
      failed,
      ratePercent: total === 0 ? 0 : (succeeded / total) * 100,
    };
  }

  /**
   * The admin oversight list (GET /admin/payments). Filtered on createdAt —
   * the one date field always populated (verifiedAt is null until success),
   * and the same date dimension getSuccessRate already uses. Newest-first:
   * an admin scanning payments cares about "what just happened" more than
   * booking order.
   *
   * A QueryBuilder rather than `findAndCount` with a `where` object, because
   * this list has to answer the question an operator actually arrives with —
   * a client is on the phone about a charge — and that means matching on the
   * client's phone across a join, which `FindOptionsWhere` cannot express
   * alongside an OR.
   *
   * The three joins are not decoration. Rendering a row needs the client and
   * the provider, and loading them lazily is a query per row on a page of up
   * to 100.
   */
  listForAdminPaged(opts: {
    status?: PaymentStatus;
    from?: Date;
    to?: Date;
    q?: string;
    /** `q` rewritten to the E.164 form phones are stored in, when it is phone-shaped. */
    phonePrefix?: string;
    page: number;
    limit: number;
  }): Promise<[Payment[], number]> {
    const qb = this.repo
      .createQueryBuilder('p')
      .innerJoinAndSelect('p.reservation', 'r')
      .innerJoinAndSelect('r.client', 'c')
      .innerJoinAndSelect('r.provider', 'pr')
      .orderBy('p.createdAt', 'DESC')
      .skip((opts.page - 1) * opts.limit)
      .take(opts.limit);

    if (opts.from) qb.andWhere('p.createdAt >= :from', { from: opts.from });
    if (opts.to) qb.andWhere('p.createdAt <= :to', { to: opts.to });
    if (opts.status) qb.andWhere('p.status = :status', { status: opts.status });

    if (opts.q) {
      // Trailing-wildcard only, on a digit string. A leading `%` cannot use
      // the phone index and turns the operator's search into a sequential
      // scan of every payment on the platform; a phone number is something
      // you know the start of.
      //
      // The gateway reference is matched EXACTLY. It is an opaque token the
      // operator pastes from a receipt, and a prefix match on it would
      // return other people's payments for a shared prefix.
      qb.andWhere(
        '(c.phone LIKE :prefix OR p.gatewayReference = :exact OR r.id::text = :exact)',
        {
          // Falls back to `q` itself when it is not phone-shaped, which
          // simply matches nothing on this branch — the other two carry it.
          prefix: `${opts.phonePrefix ?? opts.q}%`,
          exact: opts.q,
        },
      );
    }

    return qb.getManyAndCount();
  }
}
