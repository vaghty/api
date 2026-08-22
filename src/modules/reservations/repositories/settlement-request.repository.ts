import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { SettlementRequest } from '../entities/settlement-request.entity';
import { SettlementRequestStatus } from '../../../common/enums';

/** The ONLY class allowed to touch TypeORM for the settlement_requests table. */
@Injectable()
export class SettlementRequestRepository {
  constructor(
    @InjectRepository(SettlementRequest)
    private readonly repo: Repository<SettlementRequest>,
  ) {}

  private scoped(em?: EntityManager): Repository<SettlementRequest> {
    return em ? em.getRepository(SettlementRequest) : this.repo;
  }

  findById(id: string, em?: EntityManager): Promise<SettlementRequest | null> {
    return this.scoped(em).findOne({ where: { id } });
  }

  /**
   * The live request for a booking, if there is one. Only PENDING counts:
   * a paid or expired request must not block raising a new one.
   */
  findPending(
    reservationId: string,
    em?: EntityManager,
  ): Promise<SettlementRequest | null> {
    return this.scoped(em).findOne({
      where: { reservationId, status: SettlementRequestStatus.PENDING },
      order: { createdAt: 'DESC' },
    });
  }

  /** The request a given capture belongs to. */
  findByPaymentId(
    paymentId: string,
    em?: EntityManager,
  ): Promise<SettlementRequest | null> {
    return this.scoped(em).findOne({ where: { paymentId } });
  }

  insert(
    data: {
      reservationId: string;
      requestedByProviderId: string;
      amountRial: number;
      expiresAt: Date;
    },
    em?: EntityManager,
  ): Promise<SettlementRequest> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  /**
   * The admin oversight list (D4-T11), newest first, optionally filtered by
   * status.
   *
   * Exists because a settlement request is the one money object with no
   * operator view at all: a provider can raise one and a client can pay it,
   * but nobody at the platform could see the population of them — which is
   * exactly where "the provider says they asked and the client says they
   * never got a link" disputes land.
   */
  listPaged(opts: {
    status?: SettlementRequestStatus;
    page: number;
    limit: number;
  }): Promise<[SettlementRequest[], number]> {
    return this.repo.findAndCount({
      where: opts.status ? { status: opts.status } : {},
      order: { createdAt: 'DESC' },
      skip: (opts.page - 1) * opts.limit,
      take: opts.limit,
    });
  }

  async attachPayment(
    id: string,
    paymentId: string,
    em?: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update({ id }, { paymentId });
  }

  /**
   * Mark paid, but only from PENDING. The guard is the point: a duplicate
   * gateway callback must not flip an already-resolved request back through
   * the paid transition and re-run its side effects.
   */
  async markPaid(id: string, em: EntityManager): Promise<boolean> {
    const result = await this.scoped(em)
      .createQueryBuilder()
      .update(SettlementRequest)
      .set({ status: SettlementRequestStatus.PAID })
      .where('id = :id AND status = :pending', {
        id,
        pending: SettlementRequestStatus.PENDING,
      })
      .execute();
    return (result.affected ?? 0) > 0;
  }

  async cancel(id: string, em?: EntityManager): Promise<void> {
    await this.scoped(em).update(
      { id, status: SettlementRequestStatus.PENDING },
      { status: SettlementRequestStatus.CANCELLED },
    );
  }
}
